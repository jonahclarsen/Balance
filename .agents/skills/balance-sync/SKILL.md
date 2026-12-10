---
name: balance-sync
description: Develop, debug, deploy, or test Balance's multi-device sync and relay systems. Use for the native Rust op-log engine, device pairing, E2EE envelopes, relay protocols, checkpoints and generations, the Cloudflare relay Worker, foreground or Android background scheduling, quarantined batches, relay rollback or reset, and sync CI changes. Do not use for unrelated database or UI work.
---

# Balance sync

Work on Balance's multi-device sync without weakening encryption, exposing relay
credentials, inspecting personal application data, or breaking protocol
compatibility.

## Start with the invariants

- Read and obey the repository `AGENTS.md`, especially the public-repository,
  database privacy, worktree, and Android CI rules.
- Never retrieve or use the user's database recovery key, and never open or
  decrypt the user's installed database or a backup. Use generated databases,
  synthetic data, and test-only keys.
- Keep relay secrets out of tracked files. Use environment variables, Wrangler
  secrets, or another gitignored secret store.
- Do not build, initialize, link, emulate, or install Android locally. Exercise
  the generator locally, then verify Android behavior through
  `.github/workflows/android.yml` after pushing.
- Use `pnpm`, not `npm`. Run Cloudflare Wrangler with Node 22 on this machine;
  Node 24.2.0 fails OAuth and API requests with `internalConnectMultiple` or
  `EBADF`.

## Know the architecture

Sync is a native Rust op-log reconciliation engine in `src-tauri/src/sync/`,
with the frontend in `src/lib/SyncPanel.svelte` and automatic foreground
scheduling in `src/lib/syncScheduler.ts`. Devices pair via QR codes and exchange
compressed E2EE envelopes using XChaCha20-Poly1305.

The internet relay is the durable path and uploads incremental operation
batches. Paired devices on one network also exchange operations directly; see
below. No SQLite extension is loaded on any platform, so there is nothing sync-specific to
cross-compile for Android. The Android workflow still needs the NDK because it
cross-compiles the vendored OpenSSL linked by SQLCipher.

The app syncs after persisted edits with a two-second debounce and at launch,
resume, focus, and online events. Visible polling runs every two seconds after
recent changes and every eight seconds when quiet; hidden polling is every five
minutes. Android additionally runs network-constrained one-time WorkManager passes at
a best-effort five-minute cadence, because periodic WorkManager requests have a
15-minute minimum. Successful passes append the next delayed request. An
allow-while-idle alarm provides an additional expedited wakeup, and boot/package
replacement restores both paths. Neither alarms nor expedited jobs guarantee a
five-minute deadline under Doze, quotas, or manufacturer battery restrictions.
Do not describe background refresh as guaranteed or verify it only by checking
that a job/alarm was registered: the Android smoke test must complete successive
passes across cached-process death without reopening the activity.
Each pass records its outcome in `background-sync-status.json` beside the
database, which the Android Sync panel shows. The CI-only generator is
`.github/scripts/configure-android-background-sync.mjs`; never generate or build
that Android project locally.

For new persisted actions or record schemas, read
[balance-operations](../balance-operations/SKILL.md). Version 6 envelopes carry
generic record patches and preserve unfamiliar collections in checkpoints;
versions 4 and 5 remain readable for upgrades. Protocol 8 adds durable day
identity and observed template regeneration; protocols 6 and 7 remain readable.
See [day regeneration](../../../docs/day-regeneration-sync.md) for the rollout
and retained-history recovery contract.

Unreadable batches are quarantined and retried without acknowledging past the
failed sequence. Never silently skip them or promote a partial checkpoint.

## Keep relay catch-up incremental

A device that was away must not re-download the whole state when nothing it
lacks is in it. Three mechanisms in `sync/relay_client.rs` do this; each falls
back to the plain checkpoint download, never to skipping data:

- **Assets.** String literals of 16 KiB or more (images) leave relay envelopes
  as encrypted assets named by an HMAC of their content
  (`sync/relay_assets.rs`). An envelope that uses them is version 9 and lists
  `externals`; older apps refuse it with "Update required". A device looks for
  a literal in its own log, history and images before fetching it, and every
  fetched asset is checked against its token. The relay refuses a batch or
  checkpoint that references an incomplete asset (424) and collects
  unreferenced assets after a day.
- **Checkpoint headers.** The compacting device seals a header with the new
  checkpoint's frontiers, base checkpoint, author-local fields, retained image
  ids, the operations it had not sent yet, and an HMAC fingerprint of the
  canonical checkpoint payload. A device on the same base with every covered
  operation rebuilds the checkpoint in a rolled-back transaction and installs it
  only if the fingerprint matches. A mismatch downloads the author's copy, which
  replaces the drifted state, and is counted in the `sync_checkpoint_rebuilds`
  metadata (`rebuilt`, `downloaded`, `mismatched`, `lastMismatchAtMs`).
- **Previous batches.** A device still on the previous generation is sent its
  remaining batches first, which usually makes the rebuild possible.

Interrupted checkpoint and asset downloads resume from a cache of ciphertext
chunks under the app data directory. If a blob built partly from cache fails to
decrypt or verify, the cache is discarded and the blob fetched once more. With a
relay configured, the coordinator compacts through the relay
(`force_checkpoint`) instead of locally, unless the log grows to four times the
local limits. Passes emit `balance-sync-progress` for the UI.

Test these with `ReferenceRelay::debug()` in `sync/tests.rs`, which counts
requests and can expire the previous generation, delete an asset, or fail
downloads; `ReferenceRelay::legacy()` serves the contract without the new
features.
Well-formed additive feature data uses the generic storage path and should not
need a feature-specific handler on the receiving device.

## Keep direct local-network sync secure

`sync/lan.rs` is the protocol and `sync/lan_service.rs` runs it in the app. It
adds no setup step: the frontend scheduler starts it on its first pass and runs
an independent direct pass beside each relay pass, including while the OS reports
no default route. A failed direct pass is never a sync error.

- Connections complete a `Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s` handshake before
  anything else is read. The PSK is HKDF-derived from the pairing secret, so the
  raw key never crosses protocols. Never add a message that is handled, or a
  store call that runs, before the handshake finishes and the Offer decrypts.
- Pre-authentication input stays bounded: 128-byte frames, a total three-second
  deadline, and four concurrent connections.
- mDNS advertises only a random per-launch salt and a truncated HMAC of it. Never
  advertise a device name, device ID, or anything stable. Advertisements are
  unauthenticated, so they only ever decide whom to attempt a handshake with:
  private and link-local IPv4 only, with capped peers and addresses.
- Direct peers must share `PROTOCOL_VERSION`; otherwise the relay carries the
  change. Checkpoints move only toward the side where they win, or two peers
  would resend a losing full state on every pass.
- Keep the `DATABASE_ACCESS_LOCK` rule: `AppStore` takes the guard per call and
  never across socket I/O. A quiet pass with nobody nearby opens no database.
- macOS's Local Network privacy blocks agent and CLI processes here, where it
  surfaces as "No route to host" or silently dropped multicast. The real-multicast
  test is ignored by default and runs in `sync-profile.yml`.

## Run the reference relay safely

Run the Node reference relay with:

```sh
BALANCE_RELAY_SECRET='<24+ url-safe chars>' node scripts/relay-server.mjs
```

It refuses to start without a secret and prints a suggested one. Every route
lives under `/<secret>/`; that path prefix is the access control. Save the relay
URL in the app as the base URL plus that prefix, with no app-side protocol
change. The server binds loopback only unless `BALANCE_RELAY_HOST` overrides it,
so expose it deliberately.

`POST /<secret>/reset` empties the room. Prefer the v3 generation rollback route
when only the current checkpoint is bad.

## Maintain and deploy the Cloudflare relay

`relay-worker/` implements the v3 contract as a Cloudflare Worker. State lives
in a Durable Object because the Worker is stateless and a push must be visible
to the very next pull. Store `RELAY_SECRET` as a Wrangler secret; never place it
in the tracked `wrangler.toml`.

Ciphertext is chunked at 96 KiB because Durable Object storage caps values at
128 KiB. Generations compact after 32 MiB, seven days, or 128 batches. Retain
one prior generation for rollback and catch-up for seven days, then delete it.
The manifest's `features` list (`assets`, `checkpointHeaders`,
`previousBatches`) tells clients what the deployed relay supports. Keep
`scripts/relay-server.mjs` in step with the Worker; both have tests in
`pnpm test:relay`.

From `relay-worker/`, run Wrangler through Node 22, for example:

```sh
pnpm dlx node@22 node_modules/wrangler/bin/wrangler.js deploy
```
