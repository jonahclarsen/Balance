// Balance v3 E2EE sync relay. The Durable Object sees only opaque device/batch
// tokens and ciphertext; all operation and checkpoint contents remain sealed.
//
// Large values (images) travel as content-addressed assets: a client uploads
// each one once under a keyed token, and batches/checkpoints list the tokens
// they reference so unreferenced assets can be collected. A checkpoint may
// carry a small sealed header that lets an up-to-date device rebuild the
// checkpoint locally instead of downloading it.

const MAX_BATCH_BYTES = 512 * 1024
const STORAGE_CHUNK_BYTES = 96 * 1024
const MAX_CHECKPOINT_CHUNK_BYTES = STORAGE_CHUNK_BYTES
const MAX_CHECKPOINT_BYTES = 256 * 1024 * 1024
const COMPACT_AFTER_BYTES = 32 * 1024 * 1024
const COMPACT_AFTER_BATCHES = 128
const MAX_BATCHES = 256
const COMPACT_AFTER_MS = 7 * 24 * 60 * 60 * 1000
// The previous generation serves rollback and lets a device that was away
// during a compaction catch up on its last batches instead of downloading the
// whole checkpoint.
const PREVIOUS_TTL_MS = 7 * 24 * 60 * 60 * 1000
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
const MAX_KEYS_PER_DELETE = 128
const MAX_KEYS_PER_GET = 128
const MAX_ASSET_BYTES = 64 * 1024 * 1024
const MAX_ASSETS_PER_BATCH = 64
const MAX_ASSETS_PER_CHECKPOINT = 50_000
const MAX_ASSET_QUERY = 1_000
const REFS_PER_PAGE = 2_000
const MAX_HEADER_CHARS = 96 * 1024
// An interrupted asset upload may be taken over by another device after this.
const ASSET_UPLOAD_STALE_MS = 10 * 60 * 1000
// Unreferenced assets survive this long, so an upload can be referenced by the
// batch or checkpoint that follows it.
const ASSET_GRACE_MS = 24 * 60 * 60 * 1000
const ASSET_SWEEP_INTERVAL_MS = 60 * 60 * 1000
const FEATURES = ['assets', 'checkpointHeaders', 'previousBatches']

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers':
    'content-type,x-balance-epoch,x-balance-device,x-balance-batch,x-balance-assets,' +
    'x-balance-asset-chunks,x-balance-asset-bytes,x-balance-asset-upload',
}

function json(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS },
  })
}

function binary(status, body) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/octet-stream', ...CORS },
  })
}

function token(value, max = 128) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value)
}

function secretMatches(candidate, secret) {
  if (candidate.length !== secret.length) return false
  let diff = 0
  for (let i = 0; i < candidate.length; i += 1) diff |= candidate.charCodeAt(i) ^ secret.charCodeAt(i)
  return diff === 0
}

function assetList(value, max) {
  return Array.isArray(value) && value.length <= max && value.every((entry) => token(entry, 64)) &&
    new Set(value).size === value.length
}

function headerValue(value) {
  return value === undefined || value === null ||
    (typeof value === 'string' && value.length > 0 && value.length <= MAX_HEADER_CHARS &&
      /^[A-Za-z0-9+/]+=*$/.test(value))
}

function freshEpoch() {
  return crypto.randomUUID()
}

export class RelayRoom {
  constructor(state) {
    this.storage = state.storage
    this.queue = Promise.resolve()
  }

  serialize(work) {
    const result = this.queue.then(work, work)
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }

  async current() {
    let current = await this.storage.get('v3:current')
    if (!current) {
      current = {
        epoch: freshEpoch(),
        createdAt: Date.now(),
        latestSequence: 0,
        deltaBytes: 0,
        checkpoint: null,
        batches: [],
      }
      await this.storage.put('v3:current', current)
    }
    return current
  }

  async cleanup() {
    const now = Date.now()
    const previous = await this.storage.get('v3:previous')
    if (previous && previous.expiresAt <= now) {
      await this.deleteGeneration(previous)
      await this.storage.delete('v3:previous')
    }
    const uploads = (await this.storage.get('v3:uploads')) ?? []
    const retained = []
    for (const id of uploads) {
      const meta = await this.storage.get(`v3:upload:${id}:meta`)
      if (!meta || meta.createdAt + UPLOAD_TTL_MS <= now) await this.deleteUpload(id, meta)
      else retained.push(id)
    }
    if (retained.length !== uploads.length) await this.storage.put('v3:uploads', retained)
    const lastSweep = (await this.storage.get('v3:asset-sweep')) ?? 0
    if (lastSweep + ASSET_SWEEP_INTERVAL_MS <= now) await this.serialize(() => this.sweepAssets(now))
  }

  async getMany(keys) {
    const values = new Map()
    for (let offset = 0; offset < keys.length; offset += MAX_KEYS_PER_GET) {
      const found = await this.storage.get(keys.slice(offset, offset + MAX_KEYS_PER_GET))
      for (const [key, value] of found) values.set(key, value)
    }
    return values
  }

  async refs(blob) {
    const keys = Array.from({ length: blob.refPages ?? 0 }, (_, page) => `v3:refs:${blob.id}:${page}`)
    return [...(await this.getMany(keys)).values()].flat()
  }

  async putRefs(blobId, tokens) {
    const entries = {}
    for (let page = 0; page * REFS_PER_PAGE < tokens.length; page += 1) {
      entries[`v3:refs:${blobId}:${page}`] = tokens.slice(page * REFS_PER_PAGE, (page + 1) * REFS_PER_PAGE)
    }
    if (Object.keys(entries).length) await this.storage.put(entries)
    return Object.keys(entries).length
  }

  async deleteRefs(blobId, pages) {
    const keys = [`v3:header:${blobId}`]
    for (let page = 0; page < (pages ?? 0); page += 1) keys.push(`v3:refs:${blobId}:${page}`)
    await this.deleteKeys(keys)
  }

  async missingAssets(tokens) {
    const metas = await this.getMany(tokens.map((asset) => `v3:asset-meta:${asset}`))
    return tokens.filter((asset) => !metas.get(`v3:asset-meta:${asset}`)?.complete)
  }

  // Collect assets that no retained generation or pending upload references.
  async sweepAssets(now) {
    const live = new Set()
    const generations = [await this.storage.get('v3:current'), await this.storage.get('v3:previous')]
    for (const generation of generations.filter(Boolean)) {
      for (const blob of [generation.checkpoint, ...(generation.batches ?? [])].filter(Boolean)) {
        for (const asset of await this.refs(blob)) live.add(asset)
      }
    }
    for (const id of (await this.storage.get('v3:uploads')) ?? []) {
      const meta = await this.storage.get(`v3:upload:${id}:meta`)
      for (const asset of await this.refs({ id: `u-${id}`, refPages: meta?.refPages })) live.add(asset)
    }
    const metas = await this.storage.list({ prefix: 'v3:asset-meta:' })
    for (const [key, meta] of metas) {
      const asset = key.slice('v3:asset-meta:'.length)
      // Grace counts from the last chunk, so an upload in progress survives.
      if (live.has(asset) || meta.updatedAt + ASSET_GRACE_MS > now) continue
      if (!meta.complete && meta.updatedAt + ASSET_UPLOAD_STALE_MS > now) continue
      await this.deleteAsset(asset, meta)
    }
    await this.storage.put('v3:asset-sweep', now)
  }

  async deleteAsset(asset, meta) {
    const keys = [`v3:asset-meta:${asset}`]
    for (let index = 0; index < (meta?.chunks ?? 0); index += 1) keys.push(`v3:asset:${asset}:${index}`)
    await this.deleteKeys(keys)
  }

  async fetch(request) {
    await this.cleanup()
    const url = new URL(request.url)
    const path = url.pathname
    if (request.method === 'GET' && path === '/v3/manifest') return this.manifest(url)
    if (request.method === 'POST' && path === '/v3/batches') return this.pushBatch(request)
    if (request.method === 'GET' && path.startsWith('/v3/blobs/')) return this.getBlob(path)
    if (request.method === 'POST' && path === '/v3/assets/query') return this.queryAssets(request)
    if (request.method === 'PUT' && path.startsWith('/v3/assets/')) return this.putAssetChunk(path, request)
    if (request.method === 'GET' && path.startsWith('/v3/assets/')) return this.getAssetChunk(path)
    if (request.method === 'POST' && path === '/v3/checkpoints/start') return this.startCheckpoint(request)
    if (request.method === 'PUT' && path.startsWith('/v3/checkpoints/')) return this.putCheckpointChunk(path, request)
    if (request.method === 'POST' && path === '/v3/checkpoints/commit') return this.commitCheckpoint(request)
    if (request.method === 'POST' && path === '/v3/rollback') return this.rollback()
    if (request.method === 'GET' && path === '/health') return this.health()
    if (request.method === 'POST' && path === '/reset') return this.reset()

    return json(404, { error: 'not found' })
  }

  async manifest(url) {
    const current = await this.current()
    const clientEpoch = url.searchParams.get('epoch') ?? ''
    const after = Number(url.searchParams.get('after') ?? 0)
    if ((clientEpoch && !token(clientEpoch)) || !Number.isSafeInteger(after) || after < 0) {
      return json(400, { error: 'invalid manifest cursor' })
    }
    const changedEpoch = clientEpoch !== current.epoch
    const batches = current.batches
      .filter((batch) => changedEpoch || batch.sequence > after)
      .map(({ id, sequence, chunks }) => ({ id, sequence, chunks }))
    let checkpoint = null
    if (changedEpoch && current.checkpoint) {
      checkpoint = { id: current.checkpoint.id, chunks: current.checkpoint.chunks }
      const header = await this.storage.get(`v3:header:${current.checkpoint.id}`)
      if (header) checkpoint.header = header
    }
    // A device still on the previous generation first finishes its batches,
    // which usually leaves it able to rebuild the new checkpoint itself.
    const previous = changedEpoch && clientEpoch ? await this.storage.get('v3:previous') : null
    const previousBatches = previous && previous.epoch === clientEpoch && previous.expiresAt > Date.now()
      ? {
          epoch: previous.epoch,
          latestSequence: previous.latestSequence,
          batches: previous.batches
            .filter((batch) => batch.sequence > after)
            .map(({ id, sequence, chunks }) => ({ id, sequence, chunks })),
        }
      : undefined
    return json(200, {
      epoch: current.epoch,
      latestSequence: current.latestSequence,
      checkpoint,
      batches,
      ...(previousBatches ? { previous: previousBatches } : {}),
      features: FEATURES,
      deltaBytes: current.deltaBytes,
      compactRecommended:
        (!current.checkpoint && current.batches.length > 0) ||
        current.batches.length >= COMPACT_AFTER_BATCHES ||
        current.deltaBytes >= COMPACT_AFTER_BYTES || Date.now() - current.createdAt >= COMPACT_AFTER_MS,
    })
  }

  async pushBatch(request) {
    const epoch = request.headers.get('x-balance-epoch') ?? ''
    const device = request.headers.get('x-balance-device') ?? ''
    const batchId = request.headers.get('x-balance-batch') ?? ''
    if (!token(epoch) || !token(device) || !token(batchId)) return json(400, { error: 'invalid batch metadata' })
    const rawAssets = request.headers.get('x-balance-assets') ?? ''
    const assets = rawAssets ? rawAssets.split(',') : []
    if (!assetList(assets, MAX_ASSETS_PER_BATCH)) return json(400, { error: 'invalid batch assets' })
    const bytes = await request.arrayBuffer()
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BATCH_BYTES) return json(413, { error: 'batch too large' })

    return this.serialize(async () => {
      const current = await this.current()
      if (epoch !== current.epoch) return json(409, { error: 'epoch changed', epoch: current.epoch })
      const dedupKey = `v3:dedup:${device}:${batchId}`
      const prior = await this.storage.get(dedupKey)
      if (prior) return json(200, { ok: true, sequence: prior.sequence, duplicate: true })
      if (current.batches.length >= MAX_BATCHES) {
        return json(429, { error: 'generation needs checkpoint compaction' })
      }
      const missing = await this.missingAssets(assets)
      if (missing.length) return json(424, { error: 'missing assets', missing })

      const sequence = current.latestSequence + 1
      const id = `b-${sequence}-${batchId}`
      const chunks = Math.ceil(bytes.byteLength / STORAGE_CHUNK_BYTES)
      const entries = {}
      for (let index = 0; index < chunks; index += 1) {
        entries[`v3:blob:${id}:${index}`] = bytes.slice(
          index * STORAGE_CHUNK_BYTES,
          Math.min(bytes.byteLength, (index + 1) * STORAGE_CHUNK_BYTES),
        )
      }
      await this.storage.put(entries)
      const refPages = await this.putRefs(id, assets)
      const descriptor = { id, sequence, chunks, bytes: bytes.byteLength, device, batchId, refPages }
      current.latestSequence = sequence
      current.deltaBytes += bytes.byteLength
      current.batches.push(descriptor)
      await this.storage.put({ 'v3:current': current, [dedupKey]: { sequence, id } })
      return json(200, { ok: true, sequence, duplicate: false })
    })
  }

  async getBlob(path) {
    const parts = path.split('/')
    const id = parts[3]
    const index = Number(parts[4])
    if (!token(id) || !Number.isInteger(index) || index < 0) return json(400, { error: 'invalid blob path' })
    let chunk = await this.storage.get(`v3:blob:${id}:${index}`)
    if (chunk === undefined && id.startsWith('u-')) {
      chunk = await this.storage.get(`v3:upload:${id.slice(2)}:${index}`)
    }
    return chunk === undefined ? json(404, { error: 'blob not found' }) : binary(200, chunk)
  }

  async queryAssets(request) {
    let body
    try { body = await request.json() } catch { return json(400, { error: 'invalid JSON' }) }
    if (!assetList(body?.tokens, MAX_ASSET_QUERY)) return json(400, { error: 'invalid asset query' })
    // Sizes of the complete ones let a device budget its downloads.
    const metas = await this.getMany(body.tokens.map((asset) => `v3:asset-meta:${asset}`))
    const missing = []
    const sizes = {}
    for (const asset of body.tokens) {
      const meta = metas.get(`v3:asset-meta:${asset}`)
      if (meta?.complete) sizes[asset] = meta.bytes
      else missing.push(asset)
    }
    return json(200, { missing, sizes })
  }

  async putAssetChunk(path, request) {
    const parts = path.split('/')
    const asset = parts[3]
    const index = Number(parts[4])
    const chunks = Number(request.headers.get('x-balance-asset-chunks'))
    const byteLength = Number(request.headers.get('x-balance-asset-bytes'))
    const upload = request.headers.get('x-balance-asset-upload') ?? ''
    if (!token(asset, 64) || parts.length !== 5 || !Number.isInteger(index) || index < 0 || !token(upload) ||
        !Number.isInteger(byteLength) || byteLength < 1 || byteLength > MAX_ASSET_BYTES ||
        chunks !== Math.ceil(byteLength / STORAGE_CHUNK_BYTES) || index >= chunks) {
      return json(400, { error: 'invalid asset chunk' })
    }
    const bytes = await request.arrayBuffer()
    const expected = index === chunks - 1 ? byteLength - STORAGE_CHUNK_BYTES * index : STORAGE_CHUNK_BYTES
    if (bytes.byteLength !== expected) return json(400, { error: 'wrong chunk length', expected })
    return this.serialize(async () => {
      const now = Date.now()
      const metaKey = `v3:asset-meta:${asset}`
      let meta = await this.storage.get(metaKey)
      if (meta?.complete) return json(200, { ok: true, complete: true, duplicate: true })
      if (meta && meta.upload !== upload) {
        // Different uploads of one asset carry different ciphertext. Never mix
        // their chunks; let a stale upload be replaced from scratch.
        if (meta.updatedAt + ASSET_UPLOAD_STALE_MS > now) return json(409, { error: 'asset upload in progress' })
        await this.deleteAsset(asset, meta)
        meta = null
      }
      if (meta && (meta.chunks !== chunks || meta.bytes !== byteLength)) {
        return json(400, { error: 'asset metadata mismatch' })
      }
      meta ??= { chunks, bytes: byteLength, upload, received: [], complete: false, createdAt: now }
      await this.storage.put(`v3:asset:${asset}:${index}`, bytes)
      if (!meta.received.includes(index)) meta.received.push(index)
      meta.complete = meta.received.length === chunks
      meta.updatedAt = now
      await this.storage.put(metaKey, meta)
      return json(200, { ok: true, complete: meta.complete })
    })
  }

  async getAssetChunk(path) {
    const parts = path.split('/')
    const asset = parts[3]
    const index = Number(parts[4])
    if (!token(asset, 64) || parts.length !== 5 || !Number.isInteger(index) || index < 0) {
      return json(400, { error: 'invalid asset path' })
    }
    const meta = await this.storage.get(`v3:asset-meta:${asset}`)
    const chunk = meta?.complete ? await this.storage.get(`v3:asset:${asset}:${index}`) : undefined
    return chunk === undefined ? json(404, { error: 'asset not found' }) : binary(200, chunk)
  }

  async startCheckpoint(request) {
    let body
    try { body = await request.json() } catch { return json(400, { error: 'invalid JSON' }) }
    const { uploadId, expectedEpoch, expectedLatestSequence, newEpoch, chunks, byteLength } = body
    const assets = body.assets ?? []
    if (!token(uploadId) || !token(expectedEpoch) || !token(newEpoch) ||
        !Number.isInteger(expectedLatestSequence) || !Number.isInteger(chunks) || chunks < 1 ||
        !Number.isInteger(byteLength) || byteLength < 1 || byteLength > MAX_CHECKPOINT_BYTES ||
        chunks !== Math.ceil(byteLength / MAX_CHECKPOINT_CHUNK_BYTES) ||
        !assetList(assets, MAX_ASSETS_PER_CHECKPOINT) || !headerValue(body.header)) {
      return json(400, { error: 'invalid checkpoint metadata' })
    }
    return this.serialize(async () => {
      const current = await this.current()
      if (current.epoch !== expectedEpoch || current.latestSequence !== expectedLatestSequence) {
        return json(409, { error: 'relay changed', epoch: current.epoch, latestSequence: current.latestSequence })
      }
      if (await this.storage.get(`v3:upload:${uploadId}:meta`)) {
        return json(409, { error: 'checkpoint upload id already exists' })
      }
      const { assets: _assets, header, ...fields } = body
      const blobId = `u-${uploadId}`
      const refPages = await this.putRefs(blobId, assets)
      if (header) await this.storage.put(`v3:header:${blobId}`, header)
      const meta = { ...fields, refPages, createdAt: Date.now() }
      const uploads = (await this.storage.get('v3:uploads')) ?? []
      if (!uploads.includes(uploadId)) uploads.push(uploadId)
      await this.storage.put({ [`v3:upload:${uploadId}:meta`]: meta, 'v3:uploads': uploads })
      return json(200, { ok: true })
    })
  }

  async putCheckpointChunk(path, request) {
    const parts = path.split('/')
    const uploadId = parts[3]
    const index = Number(parts[4])
    if (!token(uploadId) || !Number.isInteger(index) || index < 0) return json(400, { error: 'invalid upload path' })
    const meta = await this.storage.get(`v3:upload:${uploadId}:meta`)
    if (!meta || index >= meta.chunks) return json(404, { error: 'upload not found' })
    const bytes = await request.arrayBuffer()
    const expected = index === meta.chunks - 1
      ? meta.byteLength - MAX_CHECKPOINT_CHUNK_BYTES * index
      : MAX_CHECKPOINT_CHUNK_BYTES
    if (bytes.byteLength !== expected) return json(400, { error: 'wrong chunk length', expected })
    await this.storage.put(`v3:upload:${uploadId}:${index}`, bytes)
    return json(200, { ok: true })
  }

  async commitCheckpoint(request) {
    let body
    try { body = await request.json() } catch { return json(400, { error: 'invalid JSON' }) }
    return this.serialize(async () => {
      const { uploadId, expectedEpoch, expectedLatestSequence, newEpoch } = body
      const meta = token(uploadId) ? await this.storage.get(`v3:upload:${uploadId}:meta`) : null
      if (!meta || meta.expectedEpoch !== expectedEpoch || meta.expectedLatestSequence !== expectedLatestSequence ||
          meta.newEpoch !== newEpoch) return json(400, { error: 'checkpoint metadata mismatch' })
      const current = await this.current()
      if (current.epoch !== expectedEpoch || current.latestSequence !== expectedLatestSequence) {
        return json(409, { error: 'relay changed', epoch: current.epoch, latestSequence: current.latestSequence })
      }
      for (let index = 0; index < meta.chunks; index += 1) {
        if ((await this.storage.get(`v3:upload:${uploadId}:${index}`)) === undefined) {
          return json(400, { error: `missing checkpoint chunk ${index}` })
        }
      }
      const missing = await this.missingAssets(await this.refs({ id: `u-${uploadId}`, refPages: meta.refPages }))
      if (missing.length) return json(424, { error: 'missing assets', missing })

      const older = await this.storage.get('v3:previous')
      if (older) await this.deleteGeneration(older)
      const previous = { ...current, expiresAt: Date.now() + PREVIOUS_TTL_MS }
      const next = {
        epoch: newEpoch,
        createdAt: Date.now(),
        latestSequence: 0,
        deltaBytes: 0,
        checkpoint: { id: `u-${uploadId}`, chunks: meta.chunks, bytes: meta.byteLength, refPages: meta.refPages ?? 0 },
        batches: [],
      }
      const uploads = ((await this.storage.get('v3:uploads')) ?? []).filter((id) => id !== uploadId)
      await this.storage.put({
        'v3:previous': previous,
        'v3:current': next,
        'v3:uploads': uploads,
      })
      return json(200, { ok: true, epoch: newEpoch })
    })
  }

  async deleteGeneration(generation) {
    if (generation.checkpoint) await this.deleteBlob(generation.checkpoint)
    for (const batch of generation.batches ?? []) {
      await this.deleteBlob(batch)
      await this.deleteRefs(batch.id, batch.refPages)
      if (batch.device && batch.batchId) await this.storage.delete(`v3:dedup:${batch.device}:${batch.batchId}`)
    }
  }

  async deleteBlob(blob) {
    if (blob.id.startsWith('u-')) {
      return this.deleteUpload(blob.id.slice(2), { chunks: blob.chunks, refPages: blob.refPages })
    }
    const keys = []
    for (let index = 0; index < blob.chunks; index += 1) keys.push(`v3:blob:${blob.id}:${index}`)
    await this.deleteKeys(keys)
  }

  async deleteUpload(id, meta) {
    if (!meta) meta = await this.storage.get(`v3:upload:${id}:meta`)
    await this.deleteRefs(`u-${id}`, meta?.refPages)
    const keys = [`v3:upload:${id}:meta`]
    for (let index = 0; index < (meta?.chunks ?? 0); index += 1) keys.push(`v3:upload:${id}:${index}`)
    await this.deleteKeys(keys)
  }

  async deleteKeys(keys) {
    for (let offset = 0; offset < keys.length; offset += MAX_KEYS_PER_DELETE) {
      await this.storage.delete(keys.slice(offset, offset + MAX_KEYS_PER_DELETE))
    }
  }

  async rollback() {
    return this.serialize(async () => {
      const previous = await this.storage.get('v3:previous')
      if (!previous || previous.expiresAt <= Date.now()) return json(404, { error: 'no rollback generation' })
      const current = await this.current()
      delete previous.expiresAt
      await this.storage.put({ 'v3:current': previous, 'v3:previous': { ...current, expiresAt: Date.now() + PREVIOUS_TTL_MS } })
      return json(200, { ok: true, epoch: previous.epoch })
    })
  }

  async health() {
    const current = await this.current()
    const previous = await this.storage.get('v3:previous')
    return json(200, {
      ok: true,
      protocol: 3,
      epoch: current.epoch,
      batches: current.batches.length,
      deltaBytes: current.deltaBytes,
      checkpointBytes: current.checkpoint?.bytes ?? 0,
      previousExpiresAt: previous?.expiresAt ?? null,
    })
  }

  async reset() {
    return this.serialize(async () => {
      await this.storage.deleteAll()
      return json(200, { ok: true, cleared: true })
    })
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return json(204)
    const secret = env.RELAY_SECRET
    if (!secret) return json(500, { error: 'relay not configured' })
    const url = new URL(request.url)
    const separator = url.pathname.indexOf('/', 1)
    const segment = separator === -1 ? url.pathname.slice(1) : url.pathname.slice(1, separator)
    if (!secretMatches(segment, secret)) return json(404, { error: 'not found' })
    const path = separator === -1 ? '/' : url.pathname.slice(separator)
    const room = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName('default'))
    const internal = new URL(`https://relay.internal${path}`)
    internal.search = url.search
    return room.fetch(new Request(internal, request))
  },
}
