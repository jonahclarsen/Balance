import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import test from 'node:test'

const SECRET = 'balance_relay_test_secret_1234'
const CHUNK_BYTES = 96 * 1024

async function unusedPort() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  assert(address && typeof address === 'object')
  const port = address.port
  probe.close()
  await once(probe, 'close')
  return port
}

async function startRelay(t, env = {}) {
  const port = await unusedPort()
  const child = spawn(process.execPath, ['scripts/relay-server.mjs', String(port)], {
    cwd: process.cwd(),
    env: { ...process.env, BALANCE_RELAY_SECRET: SECRET, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => child.kill())
  const started = Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code]) => {
      throw new Error(`relay exited before listening (${code})`)
    }),
  ])
  await started
  return `http://127.0.0.1:${port}/${SECRET}`
}

async function json(response) {
  const body = await response.json()
  assert(response.ok, `${response.status}: ${JSON.stringify(body)}`)
  return body
}

test('relay v3 incrementally promotes and rolls back bounded generations', async (t) => {
  const base = await startRelay(t)
  assert.equal((await fetch(`${base}x/health`)).status, 404)

  assert.equal((await fetch(`${base}/push`, { method: 'POST' })).status, 404)
  assert.equal((await fetch(`${base}/pull`)).status, 404)

  const initial = await json(await fetch(`${base}/v3/manifest?epoch=&after=0`))
  const batch = Buffer.alloc(CHUNK_BYTES * 2 + 7, 42)
  const headers = {
    'content-type': 'application/octet-stream',
    'x-balance-epoch': initial.epoch,
    'x-balance-device': 'device-token',
    'x-balance-batch': 'batch-token',
  }
  const accepted = await json(await fetch(`${base}/v3/batches`, { method: 'POST', headers, body: batch }))
  assert.equal(accepted.sequence, 1)
  assert.equal(accepted.duplicate, false)
  const duplicate = await json(await fetch(`${base}/v3/batches`, { method: 'POST', headers, body: batch }))
  assert.equal(duplicate.sequence, 1)
  assert.equal(duplicate.duplicate, true)

  const withBatch = await json(await fetch(`${base}/v3/manifest?epoch=${initial.epoch}&after=0`))
  assert.equal(withBatch.batches.length, 1)
  assert.equal(withBatch.batches[0].chunks, 3)
  assert.equal(withBatch.compactRecommended, true)
  const downloaded = []
  for (let index = 0; index < withBatch.batches[0].chunks; index += 1) {
    const response = await fetch(`${base}/v3/blobs/${withBatch.batches[0].id}/${index}`)
    assert.equal(response.status, 200)
    downloaded.push(Buffer.from(await response.arrayBuffer()))
  }
  assert.deepEqual(Buffer.concat(downloaded), batch)

  const checkpoint = Buffer.alloc(CHUNK_BYTES + 13, 99)
  const uploadId = 'checkpoint-upload'
  const newEpoch = 'next-epoch'
  const checkpointMeta = {
    uploadId,
    expectedEpoch: initial.epoch,
    expectedLatestSequence: 1,
    newEpoch,
    chunks: 2,
    byteLength: checkpoint.length,
  }
  await json(await fetch(`${base}/v3/checkpoints/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(checkpointMeta),
  }))
  for (let index = 0; index < checkpointMeta.chunks; index += 1) {
    await json(await fetch(`${base}/v3/checkpoints/${uploadId}/${index}`, {
      method: 'PUT',
      body: checkpoint.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES),
    }))
  }
  await json(await fetch(`${base}/v3/checkpoints/commit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(checkpointMeta),
  }))

  const promoted = await json(await fetch(`${base}/v3/manifest?epoch=${initial.epoch}&after=1`))
  assert.equal(promoted.epoch, newEpoch)
  assert.deepEqual(promoted.checkpoint, { id: `u-${uploadId}`, chunks: 2 })
  assert.deepEqual(promoted.batches, [])
  const rolledBack = await json(await fetch(`${base}/v3/rollback`, { method: 'POST' }))
  assert.equal(rolledBack.epoch, initial.epoch)
  const restored = await json(await fetch(`${base}/v3/manifest?epoch=${newEpoch}&after=0`))
  assert.equal(restored.batches.length, 1)
  assert.equal(restored.batches[0].sequence, 1)

  await json(await fetch(`${base}/reset`, { method: 'POST' }))
  const health = await json(await fetch(`${base}/health`))
  assert.equal(health.protocol, 3)
  assert.equal(health.batches, 0)
})

async function putAsset(base, asset, bytes, upload = 'upload-token') {
  const chunks = Math.ceil(bytes.length / CHUNK_BYTES)
  let response
  for (let index = 0; index < chunks; index += 1) {
    response = await json(await fetch(`${base}/v3/assets/${asset}/${index}`, {
      method: 'PUT',
      headers: {
        'x-balance-asset-chunks': String(chunks),
        'x-balance-asset-bytes': String(bytes.length),
        'x-balance-asset-upload': upload,
      },
      body: bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES),
    }))
  }
  return response
}

test('reference relay stores assets once, serves headers and previous batches, and collects orphans', async (t) => {
  const base = await startRelay(t, { BALANCE_RELAY_DEBUG: '1', BALANCE_RELAY_ASSET_GRACE_MS: '1500' })
  const initial = await json(await fetch(`${base}/v3/manifest?epoch=&after=0`))
  assert.deepEqual(initial.features, ['assets', 'checkpointHeaders', 'previousBatches'])
  const asset = '0123456789abcdef0123456789abcdef'
  const bytes = Buffer.alloc(CHUNK_BYTES + 5, 7)
  const push = (batch, assets) => fetch(`${base}/v3/batches`, {
    method: 'POST',
    headers: {
      'x-balance-epoch': initial.epoch,
      'x-balance-device': 'device-token',
      'x-balance-batch': batch,
      ...(assets ? { 'x-balance-assets': assets } : {}),
    },
    body: Buffer.from([1]),
  })
  const rejected = await push('first', asset)
  assert.equal(rejected.status, 424)
  assert.equal((await putAsset(base, asset, bytes)).complete, true)
  const other = 'b'.repeat(32)
  assert.deepEqual(await json(await fetch(`${base}/v3/assets/query`, {
    method: 'POST', body: JSON.stringify({ tokens: [asset, other] }),
  })), { missing: [other], sizes: { [asset]: bytes.length } })
  assert.equal((await json(await push('first', asset))).sequence, 1)
  await json(await push('second'))
  const chunks = []
  for (let index = 0; index < 2; index += 1) {
    chunks.push(Buffer.from(await (await fetch(`${base}/v3/assets/${asset}/${index}`)).arrayBuffer()))
  }
  assert.deepEqual(Buffer.concat(chunks), bytes)

  const checkpoint = Buffer.from('sealed checkpoint')
  const meta = {
    uploadId: 'upload-1', expectedEpoch: initial.epoch, expectedLatestSequence: 2, newEpoch: 'epoch-2',
    chunks: 1, byteLength: checkpoint.length, assets: [asset], header: 'c2VhbGVkIGhlYWRlcg==',
  }
  await json(await fetch(`${base}/v3/checkpoints/start`, { method: 'POST', body: JSON.stringify(meta) }))
  await json(await fetch(`${base}/v3/checkpoints/upload-1/0`, { method: 'PUT', body: checkpoint }))
  await json(await fetch(`${base}/v3/checkpoints/commit`, { method: 'POST', body: JSON.stringify(meta) }))

  const behind = await json(await fetch(`${base}/v3/manifest?epoch=${initial.epoch}&after=1`))
  assert.equal(behind.checkpoint.header, meta.header)
  assert.deepEqual(behind.previous.batches.map((batch) => batch.sequence), [2])
  assert.equal(behind.previous.latestSequence, 2)

  // The asset is still referenced by the new checkpoint, so it survives.
  await fetch(`${base}/health`)
  assert.deepEqual((await json(await fetch(`${base}/debug/assets`))).map((entry) => entry.token), [asset])
  const orphan = 'fedcba9876543210fedcba9876543210'
  await putAsset(base, orphan, Buffer.from('orphan'))
  await fetch(`${base}/health`)
  assert.equal((await json(await fetch(`${base}/debug/assets`))).length, 2, 'a fresh upload waits for its batch')
  await new Promise((resolve) => setTimeout(resolve, 1600))
  await fetch(`${base}/health`)
  assert.deepEqual((await json(await fetch(`${base}/debug/assets`))).map((entry) => entry.token), [asset])

  const requests = await json(await fetch(`${base}/debug/requests`))
  assert(requests.some((entry) => entry.method === 'PUT' && entry.path === `/v3/assets/${asset}/1`))
})

test('legacy relay mode advertises no features and refuses assets', async (t) => {
  const base = await startRelay(t, { BALANCE_RELAY_LEGACY: '1' })
  const manifest = await json(await fetch(`${base}/v3/manifest?epoch=&after=0`))
  assert.equal(manifest.features, undefined)
  const response = await fetch(`${base}/v3/assets/query`, { method: 'POST', body: '{"tokens":[]}' })
  assert.equal(response.status, 404)
})
