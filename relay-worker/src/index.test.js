import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import test from 'node:test'

import { RelayRoom } from './index.js'

if (!globalThis.crypto) globalThis.crypto = webcrypto

const CHUNK_BYTES = 96 * 1024

class MemoryStorage {
  values = new Map()

  async get(key) {
    if (Array.isArray(key)) {
      assert(key.length <= 128, 'Durable Object get exceeded 128 keys')
      const found = new Map()
      for (const entry of key) if (this.values.has(entry)) found.set(entry, structuredClone(this.values.get(entry)))
      return found
    }
    return structuredClone(this.values.get(key))
  }

  async list({ prefix = '' } = {}) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => [key, structuredClone(value)]))
  }

  async put(keyOrEntries, value) {
    const entries = typeof keyOrEntries === 'string'
      ? [[keyOrEntries, value]]
      : Object.entries(keyOrEntries)
    assert(entries.length <= 128, 'Durable Object put exceeded 128 keys')
    for (const [key, entry] of entries) {
      const bytes = entry instanceof ArrayBuffer
        ? entry.byteLength
        : Buffer.byteLength(JSON.stringify(entry))
      assert(bytes <= 128 * 1024, `${key} exceeded the Durable Object value limit`)
      this.values.set(key, structuredClone(entry))
    }
  }

  async delete(keys) {
    const list = Array.isArray(keys) ? keys : [keys]
    assert(list.length <= 128, 'Durable Object delete exceeded 128 keys')
    for (const key of list) this.values.delete(key)
  }

  async deleteAll() {
    this.values.clear()
  }
}

async function body(response) {
  const parsed = await response.json()
  assert(response.ok, `${response.status}: ${JSON.stringify(parsed)}`)
  return parsed
}

test('Durable Object contract chunks values and rolls back generations', async () => {
  const storage = new MemoryStorage()
  const room = new RelayRoom({ storage })

  assert.equal((await room.fetch(new Request('https://relay/pull'))).status, 404)
  assert.equal((await room.fetch(new Request('https://relay/push', { method: 'POST' }))).status, 404)
  const initial = await body(await room.fetch(new Request('https://relay/v3/manifest?epoch=&after=0')))
  const batch = new Uint8Array(CHUNK_BYTES * 2 + 5).fill(7)
  const accepted = await body(await room.fetch(new Request('https://relay/v3/batches', {
    method: 'POST',
    headers: {
      'x-balance-epoch': initial.epoch,
      'x-balance-device': 'device-token',
      'x-balance-batch': 'batch-token',
    },
    body: batch,
  })))
  assert.equal(accepted.sequence, 1)
  const manifest = await body(await room.fetch(new Request(`https://relay/v3/manifest?epoch=${initial.epoch}&after=0`)))
  assert.equal(manifest.batches[0].chunks, 3)

  const checkpoint = new Uint8Array(CHUNK_BYTES + 9).fill(8)
  const metadata = {
    uploadId: 'checkpoint-upload',
    expectedEpoch: initial.epoch,
    expectedLatestSequence: 1,
    newEpoch: 'new-epoch',
    chunks: 2,
    byteLength: checkpoint.byteLength,
  }
  await body(await room.fetch(new Request('https://relay/v3/checkpoints/start', {
    method: 'POST', body: JSON.stringify(metadata), headers: { 'content-type': 'application/json' },
  })))
  for (let index = 0; index < metadata.chunks; index += 1) {
    await body(await room.fetch(new Request(`https://relay/v3/checkpoints/${metadata.uploadId}/${index}`, {
      method: 'PUT', body: checkpoint.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES),
    })))
  }
  await body(await room.fetch(new Request('https://relay/v3/checkpoints/commit', {
    method: 'POST', body: JSON.stringify(metadata), headers: { 'content-type': 'application/json' },
  })))

  const rollback = await body(await room.fetch(new Request('https://relay/v3/rollback', { method: 'POST' })))
  assert.equal(rollback.epoch, initial.epoch)
})

// Seeded yields exercise actual asynchronous storage boundaries. Storage returns
// copies, like Durable Object storage: shared object references can conceal lost
// updates in an in-memory test double.
class ScheduledStorage extends MemoryStorage {
  constructor(seed) {
    super()
    this.seed = seed
  }

  async yieldAtBoundary() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    for (let count = this.seed % 3; count > 0; count -= 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  async get(key) { await this.yieldAtBoundary(); return super.get(key) }
  async put(key, value) { await this.yieldAtBoundary(); return super.put(key, value) }
  async delete(keys) { await this.yieldAtBoundary(); return super.delete(keys) }
}

function request(room, path, method = 'GET', value, headers = {}) {
  return room.fetch(new Request(`https://relay${path}`, {
    method, headers,
    ...(value === undefined ? {} : { body: value }),
  }))
}

async function readGeneration(room) {
  const manifest = await body(await request(room, '/v3/manifest'))
  const records = []
  for (const blob of [manifest.checkpoint, ...manifest.batches].filter(Boolean)) {
    const chunks = []
    for (let index = 0; index < blob.chunks; index += 1) {
      const response = await request(room, `/v3/blobs/${blob.id}/${index}`)
      assert.equal(response.status, 200, `missing committed blob ${blob.id}/${index}`)
      chunks.push(Buffer.from(await response.arrayBuffer()))
    }
    records.push(...JSON.parse(Buffer.concat(chunks).toString()))
  }
  return { manifest, records }
}

for (let seed = 1; seed <= 16; seed += 1) {
  test(`seed ${seed}: concurrent uploads, lost acknowledgements and checkpoint CAS preserve every accepted record`, async () => {
    const room = new RelayRoom({ storage: new ScheduledStorage(seed) })
    const accepted = new Set()
    await body(await request(room, '/v3/manifest'))
    for (let round = 0; round < 4; round += 1) {
      const before = await readGeneration(room)
      const checkpoint = Buffer.from(JSON.stringify(before.records))
      const metadata = {
        uploadId: `upload-${seed}-${round}`,
        expectedEpoch: before.manifest.epoch,
        expectedLatestSequence: before.manifest.latestSequence,
        newEpoch: `epoch-${seed}-${round}`,
        chunks: 1,
        byteLength: checkpoint.byteLength,
      }
      await body(await request(room, '/v3/checkpoints/start', 'POST', JSON.stringify(metadata)))
      await body(await request(room, `/v3/checkpoints/${metadata.uploadId}/0`, 'PUT', checkpoint))
      const push = async (record, retry = false) => {
        const headers = {
          'x-balance-epoch': before.manifest.epoch,
          'x-balance-device': `device-${record % 3}`,
          'x-balance-batch': `batch-${seed}-${record}`,
        }
        const response = await request(room, '/v3/batches', 'POST', JSON.stringify([record]), headers)
        assert([200, 409].includes(response.status), `unexpected upload status ${response.status}`)
        if (response.ok) {
          accepted.add(record)
          const acknowledgement = await response.json()
          if (retry) {
            // The client lost the successful response and repeats its durable
            // batch. A generation switch can reject the retry; otherwise it
            // must return the same sequence without duplicating the blob.
            const duplicate = await request(room, '/v3/batches', 'POST', JSON.stringify([record]), headers)
            assert([200, 409].includes(duplicate.status))
            if (duplicate.ok) {
              const result = await duplicate.json()
              assert.equal(result.sequence, acknowledgement.sequence)
              assert.equal(result.duplicate, true)
            }
          }
        }
      }
      const work = Array.from({ length: 8 }, (_, index) => () => push(round * 8 + index, true))
      // Alternate which side enters first; seeded storage yields determine the
      // remaining interleaving. CAS must never erase an acknowledged upload.
      work.splice((seed + round) % 9, 0, async () => {
        const result = await request(room, '/v3/checkpoints/commit', 'POST', JSON.stringify(metadata))
        assert([200, 409].includes(result.status), `unexpected checkpoint status ${result.status}`)
      })
      await Promise.all(work.map((run) => run()))
      const active = await body(await request(room, '/v3/manifest'))
      for (let index = 0; index < 8; index += 1) {
        const record = round * 8 + index
        if (accepted.has(record)) continue
        // A conflicted client refreshes its epoch and restages the unsent
        // operation. This models recovery after the competing checkpoint wins.
        await body(await request(room, '/v3/batches', 'POST', JSON.stringify([record]), {
          'x-balance-epoch': active.epoch,
          'x-balance-device': `device-${record % 3}`,
          'x-balance-batch': `retry-${seed}-${record}`,
        }))
        accepted.add(record)
      }
      const after = await readGeneration(room)
      assert.deepEqual([...after.records].sort((a, b) => a - b), [...accepted].sort((a, b) => a - b))
      assert.equal(new Set(after.records).size, after.records.length, 'acknowledgement retries duplicated records')
      assert.deepEqual(after.manifest.batches.map((batch) => batch.sequence),
        Array.from({ length: after.manifest.latestSequence }, (_, index) => index + 1))
    }
  })
}

async function uploadAsset(room, asset, bytes, upload = 'upload-1') {
  const chunks = Math.ceil(bytes.byteLength / CHUNK_BYTES)
  let last
  for (let index = 0; index < chunks; index += 1) {
    last = await request(room, `/v3/assets/${asset}/${index}`, 'PUT',
      bytes.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES), {
        'x-balance-asset-chunks': String(chunks),
        'x-balance-asset-bytes': String(bytes.byteLength),
        'x-balance-asset-upload': upload,
      })
    assert.equal(last.status, 200, await last.clone().text())
  }
  return last.json()
}

async function readAsset(room, asset, chunks) {
  const parts = []
  for (let index = 0; index < chunks; index += 1) {
    const response = await request(room, `/v3/assets/${asset}/${index}`)
    assert.equal(response.status, 200)
    parts.push(Buffer.from(await response.arrayBuffer()))
  }
  return Buffer.concat(parts)
}

async function pushBatch(room, epoch, batchId, assets = []) {
  return request(room, '/v3/batches', 'POST', new Uint8Array([1, 2, 3]), {
    'x-balance-epoch': epoch,
    'x-balance-device': 'device-token',
    'x-balance-batch': batchId,
    ...(assets.length ? { 'x-balance-assets': assets.join(',') } : {}),
  })
}

async function commitCheckpoint(room, manifest, uploadId, extra = {}) {
  const checkpoint = new Uint8Array(17).fill(4)
  const metadata = {
    uploadId,
    expectedEpoch: manifest.epoch,
    expectedLatestSequence: manifest.latestSequence,
    newEpoch: `epoch-${uploadId}`,
    chunks: 1,
    byteLength: checkpoint.byteLength,
    ...extra,
  }
  await body(await request(room, '/v3/checkpoints/start', 'POST', JSON.stringify(metadata)))
  await body(await request(room, `/v3/checkpoints/${uploadId}/0`, 'PUT', checkpoint))
  return request(room, '/v3/checkpoints/commit', 'POST', JSON.stringify(metadata))
}

test('assets are stored once, never mix two uploads, and gate the batches that reference them', async () => {
  const room = new RelayRoom({ storage: new MemoryStorage() })
  const manifest = await body(await request(room, '/v3/manifest'))
  assert.deepEqual(manifest.features, ['assets', 'checkpointHeaders', 'previousBatches'])
  const asset = 'a'.repeat(32)
  const bytes = Buffer.alloc(CHUNK_BYTES * 2 + 11)
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251

  assert.deepEqual((await body(await request(room, '/v3/assets/query', 'POST',
    JSON.stringify({ tokens: [asset] })))).missing, [asset])
  const rejected = await pushBatch(room, manifest.epoch, 'needs-asset', [asset])
  assert.equal(rejected.status, 424)
  assert.deepEqual((await rejected.json()).missing, [asset])

  // A second device starting the same asset while the first is mid-upload is
  // refused: the two ciphertexts differ and must never be interleaved.
  const first = await request(room, `/v3/assets/${asset}/0`, 'PUT', bytes.subarray(0, CHUNK_BYTES), {
    'x-balance-asset-chunks': '3', 'x-balance-asset-bytes': String(bytes.length), 'x-balance-asset-upload': 'first',
  })
  assert.equal((await first.json()).complete, false)
  const competing = await request(room, `/v3/assets/${asset}/1`, 'PUT', bytes.subarray(CHUNK_BYTES, CHUNK_BYTES * 2), {
    'x-balance-asset-chunks': '3', 'x-balance-asset-bytes': String(bytes.length), 'x-balance-asset-upload': 'second',
  })
  assert.equal(competing.status, 409)
  assert.equal((await request(room, `/v3/assets/${asset}/0`)).status, 404, 'incomplete assets are not served')
  const wrongLength = await request(room, `/v3/assets/${asset}/1`, 'PUT', bytes.subarray(0, 10), {
    'x-balance-asset-chunks': '3', 'x-balance-asset-bytes': String(bytes.length), 'x-balance-asset-upload': 'first',
  })
  assert.equal(wrongLength.status, 400)

  assert.equal((await uploadAsset(room, asset, bytes, 'first')).complete, true)
  assert.deepEqual(await readAsset(room, asset, 3), bytes)
  const repeated = await uploadAsset(room, asset, Buffer.alloc(bytes.length, 9), 'third')
  assert.equal(repeated.duplicate, true)
  assert.deepEqual(await readAsset(room, asset, 3), bytes, 'a complete asset is never overwritten')
  assert.deepEqual(await body(await request(room, '/v3/assets/query', 'POST',
    JSON.stringify({ tokens: [asset] }))), { missing: [], sizes: { [asset]: bytes.length } })

  const accepted = await body(await pushBatch(room, manifest.epoch, 'has-asset', [asset]))
  assert.equal(accepted.sequence, 1)
  assert.equal((await pushBatch(room, manifest.epoch, 'bad-list', ['not a token'])).status, 400)
  assert.equal((await pushBatch(room, manifest.epoch, 'dupes', [asset, asset])).status, 400)
})

test('a stale asset upload is replaced instead of blocking the asset forever', async () => {
  const room = new RelayRoom({ storage: new MemoryStorage() })
  const asset = 'b'.repeat(32)
  const bytes = Buffer.alloc(CHUNK_BYTES + 1, 3)
  const realNow = Date.now
  try {
    const started = realNow()
    Date.now = () => started
    await request(room, `/v3/assets/${asset}/0`, 'PUT', bytes.subarray(0, CHUNK_BYTES), {
      'x-balance-asset-chunks': '2', 'x-balance-asset-bytes': String(bytes.length), 'x-balance-asset-upload': 'crashed',
    })
    Date.now = () => started + 11 * 60 * 1000
    assert.equal((await uploadAsset(room, asset, bytes, 'retry')).complete, true)
    assert.deepEqual(await readAsset(room, asset, 2), bytes)
  } finally {
    Date.now = realNow
  }
})

test('checkpoint headers and previous batches reach a device on the old generation', async () => {
  const room = new RelayRoom({ storage: new MemoryStorage() })
  const initial = await body(await request(room, '/v3/manifest'))
  for (const id of ['one', 'two', 'three']) await body(await pushBatch(room, initial.epoch, id))
  const full = await body(await request(room, `/v3/manifest?epoch=${initial.epoch}&after=0`))
  assert.equal(full.previous, undefined, 'a current device gets no previous generation')

  const asset = 'c'.repeat(32)
  const missing = await commitCheckpoint(room, full, 'needs-asset', { assets: [asset], header: 'aGVhZGVy' })
  assert.equal(missing.status, 424, 'a checkpoint cannot commit while an asset it references is missing')
  await uploadAsset(room, asset, Buffer.alloc(40, 1))
  await body(await request(room, '/v3/checkpoints/commit', 'POST', JSON.stringify({
    uploadId: 'needs-asset', expectedEpoch: full.epoch, expectedLatestSequence: 3, newEpoch: 'epoch-needs-asset',
  })))
  const badHeader = await request(room, '/v3/checkpoints/start', 'POST', JSON.stringify({
    uploadId: 'bad-header', expectedEpoch: 'epoch-needs-asset', expectedLatestSequence: 0,
    newEpoch: 'never', chunks: 1, byteLength: 1, header: 'not base64!',
  }))
  assert.equal(badHeader.status, 400)

  const behind = await body(await request(room, `/v3/manifest?epoch=${initial.epoch}&after=1`))
  assert.equal(behind.epoch, 'epoch-needs-asset')
  assert.equal(behind.checkpoint.header, 'aGVhZGVy')
  assert.equal(behind.previous.epoch, initial.epoch)
  assert.equal(behind.previous.latestSequence, 3)
  assert.deepEqual(behind.previous.batches.map((batch) => batch.sequence), [2, 3])
  for (const batch of behind.previous.batches) {
    assert.equal((await request(room, `/v3/blobs/${batch.id}/0`)).status, 200)
  }
  const unknown = await body(await request(room, '/v3/manifest?epoch=someone-else&after=0'))
  assert.equal(unknown.previous, undefined)
  const current = await body(await request(room, `/v3/manifest?epoch=${behind.epoch}&after=0`))
  assert.equal(current.checkpoint, null, 'the header is sent only with a new generation')
})

test('assets are collected once no retained generation references them', async () => {
  const storage = new MemoryStorage()
  const room = new RelayRoom({ storage })
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    const kept = 'd'.repeat(32)
    const dropped = 'e'.repeat(32)
    const orphan = 'f'.repeat(32)
    for (const asset of [kept, dropped, orphan]) await uploadAsset(room, asset, Buffer.alloc(30, 2))
    const first = await body(await request(room, '/v3/manifest'))
    await body(await pushBatch(room, first.epoch, 'with-dropped', [dropped]))
    const withBatch = await body(await request(room, `/v3/manifest?epoch=${first.epoch}&after=0`))
    await body(await commitCheckpoint(room, withBatch, 'gen-2', { assets: [kept] }))
    const second = await body(await request(room, '/v3/manifest'))
    await body(await commitCheckpoint(room, second, 'gen-3', { assets: [kept] }))
    // gen-1 (the batch referencing `dropped`) is gone; gen-2 is the previous.
    now += 25 * 60 * 60 * 1000
    await request(room, '/health')
    const query = await body(await request(room, '/v3/assets/query', 'POST',
      JSON.stringify({ tokens: [kept, dropped, orphan] })))
    assert.deepEqual(query.missing, [dropped, orphan])
    assert.equal([...storage.values.keys()].some((key) => key.includes(dropped)), false, 'collected chunks are deleted')
    assert.equal([...storage.values.keys()].some((key) => key.startsWith('v3:refs:b-1-')), false)
  } finally {
    Date.now = realNow
  }
})
