<script lang="ts">
  import { isDialogOpen } from './openDialogs'
  import { onDestroy, tick } from 'svelte'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import type { ExternalDrop } from './TreeItemRow.svelte'
  import IdeaReviewCadence from './IdeaReviewCadence.svelte'
  import { RowSelection } from './rowSelection'
  import WindowedItems from './WindowedItems.svelte'
  import { provideItemWindowing } from './itemWindowing'
  import VoiceRecordControls from './VoiceRecordControls.svelte'
  import VoiceClipChip from './VoiceClipChip.svelte'
  import { plannerStore } from './store'
  import { collapsedPlanItemIds, setPlanItemCollapsed } from './collapsedPlanItems'
  import { focusTaskBelow } from './taskCompletionFocus'
  import { ideaUnlockDelay, ideaGroupId, ideaGroupKindForKey, ideaGroupMeta, IDEA_GROUPS, IDEA_TRASH_RETENTION_DAYS, openIdeas, scheduledIdeaReviewDefault, type ScheduledIdeaReviewKind } from './ideas'
  import { createPlanItem, findPlanItem, isURL, itemLinkFromAnchor, linkifyItemText, renderItemDisplayHTML, textWithLineBreaks, type ItemLink, type ItemTimeWarning } from './planner'
  import { openExternalURLFromShortcut, openRenderedLinkFromShortcut } from './externalLinks'
  import { clipsByIdea } from './voiceClips'
  import { voiceRecording, voiceRecordingError } from './voiceRecorder'
  import { canTranscribe, transcribeClips, transcriptionError, transcriptionStatus } from './voiceTranscription'
  import type { Id, IdeaGroup, IdeaGroupKind, ListTemplate, Metric, Note, PlanItem, VoiceClip } from './types'

  export let groups: IdeaGroup[]
  export let voiceClips: VoiceClip[] = []
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  export let mobile = false
  export let findOpen = false
  export let activeGroup: IdeaGroupKind = 'proposition'
  export let onSelectGroup: (kind: IdeaGroupKind) => void = () => {}
  export let onOpenLink: (link: ItemLink, itemId: Id) => void = () => {}
  export let onImport: () => void
  export let onReview: () => void
  // Sorts every idea in Proposition Party or Backlog, whichever is open.
  export let onSort: () => void
  export let onOpenVoice: (ideaId: Id) => void
  export let onCopyItem: (groupId: Id, itemId: Id) => void = () => {}
  export let onCutItem: (groupId: Id, itemId: Id) => void = () => {}
  export let onPasteItem: (groupId: Id, itemId: Id) => void | Promise<void> = () => {}
  export let onCopyItems: (groupId: Id, itemIds: Id[], cut: boolean) => void = () => {}

  const noTimeWarnings: ReadonlyMap<Id, ItemTimeWarning> = new Map()

  // Rows in the showing group, nested ones included, in list order. The anchor
  // is where a range starts; the focus is the end Shift+arrows move.
  let selectedItemIds: Id[] = []
  const rowSelection = new RowSelection()
  let selectionAnchorId: Id | null = null
  let selectionFocusId: Id | null = null
  // Dragging from a row's handle, or out of its text, selects a range.
  let dragSelecting = false
  let textDragOrigin: { itemId: Id; input: HTMLElement } | null = null
  // Focus from the press that ended a drag must not drop the selection.
  let keepSelectionUntil = 0
  // Leaving Proposition Party or Backlog unlocks each destination on its own delay,
  // counted from when the latest row was added to the selection.
  let selectedAt = 0
  let unlockTimers: number[] = []
  let unlockTick = 0
  let shaking: IdeaGroupKind | null = null
  let shakeTimer: number | null = null
  // Completed ideas sit hidden below the list until shown.
  let showCompleted = false
  $: hideCompletedOn(activeGroup)
  function hideCompletedOn(_kind: IdeaGroupKind) { showCompleted = false }
  const windowing = provideItemWindowing()
  $: windowing.setRenderAll(findOpen)

  $: activeGroupRecord = groupsByKind[activeGroup]
  $: selectedIdeas = selectedItemIds.flatMap((id) => {
    const item = findPlanItem(activeGroupRecord.items, id)
    return item ? [{ group: activeGroupRecord, item }] : []
  })
  $: selected = selectedIdeas[0] ?? null
  $: selectedRootCount = new Set(selectedItemIds.map((id) =>
    activeItems.find((item) => item.id === id || findPlanItem(item.children, id))?.id)).size
  $: clipForIdea = clipsByIdea(voiceClips)
  $: untranscribed = voiceClips.filter((clip) => !clip.transcript)
  $: transcribing = $transcriptionStatus
  // Drop rows that disappear (undo, sync, purge, completing) or leave the showing group.
  $: dropMissingSelection(activeItems)
  $: rowSelection.update(selectedItemIds)
  // Missing groups render empty; the map keeps the template reactive to `groups`.
  $: groupsByKind = Object.fromEntries(IDEA_GROUPS.map((meta) => [
    meta.kind, groups.find((group) => group.kind === meta.kind) ?? { id: ideaGroupId(meta.kind), kind: meta.kind, items: [] },
  ])) as Record<IdeaGroupKind, IdeaGroup>
  $: activeMeta = ideaGroupMeta(activeGroup)
  $: activeCadence = cadenceKind(activeGroup)
  // An empty Backlog has no card unless it is open.
  $: cards = IDEA_GROUPS.filter(({ kind }) => kind !== 'backlog' || activeGroup === kind || openIdeas(groupsByKind[kind].items).length > 0)

  function cadenceKind(kind: IdeaGroupKind): ScheduledIdeaReviewKind | 'backlog' | null {
    if (kind === 'backlog') return kind
    return scheduledIdeaReviewDefault(kind) === null ? null : kind as ScheduledIdeaReviewKind
  }
  $: openItems = openIdeas(groupsByKind[activeGroup].items)
  $: completedItems = groupsByKind[activeGroup].items.filter((item) => item.done)
  // The rows showing, in order; selection and keys work through these.
  $: activeItems = showCompleted ? [...openItems, ...completedItems] : openItems

  function dropMissingSelection(current: PlanItem[]) {
    const kept = selectedItemIds.filter((id) => findPlanItem(current, id))
    if (kept.length === selectedItemIds.length) return
    selectedItemIds = kept
    if (!kept.includes(selectionAnchorId ?? '')) selectionAnchorId = kept[0] ?? null
    if (!kept.includes(selectionFocusId ?? '')) selectionFocusId = kept.at(-1) ?? null
  }

  // Rows on screen, in order: collapsed ideas hide their children.
  function visibleIds(): Id[] {
    const ids: Id[] = []
    const walk = (items: PlanItem[]) => {
      for (const item of items) {
        ids.push(item.id)
        if (!$collapsedPlanItemIds.has(item.id)) walk(item.children)
      }
    }
    walk(activeItems)
    return ids
  }

  function rootIdOf(itemId: Id): Id | null {
    const contains = (items: PlanItem[]): boolean => items.some((item) => item.id === itemId || contains(item.children))
    return activeItems.find((item) => item.id === itemId || contains(item.children))?.id ?? null
  }

  // Selected rows minus those inside another selected row, in list order.
  function topmostSelectedIds(): Id[] {
    const chosen = new Set(selectedItemIds)
    const ids: Id[] = []
    const walk = (items: PlanItem[]) => {
      for (const item of items) {
        if (chosen.has(item.id)) ids.push(item.id)
        else walk(item.children)
      }
    }
    walk(activeItems)
    return ids
  }

  // Groups hold whole ideas, so a move carries the ideas the selected rows are in.
  function selectedRootIds(): Id[] {
    return [...new Set(selectedItemIds.flatMap((id) => rootIdOf(id) ?? []))]
      .sort((a, b) => activeItems.findIndex((item) => item.id === a) - activeItems.findIndex((item) => item.id === b))
  }

  // Mounts an idea or subtask that may be scrolled out of view.
  export async function includeIdea(itemId: Id) {
    const pathTo = (items: PlanItem[]): Id[] | null => {
      for (const item of items) {
        if (item.id === itemId) return [item.id]
        const below = pathTo(item.children)
        if (below) return [item.id, ...below]
      }
      return null
    }
    const path = pathTo(activeItems)
    if (path) await windowing.include(path)
  }

  async function revealSelection(itemId: Id) {
    await includeIdea(itemId)
    document.querySelector<HTMLElement>(
      `.ideas-panel [data-plan-item-id="${CSS.escape(itemId)}"]`,
    )?.scrollIntoView({ block: 'nearest' })
  }

  function setSelection(ids: Id[], anchorId: Id | null = ids[0] ?? null, focusId: Id | null = ids.at(-1) ?? null) {
    const wanted = new Set(ids)
    const next = ids.length ? visibleIds().filter((id) => wanted.has(id)) : []
    const previous = new Set(selectedItemIds)
    const added = next.some((id) => !previous.has(id))
    selectedItemIds = next
    selectionAnchorId = next.length ? anchorId : null
    selectionFocusId = next.length ? focusId : null
    if (added) restartUnlockTimers()
    if (next.length) releaseTextFocus()
  }

  function select(itemId: Id | null) {
    setSelection(itemId ? [itemId] : [])
  }

  function clearSelection() {
    setSelection([])
    dragSelecting = false
  }

  function restartUnlockTimers() {
    selectedAt = Date.now()
    for (const timer of unlockTimers) window.clearTimeout(timer)
    unlockTimers = []
    tickWhenUnlocked()
  }

  function tickWhenUnlocked() {
    for (const target of IDEA_GROUPS) {
      const delay = ideaUnlockDelay(activeGroup, target.kind)
      if (delay > 0) unlockTimers.push(window.setTimeout(() => { unlockTick += 1 }, delay))
    }
  }

  export function releaseTextFocus() {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.closest('.ideas-panel')) return
    if (!active.closest('input, textarea, [contenteditable="true"]')) return
    document.getSelection()?.removeAllRanges()
    active.blur()
  }

  function selectRange(fromId: Id, toId: Id, additive = false) {
    const ids = visibleIds()
    const from = ids.indexOf(fromId)
    const to = ids.indexOf(toId)
    if (from === -1 || to === -1) return
    const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1)
    setSelection(additive ? [...selectedItemIds, ...range] : range, fromId, toId)
  }

  function toggleSelected(itemId: Id) {
    const next = selectedItemIds.includes(itemId)
      ? selectedItemIds.filter((id) => id !== itemId)
      : [...selectedItemIds, itemId]
    setSelection(next, next.includes(itemId) ? itemId : next[0] ?? null, next.includes(itemId) ? itemId : next.at(-1) ?? null)
  }

  function locked(kind: IdeaGroupKind, _tick: number): boolean {
    return Date.now() < selectedAt + ideaUnlockDelay(selected ? activeGroup : null, kind)
  }

  function handleSelectionPointerDown(rowId: Id, event: PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const itemId = rootIdOf(rowId) ? rowId : null
    if (!itemId) return
    if (event.shiftKey && selectionAnchorId) selectRange(selectionAnchorId, itemId, event.metaKey || event.ctrlKey)
    else if (event.metaKey || event.ctrlKey) toggleSelected(itemId)
    else if (selectedItemIds.length === 1 && selectedItemIds[0] === itemId) {
      clearSelection()
      return
    } else select(itemId)
    dragSelecting = true
  }

  function rowIdAtPoint(x: number, y: number): Id | null {
    for (const row of document.querySelectorAll<HTMLElement>('.ideas-panel .idea-group-list [data-plan-item-id]')) {
      const rect = row.getBoundingClientRect()
      if (y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right) return row.dataset.planItemId ?? null
    }
    return null
  }

  function leftElement(event: PointerEvent, element: HTMLElement) {
    const rect = element.getBoundingClientRect()
    return event.clientX < rect.left - 3 || event.clientX > rect.right + 3 ||
      event.clientY < rect.top - 3 || event.clientY > rect.bottom + 3
  }

  function handleWindowPointerDown(event: PointerEvent) {
    textDragOrigin = null
    if (mobile || event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    const input = target?.closest<HTMLElement>('.ideas-panel .idea-group-list [data-rich-text-input]')
    const rowId = input?.closest<HTMLElement>('[data-plan-item-id]')?.dataset.planItemId
    const itemId = rowId && rootIdOf(rowId) ? rowId : null
    if (!input || !itemId) return
    keepSelectionUntil = 0
    // Shift-clicking another idea while editing one selects both and those between.
    const editingId = focusedIdeaId()
    if (event.shiftKey && editingId && editingId !== itemId) {
      event.preventDefault()
      event.stopPropagation()
      selectRange(editingId, itemId)
      return
    }
    textDragOrigin = { itemId, input }
  }

  function handleWindowPointerMove(event: PointerEvent) {
    pointer = { x: event.clientX, y: event.clientY }
    if (mobile) return
    if (!dragSelecting && textDragOrigin && (event.buttons & 1) === 1 && leftElement(event, textDragOrigin.input)) {
      event.preventDefault()
      select(textDragOrigin.itemId)
      dragSelecting = true
    }
    if (!dragSelecting || !selectionAnchorId) return
    const itemId = rowIdAtPoint(event.clientX, event.clientY)
    if (itemId && itemId !== selectionFocusId) selectRange(selectionAnchorId, itemId)
  }

  function handleWindowPointerUp() {
    if (dragSelecting && selectedItemIds.length > 0) keepSelectionUntil = Date.now() + 250
    dragSelecting = false
    textDragOrigin = null
  }

  // Editing an idea's text ends the selection, as on Today.
  function handleWindowFocusIn(event: FocusEvent) {
    const target = event.target instanceof Element ? event.target : null
    if (!selectedItemIds.length || !target?.closest('.ideas-panel [contenteditable="true"], .ideas-panel input, .ideas-panel textarea')) return
    if (target.closest('input.check[type="checkbox"]')) return
    if (dragSelecting || Date.now() < keepSelectionUntil) {
      releaseTextFocus()
      return
    }
    clearSelection()
  }

  // Shift+Up/Down from an idea's text selects it and its neighbour.
  function selectWithAdjacent(itemId: Id, direction: 'up' | 'down') {
    const ids = visibleIds()
    const index = ids.indexOf(itemId)
    if (index === -1) return
    const target = ids[direction === 'up' ? Math.max(0, index - 1) : Math.min(ids.length - 1, index + 1)]!
    selectRange(itemId, target)
  }

  // Shift+Up/Down moves the selection's free end; meeting the anchor returns to editing it.
  async function extendSelection(direction: 'up' | 'down') {
    const ids = visibleIds()
    const anchorId = selectionAnchorId ?? selectedItemIds[0]
    const focusIndex = ids.indexOf(selectionFocusId ?? selectedItemIds.at(-1) ?? '')
    if (!anchorId || focusIndex === -1) return
    const target = ids[direction === 'up' ? Math.max(0, focusIndex - 1) : Math.min(ids.length - 1, focusIndex + 1)]!
    if (target === anchorId && selectedItemIds.length > 1) {
      clearSelection()
      await includeIdea(anchorId)
      await tick()
      document.querySelector<HTMLElement>(
        `.ideas-panel [data-plan-text-focus-target-id="${CSS.escape(anchorId)}"]`,
      )?.focus()
      return
    }
    selectRange(anchorId, target)
    void revealSelection(target)
  }

  function shake(kind: IdeaGroupKind) {
    shaking = kind
    if (shakeTimer !== null) window.clearTimeout(shakeTimer)
    shakeTimer = window.setTimeout(() => { shaking = null }, 420)
  }

  function attemptMove(kind: IdeaGroupKind) {
    if (!selected || selected.group.kind === kind) return
    if (locked(kind, unlockTick)) {
      shake(kind)
      return
    }
    plannerStore.moveIdeasToGroup(selectedRootIds(), kind)
    clearSelection()
  }

  // Dropping an idea on a group card moves it, with the selection it is part
  // of. The unlock delay counts from when the drag starts.
  let draggingIdea = false
  let dragStartedAt = 0

  function dragLocked(kind: IdeaGroupKind, _tick: number): boolean {
    return Date.now() < dragStartedAt + ideaUnlockDelay(activeGroup, kind)
  }

  const ideaGroupDrop: ExternalDrop = {
    selector: '.ideas-panel .idea-group-card:not(.active)',
    accepts: (itemId) => activeItems.some((item) => item.id === itemId),
    onDraggingChange: (dragging) => {
      draggingIdea = dragging
      if (!dragging) return
      dragStartedAt = Date.now()
      tickWhenUnlocked()
    },
    onDrop: (_groupId, itemId, destination) => {
      const kind = IDEA_GROUPS.find((group) => group.kind === destination.dataset.ideaGroup)?.kind
      if (!kind || kind === activeGroup) return
      if (dragLocked(kind, unlockTick)) {
        shake(kind)
        return
      }
      const carriesSelection = selectedItemIds.some((id) => rootIdOf(id) === itemId)
      plannerStore.moveIdeasToGroup(carriesSelection ? selectedRootIds() : [itemId], kind)
      if (carriesSelection) clearSelection()
    },
  }

  function moveSelection(direction: -1 | 1) {
    const ids = visibleIds()
    if (ids.length === 0) return
    const index = selectionFocusId ? ids.indexOf(selectionFocusId) : -1
    const next = index === -1 ? (direction === 1 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, index + direction))
    select(ids[next]!)
    void revealSelection(ids[next]!)
  }

  function editingText(): boolean {
    const active = document.activeElement
    return active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea, select'))
  }

  function focusedIdeaId(): Id | null {
    const active = document.activeElement
    const row = active instanceof Element ? active.closest<HTMLElement>('.ideas-panel [data-plan-item-id]') : null
    return row?.dataset.planItemId ?? null
  }

  // Where pasted rows go: at the idea being edited, else after the selection.
  // An empty idea is replaced, unless it holds a recording.
  export function pasteTarget(caretAtStartId: Id | null): { groupId: Id; itemId: Id; placement: 'before' | 'after' | 'replace' } | null {
    const groupId = activeGroupRecord.id
    const editedId = focusedIdeaId()
    const edited = editedId ? findPlanItem(activeItems, editedId) : null
    if (!edited) {
      const itemId = topmostSelectedIds().at(-1)
      return itemId ? { groupId, itemId, placement: 'after' } : null
    }
    const empty = !edited.text.trim() && !edited.html.trim() && edited.children.length === 0 && !clipForIdea.has(edited.id)
    return { groupId, itemId: edited.id, placement: empty ? 'replace' : edited.id === caretAtStartId ? 'before' : 'after' }
  }

  export function selectPasted(itemIds: Id[]) {
    setSelection(itemIds)
    if (selectedItemIds[0]) void revealSelection(selectedItemIds[0])
  }

  let pointer: { x: number; y: number } | null = null

  function caretAt(x: number, y: number): { node: Node; offset: number } | null {
    const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
    if (doc.caretPositionFromPoint) {
      const position = doc.caretPositionFromPoint(x, y)
      return position ? { node: position.offsetNode, offset: position.offset } : null
    }
    const range = document.caretRangeFromPoint?.(x, y)
    return range ? { node: range.startContainer, offset: range.startOffset } : null
  }

  // The link the caret sits in or touches at either end, so a caret just
  // before or after a link still opens it.
  function anchorAtCaret(editor: HTMLElement, node: Node, offset: number): HTMLAnchorElement | null {
    if (!editor.contains(node)) return null
    const textBefore = (target: Node, targetOffset: number) => {
      const range = document.createRange()
      range.setStart(editor, 0)
      range.setEnd(target, targetOffset)
      return range.toString().length
    }
    const caret = textBefore(node, offset)
    let touching: HTMLAnchorElement | null = null
    for (const anchor of editor.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const range = document.createRange()
      range.selectNodeContents(anchor)
      const start = textBefore(range.startContainer, range.startOffset)
      const end = start + range.toString().length
      if (start < caret && caret < end) return anchor
      if (!touching && (caret === start || caret === end)) touching = anchor
    }
    return touching
  }

  function openAnchor(anchor: HTMLAnchorElement, itemId: Id): boolean {
    const link = itemLinkFromAnchor(anchor)
    if (link) {
      onOpenLink(link, itemId)
      return true
    }
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!isURL(href)) return false
    openExternalURLFromShortcut(href)
    return true
  }

  function ideaEditorAt(node: Node | null | undefined) {
    const element = node instanceof Element ? node : node?.parentElement
    const editor = element?.closest<HTMLElement>('.ideas-panel [contenteditable="true"]')
    const itemId = editor?.closest<HTMLElement>('[data-plan-item-id]')?.dataset.planItemId
    return editor && itemId ? { editor, itemId } : null
  }

  // Option-G opens the link under the mouse or at the caret, else the first
  // link in the idea being edited or selected, as on Today.
  function openIdeaLink(): boolean {
    if (pointer) {
      const hit = document.elementFromPoint(pointer.x, pointer.y)
      const anchor = hit?.closest<HTMLAnchorElement>('.ideas-panel a[href]')
      const hovered = ideaEditorAt(anchor ?? hit)
      if (anchor && hovered && openAnchor(anchor, hovered.itemId)) return true
      const caret = hovered && caretAt(pointer.x, pointer.y)
      const near = caret && hovered && anchorAtCaret(hovered.editor, caret.node, caret.offset)
      if (near && hovered && openAnchor(near, hovered.itemId)) return true
    }
    const selection = document.getSelection()
    const focused = ideaEditorAt(selection?.focusNode)
    if (focused && selection?.focusNode) {
      const anchor = anchorAtCaret(focused.editor, selection.focusNode, selection.focusOffset)
      if (anchor && openAnchor(anchor, focused.itemId)) return true
    }
    const active = document.activeElement
    const itemId = focusedIdeaId() ??
      (active === document.body || active?.closest('.ideas-panel') ? selectionFocusId : null)
    const item = itemId ? findPlanItem(activeItems, itemId) : null
    if (!item) return false
    return openRenderedLinkFromShortcut(
      renderItemDisplayHTML(item.html, item.text, linkifyItemText(item.text, listTemplates, metrics, notes)),
      (link) => onOpenLink(link, item.id),
    )
  }

  // Cmd/Ctrl+Shift+A selects the row being edited, then every idea, like on Today.
  function selectFocusedIdea(event: KeyboardEvent) {
    const itemId = focusedIdeaId()
    if (!itemId && !selected) return
    event.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (itemId) select(itemId)
    else selectAll()
  }

  function selectAll() {
    const ids = visibleIds()
    if (ids.length) setSelection(ids)
  }

  // Cmd/Ctrl+D toggles done like on Today: completed ideas move to the hidden
  // Completed section, and completing the one being edited moves the caret below.
  function toggleDoneFromKeyboard(event: KeyboardEvent) {
    if (selected) {
      event.preventDefault()
      if (event.repeat) return
      const done = !selectedIdeas.every(({ item }) => item.done)
      plannerStore.setIdeasDone(selected.group.id, selectedIdeas.map(({ item }) => item.id), done)
      return
    }
    const target = focusedIdeaId()
    const item = target ? findPlanItem(activeItems, target) : null
    if (!item) return
    event.preventDefault()
    if (event.repeat) return
    const done = !item.done
    // A completed idea leaves the list, so the caret goes to the idea that was below it.
    const rootIndex = openItems.findIndex((idea) => idea.id === item.id)
    const below = done && rootIndex !== -1 ? openItems[rootIndex + 1]?.id : undefined
    plannerStore.patchIdeaItem(activeGroupRecord.id, item.id, { done })
    if (below) void focusIdea(below)
    else if (done && rootIndex === -1) void focusTaskBelow(activeGroupRecord.id, [item.id])
  }

  async function focusIdea(itemId: Id) {
    await tick()
    await includeIdea(itemId)
    document.querySelector<HTMLElement>(
      `.ideas-panel [data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`,
    )?.focus()
  }

  async function toggleChildrenFromKeyboard() {
    const itemId = focusedIdeaId() ?? selectionFocusId
    if (!itemId) return
    function targetIn(items: PlanItem[], parent: PlanItem | null = null): PlanItem | null {
      for (const item of items) {
        if (item.id === itemId) return item.children.length ? item : parent
        const found = targetIn(item.children, item)
        if (found) return found
      }
      return null
    }
    const target = targetIn(activeItems)
    if (!target) return
    const collapse = !$collapsedPlanItemIds.has(target.id)
    setPlanItemCollapsed(target.id, collapse)
    if (collapse && target.id !== itemId) {
      select(null)
      await tick()
      document.querySelector<HTMLElement>(
        `.ideas-panel [data-plan-text-focus-target-id="${CSS.escape(target.id)}"]`,
      )?.focus()
    }
  }

  async function focusIdeaText(itemId: Id, position: 'start' | 'end') {
    await includeIdea(itemId)
    await tick()
    const input = document.querySelector<HTMLElement>(
      `.ideas-panel [data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`,
    )
    if (!input) return
    input.focus()
    if (!input.isContentEditable) return
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(position === 'start')
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(range)
  }

  // Left/Right edits the selection's first or last row, as on Today.
  function editSelectionBoundary(position: 'start' | 'end') {
    const ordered = visibleIds().filter((id) => selectedItemIds.includes(id))
    const target = position === 'start' ? ordered[0] : ordered.at(-1)
    if (!target) return
    clearSelection()
    void focusIdeaText(target, position)
  }

  // Enter adds an idea after the selection, as on Today.
  function addIdeaAfterSelection() {
    const last = visibleIds().filter((id) => selectedItemIds.includes(id)).at(-1)
    if (!last) return
    const [itemId] = plannerStore.pasteIdeaItems(activeGroupRecord.id, [createPlanItem()], last, 'after')
    if (!itemId) return
    clearSelection()
    void focusIdeaText(itemId, 'start')
  }

  function handleKeydown(event: KeyboardEvent) {
    // A dialog over the page owns the keyboard.
    if (isDialogOpen()) return
    // Escape stops editing, as on Today.
    if (event.key === 'Escape' && !event.defaultPrevented && editingText() && focusedIdeaId()) {
      event.preventDefault()
      releaseTextFocus()
      clearSelection()
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r') {
      event.preventDefault()
      if (!event.repeat) void toggleChildrenFromKeyboard()
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd') {
      toggleDoneFromKeyboard(event)
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.shiftKey && event.key.toLowerCase() === 'a') {
      selectFocusedIdea(event)
      return
    }
    // Cmd/Ctrl+A outside text selects every idea, like on Today.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a' &&
        !event.defaultPrevented && !editingText() && !mobile && !isDialogOpen()) {
      event.preventDefault()
      selectAll()
      return
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === 'KeyG' &&
        !event.defaultPrevented && openIdeaLink()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // Shift+Up/Down, with or without Cmd, grows or shrinks the selection.
    if (selected && event.shiftKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !editingText()) {
      event.preventDefault()
      event.stopPropagation()
      void extendSelection(event.key === 'ArrowUp' ? 'up' : 'down')
      return
    }
    // X or Cmd/Ctrl+X cuts the selected ideas and Cmd/Ctrl+C copies them, as on Today.
    const key = event.key.toLowerCase()
    if (selected && !event.altKey && !event.shiftKey && !event.defaultPrevented && !editingText() &&
        ((event.metaKey || event.ctrlKey) ? key === 'x' || key === 'c' : key === 'x')) {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      onCopyItems(selected.group.id, topmostSelectedIds(), key === 'x')
      if (key === 'x') clearSelection()
      return
    }
    if (event.ctrlKey || event.altKey || event.repeat || editingText()) return
    // Tab and Shift+Tab indent or outdent the selected rows, as on Today.
    if (selected && event.key === 'Tab' && !event.metaKey) {
      event.preventDefault()
      const ids = topmostSelectedIds()
      if (event.shiftKey) plannerStore.outdentIdeaItems(activeGroupRecord.id, ids)
      else plannerStore.indentIdeaItems(activeGroupRecord.id, ids)
      return
    }
    // Backspace and Cmd+Backspace both delete selected ideas, to Trash unless already there.
    if (selected && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault()
      plannerStore.deleteIdeaItems(selected.group.id, topmostSelectedIds())
      clearSelection()
      return
    }
    if (event.metaKey) return
    if (event.key === 'Escape') {
      if (selected) {
        event.preventDefault()
        clearSelection()
      }
      return
    }
    if (!selected) return
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.shiftKey) {
      event.preventDefault()
      moveSelection(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      event.preventDefault()
      editSelectionBoundary(event.key === 'ArrowLeft' ? 'start' : 'end')
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !mobile) {
      event.preventDefault()
      addIdeaAfterSelection()
      return
    }
    const kind = ideaGroupKindForKey(event.key)
    if (!kind) return
    event.preventDefault()
    event.stopPropagation()
    attemptMove(kind)
  }

  // The phone rail scrolls sideways; keep the open card on screen.
  function revealWhenActive(node: HTMLElement, active: boolean) {
    const reveal = (isActive: boolean) => {
      if (isActive && mobile) node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    reveal(active)
    return { update: reveal }
  }

  function transcribe(clips: VoiceClip[]) {
    void transcribeClips(clips, plannerStore.applyVoiceTranscript)
  }

  async function addItem(groupId: Id) {
    const itemId = plannerStore.addRootIdeaItem(groupId)
    await tick()
    await includeIdea(itemId)
    document.querySelector<HTMLDivElement>(
      `[data-plan-item-scope="${CSS.escape(groupId)}"] [data-plan-item-id="${CSS.escape(itemId)}"] [data-plan-text-focus-target]`,
    )?.focus()
  }

  onDestroy(() => {
    windowing.destroy()
    for (const timer of unlockTimers) window.clearTimeout(timer)
    if (shakeTimer !== null) window.clearTimeout(shakeTimer)
  })
</script>

<svelte:window
  on:keydown={handleKeydown}
  on:pointerdown|capture={handleWindowPointerDown}
  on:pointermove={handleWindowPointerMove}
  on:pointerup={handleWindowPointerUp}
  on:pointercancel={handleWindowPointerUp}
  on:focusin={handleWindowFocusIn}
/>

{#snippet ideaEditor(item: PlanItem)}
  {@const clip = clipForIdea.get(item.id)}
  <PlanItemEditor
    {item}
    allItems={activeItems}
    timeWarnings={noTimeWarnings}
    planId={groupsByKind[activeGroup].id}
    patchItem={plannerStore.patchIdeaItem}
    splitItem={plannerStore.splitIdeaItem}
    backspaceItemAtStart={plannerStore.backspaceIdeaItemAtStart}
    deleteItem={plannerStore.deleteIdeaItem}
    deleteItemPreservingChildren={plannerStore.deleteIdeaItemPreservingChildren}
    moveItem={plannerStore.moveIdeaItem}
    moveItemWithinLevel={plannerStore.moveIdeaItemWithinLevel}
    externalDrop={ideaGroupDrop}
    outdentItem={plannerStore.outdentIdeaItem}
    historyRevision={$plannerStore.historyRevision}
    selectedItemIds={rowSelection}
    selectionDragging={dragSelecting}
    onSelectionPointerDown={handleSelectionPointerDown}
    onTextShiftArrow={selectWithAdjacent}
    onMobileSelectionStart={select}
    onMobileSelectionToggle={toggleSelected}
    {mobile}
    mobileSelectionMode={mobile && selectedItemIds.length > 0}
    {listTemplates}
    {metrics}
    {notes}
    {onOpenLink}
    {onCopyItem}
    {onCutItem}
    {onPasteItem}
    hideTime
    collapsible
    placeholder={clip ? 'Voice idea' : undefined}
  >
    <svelte:fragment slot="trailing">
      {#if clip}
        <VoiceClipChip {clip} onOpen={() => onOpenVoice(clip.ideaId)} />
      {/if}
    </svelte:fragment>
  </PlanItemEditor>
{/snippet}

<section class="ideas-panel">
  <header class="page-header">
    <h2>Ideas</h2>
    <div class="page-actions">
      {#if mobile && activeCadence}<IdeaReviewCadence kind={activeCadence} {groups} label={activeMeta.label} />{/if}
      {#if activeGroup === 'proposition' || activeGroup === 'backlog'}
        <button class="page-action" type="button" disabled={openItems.length === 0} on:click={onSort}>Sort</button>
      {:else if activeCadence}
        <button class="page-action" type="button" on:click={onReview}>Review</button>
      {:else if activeGroup === 'trash'}
        <span class="idea-group-note">clears after {IDEA_TRASH_RETENTION_DAYS} days</span>
      {/if}
      {#if canTranscribe && untranscribed.length > 0 && $voiceRecording.state === 'idle'}
        <button class="page-action" type="button" disabled={transcribing.state !== 'idle'} on:click={() => transcribe(untranscribed)}>
          {#if transcribing.state === 'downloading'}Downloading {Math.round(transcribing.fraction * 100)}%{:else if transcribing.state === 'transcribing'}Transcribing {transcribing.done + 1}/{transcribing.total}{:else if transcribing.state === 'preparing'}Transcribing…{:else}Transcribe {untranscribed.length}{/if}
        </button>
      {/if}
      <!-- A new recording lands in Proposition Party, so show it there. -->
      <VoiceRecordControls onStart={() => onSelectGroup('proposition')} />
      <button class="page-action" type="button" on:click={onImport}>Import</button>
    </div>
  </header>

  {#if $voiceRecordingError || $transcriptionError}
    <p class="voice-idea-error" role="alert">{$voiceRecordingError ?? $transcriptionError}</p>
  {/if}

  <div class="ideas-layout">
    <nav class="idea-group-cards" aria-label="Idea groups">
      {#each cards as meta (meta.kind)}
        {@const items = openIdeas(groupsByKind[meta.kind].items)}
        {@const previewItem = items.find((item) => item.text.trim())}
        {@const preview = previewItem && textWithLineBreaks(previewItem)}
        {@const cadence = mobile ? null : cadenceKind(meta.kind)}
        <div class="idea-group-slot">
        <button
          type="button"
          class="idea-group-card"
          class:has-cadence={cadence}
          class:active={meta.kind === activeGroup}
          class:drag-locked={draggingIdea && meta.kind !== activeGroup && dragLocked(meta.kind, unlockTick)}
          class:shaking={shaking === meta.kind}
          aria-current={meta.kind === activeGroup ? 'true' : undefined}
          data-idea-group={meta.kind}
          data-balance-link={`balance://idea-group/${meta.kind}`}
          use:revealWhenActive={meta.kind === activeGroup}
          on:click={() => onSelectGroup(meta.kind)}
        >
          <strong>{meta.label}</strong>
          <span class="idea-group-count">{items.length}</span>
          {#if preview}<small>{preview}</small>{/if}
        </button>
        <!-- A sibling, since inputs can't sit inside the card button; it
             occupies the card's reserved bottom padding. -->
        {#if cadence}
          <div class="idea-group-card-cadence"><IdeaReviewCadence kind={cadence} {groups} label={meta.label} onTap={() => onSelectGroup(meta.kind)} /></div>
        {/if}
        </div>
      {/each}
    </nav>

    <section class="idea-group-pane" data-idea-pane={activeGroup} data-balance-link={`balance://idea-group/${activeGroup}`} aria-label={activeMeta.label}>
      <div class="list-panel idea-group-list" data-plan-item-scope={groupsByKind[activeGroup].id}>
        <button class="add-row add-row-top" type="button" on:click={() => { void addItem(groupsByKind[activeGroup].id) }}>+ Add item</button>
        <div class="idea-group-scroll">
          {#key activeGroup}
            <WindowedItems items={openItems} renderItem={ideaEditor} />
          {/key}
          {#if completedItems.length > 0}
            <button class="completed-toggle" type="button" aria-expanded={showCompleted} on:click={() => { showCompleted = !showCompleted }}>
              {showCompleted ? 'Hide' : 'Show'} completed <span class="idea-group-count">{completedItems.length}</span>
            </button>
            {#if showCompleted}
              <div class="completed-ideas" aria-label="Completed">
                {#each completedItems as item (item.id)}{@render ideaEditor(item)}{/each}
              </div>
            {/if}
          {/if}
        </div>
      </div>
      <!-- Keys move selected ideas on desktop; phones have no keys, so they get buttons. -->
      {#if selected && mobile}
        <div class="idea-move-strip" role="group" aria-label={selectedRootCount > 1 ? `Move ${selectedRootCount} ideas to` : 'Move idea to'}>
          {#each IDEA_GROUPS.filter((target) => target.kind !== activeGroup) as target (target.kind)}
            <button
              type="button"
              class="idea-group-button"
              class:locked={locked(target.kind, unlockTick)}
              class:shaking={shaking === target.kind}
              aria-disabled={locked(target.kind, unlockTick) ? 'true' : undefined}
              on:click={() => attemptMove(target.kind)}
            >{target.label} <kbd aria-hidden="true">{target.key.toUpperCase()}</kbd></button>
          {/each}
        </div>
      {/if}
    </section>
  </div>
</section>

<style>
  .ideas-panel { display: grid; align-content: start; }
  .page-header h2 { margin: 0; }
  .add-row-top { margin: 0 0 12px; }
  .idea-group-list:not(:has(.idea-group-scroll :is([data-item-window-row], .completed-toggle))) > .add-row-top { margin: 0; }
  .ideas-layout {
    display: grid;
    grid-template-columns: 230px minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .idea-group-cards {
    position: sticky;
    top: calc(var(--tree-sticky-base, 0px) + 12px);
    z-index: 1;
    display: grid;
    gap: 6px;
  }
  .idea-group-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 8px;
    width: 100%;
    padding: 10px 11px;
    text-align: left;
  }
  .idea-group-slot { position: relative; }
  /* Reserves room for the cadence below the card's text, clear of its middle. */
  .idea-group-card.has-cadence { padding-bottom: 38px; }
  .idea-group-card-cadence {
    position: absolute;
    left: 11px;
    bottom: 8px;
  }
  .idea-group-card:not(.active) {
    border-color: var(--line);
    background: var(--paper);
  }
  .idea-group-card:not(.active):hover { background: var(--paper-strong); }
  /* Marked by the dragged row while it hovers this card. */
  .idea-group-card:global(.drop-external) {
    border-color: var(--accent-strong);
    background: var(--active-nav);
  }
  .idea-group-card.drag-locked { opacity: 0.45; }
  .idea-group-card.shaking { animation: idea-group-shake 420ms ease; }
  @media (prefers-reduced-motion: reduce) {
    .idea-group-card.shaking { animation: none; }
  }
  .idea-group-card strong { font-size: 14px; font-weight: 600; line-height: 1.35; }
  .idea-group-card small {
    grid-column: 1 / -1;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .idea-group-count { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .idea-group-pane { min-width: 0; }
  .completed-toggle {
    margin-top: 16px;
    border-color: transparent;
    background: none;
    color: var(--muted);
    font-size: 13px;
  }
  .completed-toggle:hover { color: var(--ink); }
  .completed-ideas { margin-top: 6px; }
  .idea-group-note { color: var(--muted); font-size: 12px; }
  .voice-idea-error { margin: 0 0 12px; color: var(--danger); font-size: 13px; }
  .idea-move-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 12px;
  }
  .idea-move-strip button { font-size: 14px; padding: 6px 10px; }
  .idea-move-strip kbd {
    margin-left: 4px;
    font-size: 11px;
    opacity: 0.7;
  }
  @media (max-width: 760px) {
    .ideas-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    /* The cards stay pinned as a sideways strip under the phone header. */
    .idea-group-cards {
      top: var(--tree-sticky-base, 0px);
      z-index: 10;
      display: flex;
      flex-wrap: nowrap;
      height: 56px;
      margin-inline: -12px;
      padding: 8px 12px;
      overflow-x: auto;
      /* Some themes use translucent paper; keep scrolled ideas from showing through. */
      background: var(--paper-strong);
      scrollbar-width: none;
    }
    .idea-group-slot { display: flex; flex: 0 0 auto; }
    .idea-group-card {
      flex: 0 0 auto;
      width: auto;
      align-items: center;
      padding-block: 0;
    }
    .idea-group-card small { display: none; }
    .idea-group-pane { --tree-sticky-base: calc(var(--mobile-header-height, 0px) + 56px); }
  }
  /* On desktop the page fits the window: the cards and the ideas below the
     add button scroll separately. */
  @media (min-width: 761px) {
    .ideas-panel { display: flex; flex-direction: column; height: 100%; }
    .ideas-layout { flex: 1 1 0; grid-template-rows: minmax(0, 1fr); align-items: stretch; min-height: 0; }
    .idea-group-cards {
      position: static;
      align-content: start;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .idea-group-pane { display: flex; flex-direction: column; min-height: 0; }
    .idea-group-list { display: flex; flex-direction: column; min-height: 0; max-height: 100%; }
    .idea-group-list > .add-row-top { flex: none; }
    .idea-group-scroll {
      --tree-sticky-base: 0px;
      flex: 0 1 auto;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
  }
</style>
