<script lang="ts">
  import { getProjectSortLayouts } from './legacyProjectSort'
  import { onMount } from 'svelte'
  import { invoke, isTauri } from '@tauri-apps/api/core'
  import { plannerStore } from './store'
  import { createId } from './planner'
  import { navigationURL } from './navigationLinks'
  import { FONT, distance, syncSortProjects, type Point, type ProjectSort, type ProjectSortSlip } from './projectSort'
  import { SortScene, clamp } from './projectSortScene'
  import ImaxButton from './ImaxButton.svelte'

  export let linkedId = ''
  export let onBack: () => void
  export let maximized = false
  export let onToggleImax: (event: MouseEvent) => void
  let canvas: HTMLCanvasElement
  let scene: SortScene | undefined
  let selectedId = ''
  let observedLink: string | undefined
  let library = false
  let message = ''
  let contact: number | null = null
  let before: ProjectSort[] = []
  let after: ProjectSort[] = []
  let lastWritten: ProjectSort | undefined
  let selectedTitle = ''
  let over = false
  let titleDraft = ''
  let titleFor = ''
  $: sorts = getProjectSortLayouts($plannerStore)
  $: saved = sorts.filter((s) => s.savedAt).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  $: current = sorts.find((s) => s.id === selectedId)
  $: started = !!current?.slips.some((s) => s.position)
  $: if (current && (titleFor !== current.id || document.activeElement?.id !== 'sort-title')) {
    titleFor = current.id
    titleDraft = current.title ?? ''
  }
  $: if (scene && observedLink !== linkedId) {
    observedLink = linkedId
    if (linkedId) select(linkedId)
    else openDraft()
  }
  $: if (scene && current) refresh(scene, current, $plannerStore.projects)
  function refresh(table: SortScene, record: ProjectSort, projects: typeof $plannerStore.projects) {
    const next = syncSortProjects(record, projects, table.measure)
    if (next !== record) {
      write(next, record)
      return
    }
    if (table.sort === record) return
    if (lastWritten !== record) {
      before = []
      after = []
      dropDrag()
    }
    table.update(record)
  }
  function dropDrag() {
    contact = null
    swallowNextClick = false
    if (scene?.drag) {
      scene.drag = null
      scene.render()
    }
  }
  function select(id: string) {
    dropDrag()
    before = []
    after = []
    selectedTitle = ''
    message = ''
    library = false
    selectedId = id
    const record = getProjectSortLayouts($plannerStore).find((s) => s.id === id)
    if (record && scene) refresh(scene, record, $plannerStore.projects)
  }
  export function showSaved(id: string) {
    select(id)
  }
  function openDraft() {
    const draft = getProjectSortLayouts($plannerStore).find((s) => !s.savedAt)
    if (draft) {
      select(draft.id)
      return
    }
    if (!scene) return
    const next = freshTable(createId('sort'), scene)
    select(next.id)
    write(next)
  }
  function freshTable(id: string, table: SortScene, title?: string): ProjectSort {
    const seed: ProjectSort = { id, startedAt: new Date().toISOString(), ...(title ? { title } : {}), slips: [], strokes: [] }
    return syncSortProjects(seed, $plannerStore.projects, table.measure)
  }
  function startOver() {
    const t = scene
    if (!t?.sort || t.sort.savedAt) return
    dropDrag()
    const old = t.sort
    checkpoint(old)
    write(freshTable(old.id, t, old.title), old)
    message = ''
  }
  function write(next: ProjectSort, prev?: ProjectSort) {
    lastWritten = next
    plannerStore.putProjectSort(next, prev)
    if (
      scene &&
      selectedId === next.id &&
      getProjectSortLayouts($plannerStore).find((s) => s.id === next.id) === next
    )
      scene.update(next)
  }
  function checkpoint(record: ProjectSort) {
    before = [...before.slice(-39), record]
    after = []
  }
  function stepHistory(redo: boolean) {
    const table = scene
    if (!table?.sort || table.sort.savedAt) return
    if (table.drag) {
      dropDrag()
      return
    }
    const stack = redo ? after : before,
      next = stack.at(-1)
    if (!next) return
    if (redo) {
      after = after.slice(0, -1)
      before = [...before, table.sort]
    } else {
      before = before.slice(0, -1)
      after = [...after, table.sort]
    }
    write(next, table.sort)
  }
  // The table is the whole workspace: a transparent canvas laid over it that
  // takes the pointer only where a slip is, so the controls beneath still work.
  function fitTable() {
    const ws = canvas?.closest<HTMLElement>('.workspace')
    if (!ws) return
    const r = ws.getBoundingClientRect()
    const top = Math.max(0, r.top + ws.clientTop),
      bottom = Math.min(window.innerHeight, r.bottom)
    Object.assign(canvas.style, {
      left: `${r.left + ws.clientLeft}px`,
      top: `${top}px`,
      width: `${ws.clientWidth}px`,
      height: `${Math.max(1, bottom - top)}px`,
    })
    scene?.resize(ws.clientWidth, Math.max(1, bottom - top))
  }
  onMount(() => {
    let disposed = false
    const ws = canvas.closest<HTMLElement>('.workspace')
    const observer = new ResizeObserver(fitTable)
    fitTable()
    void document.fonts
      .load(FONT)
      .catch(() => {})
      .then(() => {
        if (disposed) return
        scene = new SortScene(canvas)
        fitTable()
        if (ws) observer.observe(ws)
      })
    const listeners: [string, (e: never) => void, boolean][] = [
      ['pointerdown', down, true],
      ['pointermove', move, true],
      ['pointerup', up, true],
      ['pointercancel', dropDrag, true],
      ['click', swallowClick, true],
      ['resize', fitTable, false],
      ['blur', dropDrag, false],
    ]
    for (const [type, fn, capture] of listeners) window.addEventListener(type, fn as EventListener, capture)
    return () => {
      disposed = true
      observer.disconnect()
      for (const [type, fn, capture] of listeners) window.removeEventListener(type, fn as EventListener, capture)
      document.documentElement.classList.remove('sort-slip-over', 'sort-slip-held')
      scene?.destroy()
    }
  })
  $: if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('sort-slip-over', over && contact === null)
    document.documentElement.classList.toggle('sort-slip-held', contact !== null)
  }
  // Pointer events reach the slips only inside the workspace, never through
  // the sidebar, a dialog or a menu laid over it.
  function onTable(event: PointerEvent) {
    const target = event.target as Element | null
    return (
      !library &&
      !!target?.closest('.workspace') &&
      !target.closest('[role="dialog"], [role="menu"]') &&
      !document.querySelector('[role="dialog"]')
    )
  }
  let swallowNextClick = false
  function swallowClick(event: MouseEvent) {
    if (!swallowNextClick) return
    swallowNextClick = false
    event.preventDefault()
    event.stopPropagation()
  }
  function local(event: PointerEvent): Point {
    const b = canvas.getBoundingClientRect()
    return [
      ((event.clientX - b.left) * canvas.clientWidth) / b.width,
      ((event.clientY - b.top) * canvas.clientHeight) / b.height,
    ]
  }
  function down(event: PointerEvent) {
    const t = scene
    if (!t?.sort || !event.isPrimary || event.button !== 0 || t.sort.savedAt || contact !== null) return
    if (!onTable(event)) return
    const p = local(event)
    const slip = t.hit(p)
    if (!slip) return
    event.preventDefault()
    event.stopPropagation()
    swallowNextClick = true
    canvas.focus({ preventScroll: true })
    contact = event.pointerId
    t.selected = slip.id
    selectedTitle = slip.title
    const pose = t.position(slip)
    t.drag = {
      id: slip.id,
      origin: p,
      cursor: p,
      offset: [(pose.x - p[0]) / pose.scale, (pose.y - p[1]) / pose.scale],
      start: performance.now(),
    }
    t.render()
  }
  function move(event: PointerEvent) {
    const t = scene
    if (!t?.sort) return
    if (!t.drag) {
      over = !t.sort.savedAt && event.pointerType === 'mouse' && onTable(event) && !!t.hit(local(event))
      return
    }
    if (contact !== event.pointerId) return
    event.preventDefault()
    t.drag.cursor = local(event)
    t.render()
  }
  function place(s: ProjectSortSlip, x: number, y: number) {
    const t = scene!
    const z = Math.max(0, ...t.sort.slips.map((s) => s.position?.z ?? 0)) + 1
    checkpoint(t.sort)
    write(
      {
        ...t.sort,
        slips: t.sort.slips.map((p) =>
          p.id === s.id ? { ...p, position: { x: clamp(x, 0, 1), y: clamp(y, 0, 1), z } } : p,
        ),
      },
      t.sort,
    )
  }
  function up(event: PointerEvent) {
    const t = scene
    if (contact !== event.pointerId || !t?.drag) return
    t.drag.cursor = local(event)
    const slip = t.sort.slips.find((s) => s.id === t.drag!.id)
    const moved = distance(t.drag.origin, t.drag.cursor)
    // Settle at the resting size, keeping the grabbed point under the pointer.
    const { offset, cursor } = t.drag
    t.drag = null
    contact = null
    if (slip) {
      const resting = t.position(slip).scale
      if (moved > 3) place(slip, (cursor[0] + offset[0] * resting) / t.w, (cursor[1] + offset[1] * resting) / t.h)
      else if ((slip.position?.z ?? -1) < Math.max(0, ...t.sort.slips.map((s) => s.position?.z ?? 0))) {
        const pose = t.position(slip)
        place(slip, pose.x / t.w, pose.y / t.h)
      }
    }
    t.render()
  }
  export function handleKey(event: KeyboardEvent) {
    const t = scene
    if (!t?.sort || library || t.sort.savedAt) return false
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      stepHistory(event.shiftKey)
      return true
    }
    if (event.target !== canvas || event.metaKey || event.ctrlKey || event.altKey) return false
    if ((event.code === 'Space' || event.key === 'Enter') && t.sort.slips.length) {
      event.preventDefault()
      const i = t.sort.slips.findIndex((s) => s.id === t.selected)
      const slip = t.sort.slips[(i + 1) % t.sort.slips.length]
      t.selected = slip.id
      selectedTitle = slip.title
      t.render()
      return true
    }
    if (event.key.startsWith('Arrow') && t.sort.slips.length) {
      event.preventDefault()
      const s = t.sort.slips.find((s) => s.id === t.selected) ?? t.sort.slips[0],
        pose = t.position(s)
      const step = event.shiftKey ? 0.08 : 0.025
      place(
        s,
        pose.x / t.w + ({ ArrowLeft: -step, ArrowRight: step }[event.key] ?? 0),
        pose.y / t.h + ({ ArrowUp: -step, ArrowDown: step }[event.key] ?? 0),
      )
      t.selected = s.id
      selectedTitle = s.title
      return true
    }
    return false
  }
  function commitTitle() {
    const record = scene?.sort
    const title = titleDraft.trim()
    if (!record || record.savedAt || title === (record.title ?? '')) return
    const { title: _old, ...rest } = record
    write(title ? { ...rest, title } : rest, record)
  }
  function save() {
    commitTitle()
    if (!scene?.sort || scene.drag || scene.sort.savedAt || !scene.sort.slips.length) return
    const current = scene.sort
    write({ ...current, savedAt: new Date().toISOString(), preview: scene.capture(), strokes: [] }, current)
    before = []
    after = []
    message = 'Saved'
  }
  async function copy() {
    if (!current?.savedAt) return
    const url = navigationURL('project-sort', current.id)
    try {
      if (isTauri())
        await invoke('write_balance_clipboard', { plainText: url, structuredPayload: '' }).catch(() =>
          navigator.clipboard.writeText(url),
        )
      else await navigator.clipboard.writeText(url)
      message = 'Link copied'
    } catch {
      message = 'Couldn’t copy the link'
    }
  }
  function history() {
    if (current?.savedAt) {
      plannerStore.copySortToProjectHistory(current.id)
      message = 'Added to Project History'
    }
  }
  const date = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<canvas
  bind:this={canvas}
  class="table"
  tabindex="0"
  hidden={library}
  aria-label="Project sort tabletop"
  aria-describedby="sort-help"
  aria-busy={!scene}
></canvas>
<section
  class="sort-page"
  aria-label="Project sort"
  data-balance-link={current?.savedAt ? navigationURL('project-sort', current.id) : undefined}
>
  <header class="sort-header page-header">
    <button type="button" class="ghost back" aria-label="Back to Projects" on:click={onBack}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="m10 3-5 5 5 5"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>Back
    </button>
    <h2>Project sort</h2>
    <div class="tools">
      <ImaxButton active={maximized} onToggle={onToggleImax} />
      {#if saved.length}<button
          type="button"
          class="ghost"
          aria-expanded={library}
          on:click={() => (library = !library)}
        >
          Saved sorts
        </button>{/if}
      {#if current?.savedAt}<button class="ghost" type="button" on:click={openDraft}>
          {sorts.some((s) => !s.savedAt) ? 'Resume draft' : 'New sort'}
        </button>{/if}
    </div>
  </header>
  {#if library}
    <div class="library" aria-label="Saved sorts">
      {#each saved as record (record.id)}
        <button type="button" class="ghost" on:click={() => select(record.id)}>
          {#if record.preview}<img src={record.preview} alt="" />{/if}
          <span>{#if record.title}<strong>{record.title}</strong>{/if}{date(record.startedAt)}</span>
        </button>
      {/each}
    </div>
  {/if}
  <div class="sort-content" hidden={library}>
    <div class="caption">
      <div>
        {#if current?.savedAt}
          <h3>{current.title || 'Saved tabletop'}</h3>
        {:else}
          <input
            id="sort-title"
            class="title-input"
            aria-label="Sort title"
            placeholder="Title"
            autocomplete="off"
            bind:value={titleDraft}
            on:change={commitTitle}
            on:keydown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
        {/if}
        {#if current}<time datetime={current.savedAt ?? current.startedAt}>{date(current.savedAt ?? current.startedAt)}</time>{/if}
      </div>
      {#if current?.savedAt}
        <div class="tools">
          <button type="button" class="ghost" on:click={copy}>Copy link</button><button
            type="button"
            class="ghost"
            on:click={history}
          >
            Copy to history
          </button>
        </div>
      {:else}
        <div class="tools">
          <button type="button" class="ghost" disabled={!started} on:click={startOver}>
            Start over
          </button><button
            type="button"
            class="ghost"
            disabled={!before.length}
            on:click={() => stepHistory(false)}
          >
            Undo
          </button><button
            type="button"
            class="primary"
            disabled={!current?.slips.length}
            on:click={save}
          >
            Save
          </button>
        </div>
      {/if}
    </div>
    {#if current && !current.slips.length}<p class="empty">Add an open project to start sorting.</p>{/if}
    <p id="sort-help" class="sr-only">Drag slips to arrange them.</p>
    <span role="status">{message}</span>
    <span class="sr-only" aria-live="polite">{selectedTitle}</span>
    <ul class="sr-only" aria-label="Project slips">
      {#each current?.slips ?? [] as s (s.id)}<li>
          {s.title}
        </li>{/each}
    </ul>
  </div>
</section>

<style>
  @font-face {
    font-family: 'Sort handwriting';
    src: url('/fonts/Kalam-Light.ttf') format('truetype');
    font-weight: 400;
    font-display: swap;
  }
  .sort-page {
    width: 100%;
    max-width: 1180px;
    min-width: 0;
  }
  .sort-header,
  .caption,
  .tools {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .sort-header {
    margin-bottom: 16px;
  }
  .sort-header h2,
  .caption h3 {
    margin: 0;
  }
  .sort-header .tools,
  .caption .tools {
    margin-left: auto;
  }
  .sort-page button {
    font-size: 14px;
    padding: 6px 11px;
  }
  .back {
    display: inline-flex;
    gap: 3px;
    align-items: center;
  }
  .caption {
    margin-bottom: 10px;
  }
  .caption h3,
  .title-input {
    font-size: 17px;
    font-weight: 600;
  }
  .caption > div:first-child {
    display: grid;
    gap: 2px;
    min-width: 0;
    flex: 1 1 220px;
  }
  .title-input {
    width: 100%;
    max-width: 420px;
    margin: 0 0 0 -7px;
    padding: 3px 6px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font-family: inherit;
  }
  .title-input:hover,
  .title-input:focus {
    border-color: var(--line);
  }
  .library span {
    display: grid;
  }
  time,
  .sort-page [role='status'] {
    color: var(--muted);
    font-size: 13px;
  }
  .table {
    position: fixed;
    z-index: 4;
    display: block;
    pointer-events: none;
    touch-action: none;
    outline: none;
  }
  .table:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -3px;
  }
  :global(html.sort-slip-over),
  :global(html.sort-slip-over *) {
    cursor: grab !important;
  }
  :global(html.sort-slip-held),
  :global(html.sort-slip-held *) {
    cursor: grabbing !important;
    user-select: none;
  }
  .empty {
    color: var(--muted);
  }
  .library {
    display: grid;
    gap: 7px;
    max-width: 560px;
  }
  .library button {
    display: flex;
    text-align: left;
    gap: 12px;
    align-items: center;
  }
  .library img {
    width: 80px;
    height: 50px;
    object-fit: contain;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }
  @media (max-width: 560px) {
    .sort-page button {
      font-size: 13px;
      padding: 5px 8px;
    }
    .sort-header {
      gap: 5px;
    }
    .sort-header h2 {
      font-size: 20px;
    }
    .caption {
      align-items: end;
    }
  }
</style>
