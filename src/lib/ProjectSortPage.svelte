<script lang="ts">
  import { isDialogOpen } from './openDialogs'
  import { getProjectSortLayouts } from './legacyProjectSort'
  import { onMount, tick } from 'svelte'
  import { invoke, isTauri } from '@tauri-apps/api/core'
  import { plannerStore } from './store'
  import { createId } from './planner'
  import { navigationURL } from './navigationLinks'
  import {
    FONT,
    LABEL_LINE_HEIGHT,
    distance,
    syncSortProjects,
    type Point,
    type ProjectSort,
    type ProjectSortLabel,
    type ProjectSortSlip,
  } from './projectSort'
  import { SortScene, clamp } from './projectSortScene'
  import ImaxButton from './ImaxButton.svelte'
  import ProjectQuote from './ProjectQuote.svelte'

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
  let overTable = false
  // Text written on the table: the open text box, and a press on bare table
  // that becomes a new one if it is released without moving.
  let editing: { id: string; text: string; x: number; y: number } | null = null
  let labelField: HTMLTextAreaElement | undefined
  let tablePress: { id: number; at: Point } | null = null
  let tableLeft = 0
  let tableTop = 0
  $: editSize = editing && scene ? scene.labelSize(editing.text) : { w: 0, h: LABEL_LINE_HEIGHT }
  $: sorts = getProjectSortLayouts($plannerStore)
  $: saved = sorts.filter((s) => s.savedAt).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  $: current = sorts.find((s) => s.id === selectedId)
  $: started = !!current?.slips.some((s) => s.position) || !!current?.labels?.length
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
    tablePress = null
    swallowNextClick = false
    if (scene?.drag) {
      scene.drag = null
      scene.render()
    }
  }
  function select(id: string) {
    finishEditing()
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
  function freshTable(id: string, table: SortScene): ProjectSort {
    const seed: ProjectSort = { id, startedAt: new Date().toISOString(), slips: [], strokes: [] }
    const sorted = syncSortProjects(seed, $plannerStore.projects, table.measure)
    // Every new table deals the pile in a fresh order.
    const slips = [...sorted.slips]
    for (let i = slips.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[slips[i], slips[j]] = [slips[j], slips[i]]
    }
    return { ...sorted, slips }
  }
  function startOver() {
    const t = scene
    if (!t?.sort || t.sort.savedAt) return
    finishEditing()
    dropDrag()
    const old = t.sort
    checkpoint(old)
    write(freshTable(old.id, t), old)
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
    tableLeft = r.left + ws.clientLeft
    tableTop = top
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
      ['touchstart', holdTouch, true],
      ['touchmove', holdTouch, true],
      ['click', swallowClick, true],
      ['resize', fitTable, false],
      ['blur', dropDrag, false],
    ]
    for (const [type, fn, capture] of listeners)
      window.addEventListener(type, fn as EventListener, { capture, passive: false })
    return () => {
      disposed = true
      observer.disconnect()
      for (const [type, fn, capture] of listeners) window.removeEventListener(type, fn as EventListener, capture)
      document.documentElement.classList.remove('sort-slip-over', 'sort-slip-held', 'sort-table-over')
      scene?.destroy()
    }
  })
  $: if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('sort-slip-over', over && contact === null)
    document.documentElement.classList.toggle('sort-slip-held', contact !== null)
    document.documentElement.classList.toggle('sort-table-over', overTable && contact === null)
  }
  // Pointer events reach the slips only inside the workspace, never through
  // the sidebar, a dialog or a menu laid over it.
  function onTable(event: PointerEvent) {
    const target = event.target as Element | null
    return (
      !library &&
      !!target?.closest('.workspace') &&
      !target.closest('[role="dialog"], [role="menu"]') &&
      !isDialogOpen()
    )
  }
  // Bare table: not a control, and not the page's own header rows.
  function onBareTable(event: PointerEvent) {
    const target = event.target as Element | null
    return (
      onTable(event) &&
      !target?.closest('button, a, input, textarea, select, label, [contenteditable], .sort-header, .sort-quote, .caption')
    )
  }
  const topZ = (record: ProjectSort) =>
    Math.max(0, ...record.slips.map((s) => s.position?.z ?? 0), ...(record.labels ?? []).map((l) => l.position.z))
  async function openLabel(next: NonNullable<typeof editing>) {
    editing = next
    if (scene) {
      scene.editing = next.id
      scene.render()
    }
    await tick()
    labelField?.focus({ preventScroll: true })
    labelField?.setSelectionRange(next.text.length, next.text.length)
  }
  function finishEditing() {
    const open = editing
    if (!open) return
    editing = null
    const t = scene
    if (!t?.sort) return
    t.editing = ''
    const record = t.sort
    const text = open.text.trim() ? open.text.replace(/\s+$/u, '') : ''
    const labels = record.labels ?? []
    const old = labels.find((l) => l.id === open.id)
    let next: ProjectSortLabel[] | undefined
    if (!text) next = old ? labels.filter((l) => l !== old) : undefined
    else if (!old)
      next = [
        ...labels,
        {
          id: open.id,
          text,
          position: { x: clamp(open.x / t.w, 0, 1), y: clamp(open.y / t.h, 0, 1), z: topZ(record) + 1 },
        },
      ]
    else if (old.text !== text) next = labels.map((l) => (l === old ? { ...l, text } : l))
    if (next && !record.savedAt) {
      checkpoint(record)
      write({ ...record, labels: next }, record)
    }
    t.render()
  }
  // The canvas lets the pointer through, so its touch-action never applies:
  // a finger on a slip would scroll the page, and the browser would cancel
  // the drag. Pointer events come first, so a grabbed slip claims the touch.
  function holdTouch(event: TouchEvent) {
    if (contact !== null && event.cancelable) event.preventDefault()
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
    if (labelField && event.target === labelField) return
    // A press anywhere else closes the open text box; on bare table it
    // only does that, rather than starting another one.
    const wasEditing = !!editing
    finishEditing()
    if (!onTable(event)) return
    const p = local(event)
    const item = t.hit(p)
    if (!item) {
      if (!wasEditing && onBareTable(event)) tablePress = { id: event.pointerId, at: p }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    swallowNextClick = true
    t.keyboard = false
    // Focus that follows a text box would otherwise count as keyboard focus.
    canvas.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    contact = event.pointerId
    if (item.kind === 'label') {
      const box = t.labelBox(item.label)
      t.drag = { id: item.label.id, origin: p, cursor: p, offset: [box.x - p[0], box.y - p[1]], start: performance.now() }
      t.render()
      return
    }
    const slip = item.slip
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
      const mouse = !t.sort.savedAt && event.pointerType === 'mouse'
      const hit = mouse && onTable(event) && !!t.hit(local(event))
      over = hit
      overTable = mouse && !hit && onBareTable(event)
      return
    }
    if (contact !== event.pointerId) return
    event.preventDefault()
    t.drag.cursor = local(event)
    t.render()
  }
  function place(s: ProjectSortSlip, x: number, y: number) {
    const t = scene!
    const z = topZ(t.sort) + 1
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
  function placeLabel(label: ProjectSortLabel, x: number, y: number) {
    const t = scene!
    const z = topZ(t.sort) + 1
    checkpoint(t.sort)
    write(
      {
        ...t.sort,
        labels: (t.sort.labels ?? []).map((l) => (l.id === label.id ? { ...l, position: { x, y, z } } : l)),
      },
      t.sort,
    )
  }
  function up(event: PointerEvent) {
    const t = scene
    if (tablePress?.id === event.pointerId) {
      const at = tablePress.at
      tablePress = null
      if (t?.sort && !t.sort.savedAt && distance(at, local(event)) < 5)
        void openLabel({ id: createId('label'), text: '', x: at[0] - 2, y: at[1] - LABEL_LINE_HEIGHT / 2 })
      return
    }
    if (contact !== event.pointerId || !t?.drag) return
    t.drag.cursor = local(event)
    const label = t.sort.labels?.find((l) => l.id === t.drag!.id)
    if (label) {
      const box = t.labelBox(label)
      const moved = distance(t.drag.origin, t.drag.cursor)
      t.drag = null
      contact = null
      if (moved > 3) placeLabel(label, box.x / t.w, box.y / t.h)
      else void openLabel({ id: label.id, text: label.text, x: box.x, y: box.y })
      t.render()
      return
    }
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
    if (labelField && event.target === labelField) {
      if (event.key !== 'Escape') return false
      event.preventDefault()
      labelField.blur()
      return true
    }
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
      t.keyboard = true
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
      t.keyboard = true
      t.selected = s.id
      selectedTitle = s.title
      return true
    }
    return false
  }
  function save() {
    finishEditing()
    if (!scene?.sort || scene.drag || scene.sort.savedAt || !scene.sort.slips.length) return
    const current = scene.sort
    write({ ...current, savedAt: new Date().toISOString(), preview: scene.capture(), strokes: [] }, current)
    before = []
    after = []
    plannerStore.copySortToProjectHistory(current.id)
    message = 'Saved to history'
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
{#if editing && !library}
  <textarea
    bind:this={labelField}
    bind:value={editing.text}
    class="table-text"
    aria-label="Table text"
    rows="1"
    spellcheck="false"
    style:left="{tableLeft + editing.x}px"
    style:top="{tableTop + editing.y}px"
    style:width="{editSize.w + 2}px"
    style:height="{editSize.h}px"
    on:blur={finishEditing}
  ></textarea>
{/if}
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
  <div class="sort-quote"><ProjectQuote /></div>
  {#if library}
    <div class="library" aria-label="Saved sorts">
      {#each saved as record (record.id)}
        <button type="button" class="ghost" on:click={() => select(record.id)}>
          {#if record.preview}<img src={record.preview} alt="" />{/if}
          <span>{date(record.startedAt)}</span>
        </button>
      {/each}
    </div>
  {/if}
  <div class="sort-content" hidden={library}>
    <div class="caption">
      <div>
        <h3>{current?.savedAt ? 'Saved tabletop' : 'Arrange the slips'}</h3>
        {#if current}<time datetime={current.savedAt ?? current.startedAt}>{date(current.savedAt ?? current.startedAt)}</time>{/if}
      </div>
      {#if current?.savedAt}
        <div class="tools">
          <button type="button" class="ghost" on:click={copy}>Copy link</button>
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
            Save to history
          </button>
        </div>
      {/if}
    </div>
    {#if current && !current.slips.length}<p class="empty">Add an open project to start sorting.</p>{/if}
    <p id="sort-help" class="sr-only">Drag slips to arrange them. Click the table to write on it.</p>
    <span role="status">{message}</span>
    <span class="sr-only" aria-live="polite">{selectedTitle}</span>
    <ul class="sr-only" aria-label="Project slips">
      {#each current?.slips ?? [] as s (s.id)}<li>
          {s.title}
        </li>{/each}
    </ul>
    {#if current?.labels?.length}<ul class="sr-only" aria-label="Table text">
        {#each current.labels as l (l.id)}<li>{l.text}</li>{/each}
      </ul>{/if}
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
  .sort-quote {
    --project-quote-size: clamp(20px, 2.6vw, 28px);
    margin-bottom: 18px;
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
  .caption h3 {
    font-size: 17px;
    font-weight: 600;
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
  :global(html.sort-table-over .workspace) {
    cursor: text;
  }
  .table-text {
    position: fixed;
    z-index: 5;
    box-sizing: content-box;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 3px;
    outline: 1px dashed var(--line-strong);
    outline-offset: 4px;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: 17px;
    font-weight: 600;
    line-height: 22px;
    text-align: center;
    white-space: pre;
    overflow: hidden;
    resize: none;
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
