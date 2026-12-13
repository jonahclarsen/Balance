<script lang="ts">
  import { onDestroy } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import OverlayModal from './OverlayModal.svelte'
  import { missedRequest, situate } from './situate/store'
  import { clockTime } from './situate/ui'
  type Row = { id: number; app: string; appName?: string; blockedModes?: string[]; title: string; text: string; received: number }
  // Discord has its own mode and its chatter isn't worth catching up on.
  const SKIPPED_APPS = ['com.discord']
  const SEEN_KEY = 'balance-situate-missed-seen'
  const DISPLAY_MS = 60_000
  let rows: Row[] = []
  let showing = false
  let request = 0
  let expiresAt = 0
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  $: mode = $situate.modes.find(m => m.id === $missedRequest?.mode)
  $: groups = [...rows.reduce((map, row) => map.set(row.app, [...(map.get(row.app) ?? []), row]), new Map<string, Row[]>()).values()]
  $: void load($missedRequest)

  function clearExpiry() {
    clearTimeout(expiryTimer)
    expiresAt = 0
  }
  function close() {
    clearExpiry()
    missedRequest.set(null)
  }
  function expireIfDue() {
    if (!expiresAt || Date.now() < expiresAt) return false
    close()
    return true
  }
  function startExpiry() {
    clearTimeout(expiryTimer)
    expiresAt = Date.now() + DISPLAY_MS
    expiryTimer = setTimeout(close, DISPLAY_MS)
  }
  onDestroy(() => {
    request++
    clearExpiry()
  })

  function seen(): Record<string, number> {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') ?? {} } catch { return {} }
  }
  async function load(current: typeof $missedRequest) {
    const token = ++request
    clearExpiry()
    rows = []; showing = false
    if (!current) return
    // Offer each notification once, even if the mode turns off again in the same period.
    const since = Math.max(current.since, seen()[current.mode] ?? 0)
    const found: Row[] = []
    try {
      let last: Row | undefined
      for (let page = 0; page < 5; page++) {
        const result = await invoke<{ rows: Row[]; hasMore: boolean }>('situate_notifications', { action: 'list', query: { mode: current.mode, blocked: true, sort: 'received', since, before: last?.received, beforeId: last?.id } })
        found.push(...result.rows.filter(r => r.blockedModes?.includes(current.mode) && !SKIPPED_APPS.includes(r.app)))
        last = result.rows.at(-1)
        if (!result.hasMore || !last) break
      }
    } catch { /* No history access: nothing to offer. */ }
    if (token !== request) return
    try { localStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen(), [current.mode]: Date.now() })) } catch { }
    if (found.length) {
      rows = found
      startExpiry()
    } else close()
  }
  function show() {
    if (expireIfDue()) return
    showing = true
    startExpiry()
  }
  function open(row: Row) {
    if (expireIfDue()) return
    void invoke('situate_notifications', { action: 'open', query: { id: row.id } }).catch(() => {})
  }
</script>
<svelte:document on:visibilitychange={expireIfDue} />
{#if $missedRequest && mode && rows.length}
  {#if showing}
    <OverlayModal title={`Missed during ${mode.name}`} onClose={close} maxWidth={520} z={150}>
      <div class="missed">
        {#each groups as group (group[0].app)}
          <section><h3>{group[0].appName || group[0].app}</h3>
            {#each group as row (row.id)}<button type="button" class="row" on:click={() => open(row)}><span>{clockTime(row.received)}</span>{#if row.title}<strong>{row.title}</strong>{/if}{#if row.text}<span class="text">{row.text}</span>{/if}</button>{/each}
          </section>
        {/each}
      </div>
    </OverlayModal>
  {:else}
    <OverlayModal title={`${rows.length} missed`} onClose={close} maxWidth={420} z={150}>
      <div class="ask"><button type="button" on:click={close}>Skip</button><button type="button" on:click={show}>Show</button></div>
    </OverlayModal>
  {/if}
{/if}
<style>
  .ask { display: flex; gap: 12px; padding: 8px 0 12px; } .ask button { flex: 1; min-height: 52px; font-size: 1.05rem; }
  .missed { display: grid; gap: 20px; padding-bottom: 12px; } h3 { margin: 0 0 8px; font-size: 0.95rem; }
  section { display: grid; gap: 6px; }
  .row { display: grid; gap: 4px; text-align: left; padding: 12px; white-space: normal; overflow-wrap: anywhere; }
  .row span:first-child { font-size: 12px; opacity: 0.7; } .text { white-space: pre-line; display: -webkit-box; -webkit-line-clamp: 4; line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
</style>
