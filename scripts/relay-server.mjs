#!/usr/bin/env node
// Local reference implementation of the Balance v3 opaque relay contract.

import http from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const port = Number(process.argv[2] ?? 8787)
const host = process.env.BALANCE_RELAY_HOST ?? '127.0.0.1'
const secret = process.env.BALANCE_RELAY_SECRET ?? ''
if (secret.length < 24 || !/^[A-Za-z0-9_-]+$/.test(secret)) {
  console.error(
    'BALANCE_RELAY_SECRET must be set to 24+ URL-safe characters.\n' +
      `Suggested value:\n\n  export BALANCE_RELAY_SECRET=${randomBytes(16).toString('hex')}\n`,
  )
  process.exit(1)
}
const secretBytes = Buffer.from(secret)
// Test hooks: log requests for assertions, or behave like a relay from before
// assets, checkpoint headers and previous-generation batches existed.
const debug = process.env.BALANCE_RELAY_DEBUG === '1'
const legacy = process.env.BALANCE_RELAY_LEGACY === '1'
const responseDelayMs = Number(process.env.BALANCE_RELAY_RESPONSE_DELAY_MS ?? 0)
if (!Number.isInteger(responseDelayMs) || responseDelayMs < 0 || responseDelayMs > 30_000) {
  console.error('BALANCE_RELAY_RESPONSE_DELAY_MS must be an integer from 0 to 30000')
  process.exit(1)
}

const MAX_BATCH_BYTES = 512 * 1024
const STORAGE_CHUNK_BYTES = 96 * 1024
const MAX_CHECKPOINT_CHUNK_BYTES = STORAGE_CHUNK_BYTES
const MAX_CHECKPOINT_BYTES = 256 * 1024 * 1024
const COMPACT_AFTER_BYTES = 32 * 1024 * 1024
const COMPACT_AFTER_BATCHES = 128
const MAX_BATCHES = 256
const COMPACT_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const PREVIOUS_TTL_MS = 7 * 24 * 60 * 60 * 1000
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
const MAX_ASSET_BYTES = 64 * 1024 * 1024
const MAX_ASSETS_PER_BATCH = 64
const MAX_ASSETS_PER_CHECKPOINT = 50_000
const MAX_ASSET_QUERY = 1_000
const MAX_HEADER_CHARS = 96 * 1024
const ASSET_UPLOAD_STALE_MS = 10 * 60 * 1000
const ASSET_GRACE_MS = Number(process.env.BALANCE_RELAY_ASSET_GRACE_MS ?? 24 * 60 * 60 * 1000)
const FEATURES = ['assets', 'checkpointHeaders', 'previousBatches']

const freshGeneration = () => ({
  epoch: randomUUID(), createdAt: Date.now(), latestSequence: 0,
  deltaBytes: 0, checkpoint: null, batches: [],
})
let current = freshGeneration()
let previous = null
const blobs = new Map()
const dedup = new Map()
const uploads = new Map()
// token -> { chunks, bytes, upload, received: Map<index, Buffer>, complete, createdAt, updatedAt }
const assets = new Map()
// blob id -> asset tokens it references
const refs = new Map()
// checkpoint blob id -> sealed header (base64)
const headers = new Map()
const requestLog = []
// Debug only: downloads still allowed before blob chunk GETs start failing.
let downloadsBeforeFailure = null

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers':
    'content-type,x-balance-epoch,x-balance-device,x-balance-batch,x-balance-assets,' +
    'x-balance-asset-chunks,x-balance-asset-bytes,x-balance-asset-upload',
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', ...cors })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

function sendBinary(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/octet-stream', ...cors })
  res.end(body)
}

function authenticatedUrl(raw) {
  const url = new URL(raw ?? '/', `http://${host}:${port}`)
  const separator = url.pathname.indexOf('/', 1)
  const segment = separator === -1 ? url.pathname.slice(1) : url.pathname.slice(1, separator)
  const candidate = Buffer.from(segment)
  if (candidate.length !== secretBytes.length || !timingSafeEqual(candidate, secretBytes)) return null
  url.pathname = separator === -1 ? '/' : url.pathname.slice(separator)
  return url
}

function validToken(value, max = 128) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value)
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('request too large'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function assetList(value, max) {
  return Array.isArray(value) && value.length <= max && value.every((entry) => validToken(entry, 64)) &&
    new Set(value).size === value.length
}

function headerValue(value) {
  return value === undefined || value === null ||
    (typeof value === 'string' && value.length > 0 && value.length <= MAX_HEADER_CHARS &&
      /^[A-Za-z0-9+/]+=*$/.test(value))
}

const missingAssets = (tokens) => tokens.filter((asset) => !assets.get(asset)?.complete)

function sweepAssets() {
  const live = new Set()
  for (const generation of [current, previous].filter(Boolean)) {
    for (const blob of [generation.checkpoint, ...generation.batches].filter(Boolean)) {
      for (const asset of refs.get(blob.id) ?? []) live.add(asset)
    }
  }
  for (const id of uploads.keys()) for (const asset of refs.get(`u-${id}`) ?? []) live.add(asset)
  for (const [asset, meta] of assets) {
    if (live.has(asset) || meta.updatedAt + ASSET_GRACE_MS > Date.now()) continue
    if (!meta.complete && meta.updatedAt + ASSET_UPLOAD_STALE_MS > Date.now()) continue
    assets.delete(asset)
  }
}

async function readJson(req, max = 64 * 1024) {
  return JSON.parse((await readBody(req, max)).toString('utf8'))
}

function deleteGeneration(generation) {
  if (!generation) return
  if (generation.checkpoint) {
    if (generation.checkpoint.id.startsWith('u-')) uploads.delete(generation.checkpoint.id.slice(2))
    else for (let i = 0; i < generation.checkpoint.chunks; i += 1) blobs.delete(`${generation.checkpoint.id}:${i}`)
    refs.delete(generation.checkpoint.id)
    headers.delete(generation.checkpoint.id)
  }
  for (const batch of generation.batches ?? []) {
    for (let i = 0; i < batch.chunks; i += 1) blobs.delete(`${batch.id}:${i}`)
    dedup.delete(`${batch.device}:${batch.batchId}`)
    refs.delete(batch.id)
  }
}

function cleanup() {
  if (previous && previous.expiresAt <= Date.now()) {
    deleteGeneration(previous)
    previous = null
  }
  for (const [id, upload] of uploads) {
    if (!upload.committed && upload.createdAt + UPLOAD_TTL_MS <= Date.now()) {
      uploads.delete(id)
      refs.delete(`u-${id}`)
      headers.delete(`u-${id}`)
    }
  }
  sweepAssets()
}

function blobRequest(path) {
  const [, , , id, rawIndex, extra] = path.split('/')
  const index = Number(rawIndex)
  return extra === undefined && validToken(id, 64) && Number.isInteger(index) && index >= 0 ? { id, index } : null
}

async function route(req, res, url) {
  cleanup()
  const path = url.pathname
  if (debug && req.method === 'GET' && path === '/debug/requests') return sendJson(res, 200, requestLog)
  if (debug && req.method === 'POST' && path === '/debug/requests/clear') {
    requestLog.length = 0
    return sendJson(res, 200, { ok: true })
  }
  if (debug && req.method === 'POST' && path === '/debug/expire-previous') {
    deleteGeneration(previous)
    previous = null
    return sendJson(res, 200, { ok: true })
  }
  if (debug && req.method === 'POST' && path === '/debug/delete-asset') {
    const { token } = await readJson(req)
    return sendJson(res, 200, { deleted: assets.delete(token) })
  }
  if (debug && req.method === 'POST' && path === '/debug/fail-downloads') {
    const { after } = await readJson(req)
    downloadsBeforeFailure = Number.isInteger(after) ? after : null
    return sendJson(res, 200, { ok: true })
  }
  if (debug && req.method === 'GET' && /^\/v3\/(blobs|assets)\//.test(path) && downloadsBeforeFailure !== null) {
    if (downloadsBeforeFailure <= 0) return sendJson(res, 503, { error: 'simulated outage' })
    downloadsBeforeFailure -= 1
  }
  if (debug && req.method === 'GET' && path === '/debug/assets') {
    return sendJson(res, 200, [...assets].map(([token, meta]) => ({ token, bytes: meta.bytes, complete: meta.complete })))
  }
  if (legacy && path.startsWith('/v3/assets/')) return sendJson(res, 404, { error: 'not found' })

  if (req.method === 'GET' && path === '/v3/manifest') {
    const changedEpoch = (url.searchParams.get('epoch') ?? '') !== current.epoch
    const clientEpoch = url.searchParams.get('epoch') ?? ''
    const after = Number(url.searchParams.get('after') ?? 0)
    if ((clientEpoch && !validToken(clientEpoch)) || !Number.isSafeInteger(after) || after < 0) {
      return sendJson(res, 400, { error: 'invalid manifest cursor' })
    }
    const describe = ({ id, sequence, chunks }) => ({ id, sequence, chunks })
    let checkpoint = null
    if (changedEpoch && current.checkpoint) {
      checkpoint = { id: current.checkpoint.id, chunks: current.checkpoint.chunks }
      if (!legacy && headers.has(current.checkpoint.id)) checkpoint.header = headers.get(current.checkpoint.id)
    }
    const previousBatches = !legacy && changedEpoch && clientEpoch && previous?.epoch === clientEpoch &&
        previous.expiresAt > Date.now()
      ? {
          epoch: previous.epoch,
          latestSequence: previous.latestSequence,
          batches: previous.batches.filter((batch) => batch.sequence > after).map(describe),
        }
      : undefined
    return sendJson(res, 200, {
      epoch: current.epoch,
      latestSequence: current.latestSequence,
      checkpoint,
      batches: current.batches
        .filter((batch) => changedEpoch || batch.sequence > after)
        .map(describe),
      ...(previousBatches ? { previous: previousBatches } : {}),
      ...(legacy ? {} : { features: FEATURES }),
      deltaBytes: current.deltaBytes,
      compactRecommended:
        (!current.checkpoint && current.batches.length > 0) ||
        current.batches.length >= COMPACT_AFTER_BATCHES ||
        current.deltaBytes >= COMPACT_AFTER_BYTES || Date.now() - current.createdAt >= COMPACT_AFTER_MS,
    })
  }

  if (req.method === 'POST' && path === '/v3/batches') {
    const epoch = req.headers['x-balance-epoch'] ?? ''
    const device = req.headers['x-balance-device'] ?? ''
    const batchId = req.headers['x-balance-batch'] ?? ''
    if (![epoch, device, batchId].every((value) => validToken(value))) return sendJson(res, 400, { error: 'invalid batch metadata' })
    const rawAssets = legacy ? '' : req.headers['x-balance-assets'] ?? ''
    const referenced = rawAssets ? rawAssets.split(',') : []
    if (!assetList(referenced, MAX_ASSETS_PER_BATCH)) return sendJson(res, 400, { error: 'invalid batch assets' })
    const bytes = await readBody(req, MAX_BATCH_BYTES)
    if (!bytes.length || epoch !== current.epoch) return sendJson(res, epoch === current.epoch ? 400 : 409, { error: 'invalid or stale batch', epoch: current.epoch })
    const dedupKey = `${device}:${batchId}`
    if (dedup.has(dedupKey)) return sendJson(res, 200, { ok: true, sequence: dedup.get(dedupKey), duplicate: true })
    if (current.batches.length >= MAX_BATCHES) return sendJson(res, 429, { error: 'generation needs checkpoint compaction' })
    const missing = missingAssets(referenced)
    if (missing.length) return sendJson(res, 424, { error: 'missing assets', missing })
    const sequence = ++current.latestSequence
    const id = `b-${sequence}-${batchId}`
    if (referenced.length) refs.set(id, referenced)
    const chunks = Math.ceil(bytes.length / STORAGE_CHUNK_BYTES)
    for (let index = 0; index < chunks; index += 1) {
      blobs.set(`${id}:${index}`, bytes.subarray(index * STORAGE_CHUNK_BYTES, (index + 1) * STORAGE_CHUNK_BYTES))
    }
    current.deltaBytes += bytes.length
    current.batches.push({ id, sequence, chunks, bytes: bytes.length, device, batchId })
    dedup.set(dedupKey, sequence)
    return sendJson(res, 200, { ok: true, sequence, duplicate: false })
  }

  if (req.method === 'GET' && path.startsWith('/v3/blobs/')) {
    const blob = blobRequest(path)
    if (!blob) return sendJson(res, 400, { error: 'invalid blob path' })
    const { id, index } = blob
    const chunk = id.startsWith('u-') ? uploads.get(id.slice(2))?.chunksData.get(index) : blobs.get(`${id}:${index}`)
    return chunk ? sendBinary(res, 200, chunk) : sendJson(res, 404, { error: 'blob not found' })
  }

  if (req.method === 'POST' && path === '/v3/assets/query') {
    const body = await readJson(req)
    if (!assetList(body?.tokens, MAX_ASSET_QUERY)) return sendJson(res, 400, { error: 'invalid asset query' })
    const sizes = Object.fromEntries(body.tokens.filter((asset) => assets.get(asset)?.complete)
      .map((asset) => [asset, assets.get(asset).bytes]))
    return sendJson(res, 200, { missing: missingAssets(body.tokens), sizes })
  }

  if (req.method === 'PUT' && path.startsWith('/v3/assets/')) {
    const blob = blobRequest(path)
    const chunks = Number(req.headers['x-balance-asset-chunks'])
    const byteLength = Number(req.headers['x-balance-asset-bytes'])
    const upload = req.headers['x-balance-asset-upload'] ?? ''
    if (!blob || !validToken(upload) || !Number.isInteger(byteLength) || byteLength < 1 ||
        byteLength > MAX_ASSET_BYTES || chunks !== Math.ceil(byteLength / STORAGE_CHUNK_BYTES) || blob.index >= chunks) {
      return sendJson(res, 400, { error: 'invalid asset chunk' })
    }
    const bytes = await readBody(req, STORAGE_CHUNK_BYTES)
    const expected = blob.index === chunks - 1 ? byteLength - STORAGE_CHUNK_BYTES * blob.index : STORAGE_CHUNK_BYTES
    if (bytes.length !== expected) return sendJson(res, 400, { error: 'wrong chunk length', expected })
    const now = Date.now()
    let meta = assets.get(blob.id)
    if (meta?.complete) return sendJson(res, 200, { ok: true, complete: true, duplicate: true })
    if (meta && meta.upload !== upload) {
      if (meta.updatedAt + ASSET_UPLOAD_STALE_MS > now) return sendJson(res, 409, { error: 'asset upload in progress' })
      meta = null
    }
    if (meta && (meta.chunks !== chunks || meta.bytes !== byteLength)) {
      return sendJson(res, 400, { error: 'asset metadata mismatch' })
    }
    meta ??= { chunks, bytes: byteLength, upload, received: new Map(), complete: false, createdAt: now }
    meta.received.set(blob.index, bytes)
    meta.complete = meta.received.size === chunks
    meta.updatedAt = now
    assets.set(blob.id, meta)
    return sendJson(res, 200, { ok: true, complete: meta.complete })
  }

  if (req.method === 'GET' && path.startsWith('/v3/assets/')) {
    const blob = blobRequest(path)
    if (!blob) return sendJson(res, 400, { error: 'invalid asset path' })
    const meta = assets.get(blob.id)
    const chunk = meta?.complete ? meta.received.get(blob.index) : undefined
    return chunk ? sendBinary(res, 200, chunk) : sendJson(res, 404, { error: 'asset not found' })
  }

  if (req.method === 'POST' && path === '/v3/checkpoints/start') {
    const body = await readJson(req, 4 * 1024 * 1024)
    const { uploadId, expectedEpoch, expectedLatestSequence, newEpoch, chunks, byteLength } = body
    const referenced = legacy ? [] : body.assets ?? []
    if (!assetList(referenced, MAX_ASSETS_PER_CHECKPOINT) || !headerValue(body.header)) {
      return sendJson(res, 400, { error: 'invalid checkpoint metadata' })
    }
    if (!validToken(uploadId) || !validToken(expectedEpoch) || !validToken(newEpoch) ||
        expectedEpoch !== current.epoch || expectedLatestSequence !== current.latestSequence) {
      return sendJson(res, 409, { error: 'relay changed', epoch: current.epoch, latestSequence: current.latestSequence })
    }
    if (!Number.isInteger(chunks) || chunks < 1 || !Number.isInteger(byteLength) || byteLength < 1 ||
        byteLength > MAX_CHECKPOINT_BYTES || chunks !== Math.ceil(byteLength / MAX_CHECKPOINT_CHUNK_BYTES)) {
      return sendJson(res, 400, { error: 'invalid checkpoint metadata' })
    }
    if (uploads.has(uploadId)) return sendJson(res, 409, { error: 'checkpoint upload id already exists' })
    const { assets: _assets, header, ...fields } = body
    uploads.set(uploadId, { ...fields, createdAt: Date.now(), chunksData: new Map() })
    if (referenced.length) refs.set(`u-${uploadId}`, referenced)
    if (header && !legacy) headers.set(`u-${uploadId}`, header)
    return sendJson(res, 200, { ok: true })
  }

  if (req.method === 'PUT' && path.startsWith('/v3/checkpoints/')) {
    const [, , , uploadId, rawIndex] = path.split('/')
    const index = Number(rawIndex)
    const upload = uploads.get(uploadId)
    if (!upload || !Number.isInteger(index) || index < 0 || index >= upload.chunks) return sendJson(res, 404, { error: 'upload not found' })
    const expected = index === upload.chunks - 1
      ? upload.byteLength - MAX_CHECKPOINT_CHUNK_BYTES * index
      : MAX_CHECKPOINT_CHUNK_BYTES
    const bytes = await readBody(req, MAX_CHECKPOINT_CHUNK_BYTES)
    if (bytes.length !== expected) return sendJson(res, 400, { error: 'wrong chunk length', expected })
    upload.chunksData.set(index, bytes)
    return sendJson(res, 200, { ok: true })
  }

  if (req.method === 'POST' && path === '/v3/checkpoints/commit') {
    const body = await readJson(req)
    const upload = uploads.get(body.uploadId)
    if (!upload || upload.expectedEpoch !== body.expectedEpoch ||
        upload.expectedLatestSequence !== body.expectedLatestSequence || upload.newEpoch !== body.newEpoch) {
      return sendJson(res, 400, { error: 'checkpoint metadata mismatch' })
    }
    if (current.epoch !== body.expectedEpoch || current.latestSequence !== body.expectedLatestSequence) {
      return sendJson(res, 409, { error: 'relay changed', epoch: current.epoch, latestSequence: current.latestSequence })
    }
    if (upload.chunksData.size !== upload.chunks) return sendJson(res, 400, { error: 'missing checkpoint chunks' })
    const missing = missingAssets(refs.get(`u-${body.uploadId}`) ?? [])
    if (missing.length) return sendJson(res, 424, { error: 'missing assets', missing })
    deleteGeneration(previous)
    previous = { ...current, expiresAt: Date.now() + PREVIOUS_TTL_MS }
    current = {
      epoch: body.newEpoch, createdAt: Date.now(), latestSequence: 0, deltaBytes: 0,
      checkpoint: { id: `u-${body.uploadId}`, chunks: upload.chunks, bytes: upload.byteLength }, batches: [],
    }
    upload.committed = true
    return sendJson(res, 200, { ok: true, epoch: current.epoch })
  }

  if (req.method === 'POST' && path === '/v3/rollback') {
    if (!previous || previous.expiresAt <= Date.now()) return sendJson(res, 404, { error: 'no rollback generation' })
    const oldCurrent = current
    const restored = previous
    delete restored.expiresAt
    current = restored
    previous = { ...oldCurrent, expiresAt: Date.now() + PREVIOUS_TTL_MS }
    return sendJson(res, 200, { ok: true, epoch: current.epoch })
  }

  if (req.method === 'GET' && path === '/health') return sendJson(res, 200, {
    ok: true, protocol: 3, epoch: current.epoch, batches: current.batches.length,
    deltaBytes: current.deltaBytes, checkpointBytes: current.checkpoint?.bytes ?? 0,
    previousExpiresAt: previous?.expiresAt ?? null,
  })
  if (req.method === 'POST' && path === '/reset') {
    current = freshGeneration(); previous = null
    blobs.clear(); dedup.clear(); uploads.clear(); assets.clear(); refs.clear(); headers.clear()
    return sendJson(res, 200, { ok: true, cleared: true })
  }
  return sendJson(res, 404, { error: 'not found' })
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, 204)
  const url = authenticatedUrl(req.url)
  if (!url) return sendJson(res, 404, { error: 'not found' })
  if (debug && !url.pathname.startsWith('/debug/')) {
    requestLog.push({ method: req.method, path: url.pathname })
  }
  if (responseDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, responseDelayMs))
  }
  route(req, res, url).catch((error) => {
    if (!res.headersSent) sendJson(res, error.message === 'request too large' ? 413 : 500, { error: String(error) })
  })
})

server.listen(port, host, () => {
  console.log(`Balance relay listening on http://${host}:${port}/${secret}`)
})
