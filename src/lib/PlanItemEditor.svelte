<svelte:options immutable />

<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { ignoreOpeningPress } from './openingPressGuard'
  import AlarmClockIcon from './AlarmClockIcon.svelte'
  import OverlayModal from './OverlayModal.svelte'
  import { collapsedPlanItemIds, setPlanItemCollapsed } from './collapsedPlanItems'
  import { openExternalURL } from './externalLinks'
  import { appendGoalNameToItemText, goalFromDrag, goalLightnessShift, goalMatchesForItem, goalsMatchingItemText, hasGoalDrag } from './goals'
  import { defaultPlanItemTimeRange, formatMinutes, hasActiveTimeRange, isURL, itemLinkFromAnchor, linkifyItemText, MAX_TIMELINE_MINUTES, renderItemDisplayHTML, type ItemLink, type ItemTextSegment, type ItemTimeWarning } from './planner'
  import { revealCaret, scrollMovedItemsIntoView } from './itemScroll'
  import { focusTaskBelow } from './taskCompletionFocus'
  import RichTextEditor from './RichTextEditor.svelte'
  import TimeRange, { type TimeShiftTarget } from './TimeRange.svelte'
  import TreeItemRow from './TreeItemRow.svelte'
  import TaskCheckbox from './TaskCheckbox.svelte'
  import type { Goal, GoalCompletion, Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note, PlanItem } from './types'

  type TextChangeOptions = {
    mergeHistory?: boolean
    mergeKey?: string
    mergeWindowMs?: number
  }

  const TIME_DRAG_MERGE_WINDOW_MS = 1500

  export let item: PlanItem
  export let allItems: PlanItem[]
  export let timeWarnings: ReadonlyMap<Id, ItemTimeWarning>
  export let depth = 0
  export let planId: Id
  export let parentId: Id | null = null
  export let patchItem: (
    planId: Id,
    itemId: Id,
    patch: Partial<Omit<PlanItem, 'id' | 'children'>>,
    options?: TextChangeOptions,
  ) => void
  export let patchItemsDone: ((planId: Id, itemIds: Id[], done: boolean) => void) | null = null
  export let toggleSelectedDone: ((planId: Id) => boolean | null) | null = null
  export let splitItem: (
    planId: Id,
    itemId: Id,
    patch: Partial<Omit<PlanItem, 'id' | 'children'>>,
    after: { html: string; text: string },
    preserveChildren?: boolean,
  ) => Id
  export let backspaceItemAtStart: (
    planId: Id,
    itemId: Id,
  ) => { focusItemId: Id; focusOffset: number } | null = () => null
  export let deleteItem: (planId: Id, itemId: Id) => void
  export let deleteItemPreservingChildren: (planId: Id, itemId: Id) => void = deleteItem
  export let moveItem: (planId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) => void
  export let moveItemWithinLevel: (
    planId: Id,
    itemId: Id,
    direction: MoveDirection,
  ) => boolean | void
  export let outdentItem: (planId: Id, itemId: Id) => void
  export let historyRevision: number
  export let goals: Goal[] = []
  export let goalCompletions: GoalCompletion[] = []
  export let planDate = ''
  export let selectedItemIds: Set<Id> = new Set()
  export let selectionDragging = false
  export let mobile = false
  export let mobileIndent = false
  export let mobileSelectionMode = false
  export let onSelectionPointerDown: (itemId: Id, event: PointerEvent) => void = () => {}
  export let onSelectionPointerMove: (event: PointerEvent) => void = () => {}
  export let onSelectionPointerEnter: (itemId: Id) => void = () => {}
  export let onMobileSelectionStart: (itemId: Id) => void = () => {}
  export let onMobileSelectionToggle: (itemId: Id) => void = () => {}
  export let onCopyItem: (planId: Id, itemId: Id) => void = () => {}
  export let onPasteItem: (planId: Id, itemId: Id) => void | Promise<void> = () => {}
  export let onCutItem: (planId: Id, itemId: Id) => void = () => {}
  export let onTextShiftArrow: (itemId: Id, direction: MoveDirection) => void = () => {}
  export let onGoalBadgeClick: (goalId: Id) => void = () => {}
  // Dropping a goal near a row's top or bottom edge makes it a new task there;
  // without this, the whole row appends the goal name instead.
  export let insertGoalTask: ((planId: Id, goal: { name: string; html: string }, targetId: Id, placement: 'before' | 'after') => void) | null = null
  // Internal links: a plan/list item whose text matches a list template name or
  // contains a metric name becomes a clickable opener.
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  export let onOpenLink: (link: ItemLink, itemId: Id) => void = () => {}
  // Locked (generated) list items can't be edited, but clicking one selects it so
  // it can be marked done / navigated by keyboard from the list view.
  export let onLockedSelect: (itemId: Id) => void = () => {}
  // When set on a locked (generated) list item, an edit button is shown that
  // jumps to the matching item on the list-templates page so it can be edited.
  export let onEditTemplate: ((itemId: Id) => void) | null = null
  export let showEditShortcutHint = false
  // Generated list instances are fixed once created for a day: structure and text
  // come from the list template, so locked items expose only the done checkbox and
  // any inline links. To change a list, edit its template and regenerate.
  export let locked = false
  // Today rows with subtasks get a toggle that hides or shows them.
  export let collapsible = false
  // Idea rows have no schedule: no time pill, add-time button or time menu entries.
  export let hideTime = false
  export let placeholder = 'Plan item'
  // A project's name: one line, and it can't be moved or removed.
  export let projectName = false

  $: selected = selectedItemIds.has(item.id)
  let matchedGoals: Goal[] = []
  let matchedGoalItemId: Id | null = null
  let matchedGoalDate: string | null = null
  let matchedGoalSource: Goal[] | null = null
  let matchedCompletionSource: GoalCompletion[] | null = null
  $: if (
    item.id !== matchedGoalItemId ||
    planDate !== matchedGoalDate ||
    goals !== matchedGoalSource ||
    goalCompletions !== matchedCompletionSource
  ) {
    matchedGoalItemId = item.id
    matchedGoalDate = planDate
    matchedGoalSource = goals
    matchedCompletionSource = goalCompletions
    matchedGoals = goalMatchesForItem(goals, goalCompletions, planDate, item.id)
  }
  // Only rescan the item text when it or the available goals actually change:
  // in legacy mode the `item` and `goals` props invalidate on every
  // parent render, so a plain reactive call would rescan on each keystroke
  // anywhere in the plan.
  let matchingGoals: Goal[] = []
  let goalScanText: string | null = null
  let goalScanDate: string | null = null
  let goalScanSource: Goal[] | null = null
  $: if (item.text !== goalScanText || planDate !== goalScanDate || goals !== goalScanSource) {
    goalScanText = item.text
    goalScanDate = planDate
    goalScanSource = goals
    matchingGoals = goalsMatchingItemText(item, goals, planDate)
  }
  $: matchedGoalIds = new Set(matchedGoals.map((goal) => goal.id))
  $: previewGoals = item.done ? [] : matchingGoals.filter((goal) => !matchedGoalIds.has(goal.id))
  $: timeWarning = timeWarnings.get(item.id)

  $: hasChildren = item.children.length > 0
  $: childrenCollapsed = collapsible && hasChildren && $collapsedPlanItemIds.has(item.id)
  // A task that newly lands under a collapsed parent (indent, split, paste,
  // drop inside) must stay visible so it can take focus, so reveal them.
  let knownChildIds: Set<Id> | null = null
  $: {
    const childIds = new Set(item.children.map((child) => child.id))
    if (childrenCollapsed && knownChildIds && [...childIds].some((id) => !knownChildIds?.has(id))) {
      setPlanItemCollapsed(item.id, false)
      // The store change does not rerun the declaration above within this
      // update, so reveal the children now.
      childrenCollapsed = false
    }
    knownChildIds = childIds
  }

  function countDescendants(items: PlanItem[]): number {
    return items.reduce((total, child) => total + 1 + countDescendants(child.children), 0)
  }

  $: hiddenCount = childrenCollapsed ? countDescendants(item.children) : 0
  $: childrenToggleLabel = childrenCollapsed
    ? `Show ${hiddenCount} hidden ${hiddenCount === 1 ? 'subtask' : 'subtasks'}`
    : 'Hide subtasks'

  let mobileMenuOpen = false
  let mobileTimeEditorOpen = false
  let mobileTaskActions: HTMLDivElement | null = null
  let mobileTaskMenuButton: HTMLButtonElement | null = null
  let mobileTaskMenu: HTMLDivElement | null = null
  let mobileTaskMenuPosition: { left: number; top: number; maxHeight: number } | null = null
  let suppressCheckboxClick = false
  let mobileTaskMenuPositionFrame: number | null = null
  let suppressMobileMenuClick = false

  type MobileCheckboxDrag = {
    pointerId: number
    startX: number
    startY: number
    source: HTMLElement
    holdTimer: ReturnType<typeof setTimeout> | null
    active: boolean
    itemIds: Set<Id>
    previewRows: Map<Id, HTMLElement>
    anchorItemId: Id
  }

  const MOBILE_CHECKBOX_HOLD_MS = 400
  const MOBILE_CHECKBOX_HOLD_SLOP = 10
  let mobileCheckboxDrag: MobileCheckboxDrag | null = null

  // Recompute link segments only when the text or the available targets change,
  // so unrelated edits elsewhere in the tree don't trigger a rescan per keystroke.
  let linkSegments: ItemTextSegment[] = [{ text: item.text, link: null }]
  let linkScanText: string | null = null
  let linkTemplateSource: ListTemplate[] | null = null
  let linkMetricSource: Metric[] | null = null
  let linkNoteSource: Note[] | null = null
  $: if (
    item.text !== linkScanText ||
    listTemplates !== linkTemplateSource ||
    metrics !== linkMetricSource ||
    notes !== linkNoteSource
  ) {
    linkScanText = item.text
    linkTemplateSource = listTemplates
    linkMetricSource = metrics
    linkNoteSource = notes
    linkSegments = linkifyItemText(item.text, listTemplates, metrics, notes)
  }

  // An item whose text references a metric can only be checked off by finishing
  // that metric's survey, so row clicks / Enter open the survey instead of
  // toggling done. (Unchecking an already-done item is still allowed directly.)
  $: metricLink =
    (linkSegments.find((segment) => segment.link?.kind === 'metric')?.link as
      | Extract<ItemLink, { kind: 'metric' }>
      | undefined) ?? null

  // Locked (generated) list items render the item's saved HTML read-only, so
  // their formatting (bold/italic/underline) shows exactly as in the editor.
  // The same renderer re-inserts clickable internal-link anchors when the text
  // carries no inline formatting; handleDisplayLinkClick below delegates anchor
  // clicks back to onOpenLink.
  $: displayHTML = locked ? renderItemDisplayHTML(item.html, item.text, linkSegments) : ''

  function addTime() {
    patchItem(
      planId,
      item.id,
      { ...defaultPlanItemTimeRange(allItems, item.id, planDate), timeHidden: null },
    )
  }

  function addTimeAndOpenEditor() {
    addTime()
    mobileMenuOpen = false
    mobileTimeEditorOpen = true
  }

  async function toggleMobileMenu() {
    if (mobileMenuOpen) {
      mobileMenuOpen = false
      mobileTaskMenuPosition = null
      return
    }

    mobileMenuOpen = true
    mobileTaskMenuPosition = null
    dismissActiveTaskEditor()
    await tick()
    positionMobileTaskMenu()
  }

  function handleMobileMenuPointerDown(event: PointerEvent) {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return

    // Android can resize the visual viewport while dismissing the software
    // keyboard between pointerdown and click. That movement cancels or
    // retargets the compatibility click, so open on the stable initial press.
    // Keep suppressing that same press's click until it actually arrives: the
    // keyboard transition can delay it beyond an arbitrary timeout.
    suppressMobileMenuClick = true
    void toggleMobileMenu()
  }

  function handleMobileMenuClick(event: MouseEvent) {
    const hasPointerCoordinates = event.clientX !== 0 || event.clientY !== 0
    if (suppressMobileMenuClick && (event.detail > 0 || hasPointerCoordinates)) {
      suppressMobileMenuClick = false
      return
    }

    // Keyboard and programmatic activation have neither a physical click count
    // nor pointer coordinates, so they remain usable even if a prior touch's
    // click was canceled. Android WebView can report a real touch click with a
    // zero detail count, but it still carries the touch coordinates.
    suppressMobileMenuClick = false
    void toggleMobileMenu()
  }

  function mountMobileTaskMenu(node: HTMLDivElement) {
    mobileTaskMenu = node
    // A fixed descendant can still be positioned relative to a transformed or
    // contained task-list ancestor on mobile. Keep the popup at the document
    // root so its measured viewport coordinates remain viewport coordinates.
    document.body.appendChild(node)

    const visualViewport = window.visualViewport
    const resizeObserver = new ResizeObserver(scheduleMobileTaskMenuPosition)
    resizeObserver.observe(node)
    if (mobileTaskMenuButton) resizeObserver.observe(mobileTaskMenuButton)
    window.addEventListener('resize', scheduleMobileTaskMenuPosition)
    window.addEventListener('scroll', scheduleMobileTaskMenuPosition, true)
    visualViewport?.addEventListener('resize', scheduleMobileTaskMenuPosition)
    visualViewport?.addEventListener('scroll', scheduleMobileTaskMenuPosition)
    scheduleMobileTaskMenuPosition()

    return {
      destroy() {
        resizeObserver.disconnect()
        window.removeEventListener('resize', scheduleMobileTaskMenuPosition)
        window.removeEventListener('scroll', scheduleMobileTaskMenuPosition, true)
        visualViewport?.removeEventListener('resize', scheduleMobileTaskMenuPosition)
        visualViewport?.removeEventListener('scroll', scheduleMobileTaskMenuPosition)
        if (mobileTaskMenuPositionFrame !== null) cancelAnimationFrame(mobileTaskMenuPositionFrame)
        mobileTaskMenuPositionFrame = null
        mobileTaskMenu = null
        node.remove()
      },
    }
  }

  function scheduleMobileTaskMenuPosition() {
    if (mobileTaskMenuPositionFrame !== null) return
    mobileTaskMenuPositionFrame = requestAnimationFrame(() => {
      mobileTaskMenuPositionFrame = null
      positionMobileTaskMenu()
    })
  }

  function positionMobileTaskMenu() {
    if (!mobileMenuOpen || !mobileTaskMenuButton || !mobileTaskMenu) return

    const viewport = window.visualViewport
    const viewportLeft = viewport?.offsetLeft ?? 0
    const viewportTop = viewport?.offsetTop ?? 0
    const viewportRight = viewportLeft + (viewport?.width ?? window.innerWidth)
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight)
    const viewportInset = 8
    const maxHeight = Math.max(0, viewportBottom - viewportTop - viewportInset * 2)
    const buttonRect = mobileTaskMenuButton.getBoundingClientRect()
    const menuRect = mobileTaskMenu.getBoundingClientRect()
    const menuHeight = Math.min(menuRect.height, maxHeight)

    const belowTop = buttonRect.bottom - 2
    const aboveTop = buttonRect.top + 2 - menuHeight
    const roomBelow = viewportBottom - viewportInset - belowTop
    const roomAbove = buttonRect.top + 2 - viewportTop - viewportInset
    const preferredTop = menuHeight <= roomBelow || roomBelow >= roomAbove ? belowTop : aboveTop
    const top = Math.min(
      Math.max(preferredTop, viewportTop + viewportInset),
      viewportBottom - viewportInset - menuHeight,
    )
    const left = Math.min(
      Math.max(buttonRect.right - menuRect.width, viewportLeft + viewportInset),
      viewportRight - viewportInset - menuRect.width,
    )

    const effectiveZoom = mobileTaskMenu.currentCSSZoom || 1
    mobileTaskMenuPosition = {
      left: left / effectiveZoom,
      top: top / effectiveZoom,
      maxHeight: maxHeight / effectiveZoom,
    }
  }

  function openMobileTimeEditor() {
    mobileMenuOpen = false
    mobileTimeEditorOpen = true
  }

  function beginMobileCheckboxDrag(event: PointerEvent) {
    if (mobile && event.isPrimary && event.button === 0) dismissActiveTaskEditor()
    if (mobileSelectionMode) return

    if (
      !mobile ||
      !patchItemsDone ||
      event.pointerType !== 'touch' ||
      !event.isPrimary ||
      event.button !== 0
    ) return

    cancelMobileCheckboxDrag()
    const source = event.currentTarget as HTMLElement
    const drag: MobileCheckboxDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      source,
      holdTimer: null,
      active: false,
      itemIds: new Set(),
      previewRows: new Map(),
      anchorItemId: item.id,
    }
    mobileCheckboxDrag = drag
    drag.holdTimer = setTimeout(() => activateMobileCheckboxDrag(drag), MOBILE_CHECKBOX_HOLD_MS)
    source.setPointerCapture?.(event.pointerId)
    window.addEventListener('pointermove', moveMobileCheckboxDrag, { passive: false })
    window.addEventListener('pointerup', finishMobileCheckboxDrag)
    window.addEventListener('pointercancel', cancelMobileCheckboxDragFromEvent)
  }

  function activateMobileCheckboxDrag(drag: MobileCheckboxDrag) {
    if (mobileCheckboxDrag !== drag) return
    drag.holdTimer = null
    drag.active = true
    document.body.classList.add('mobile-checkbox-dragging')
    addMobileCheckboxDragItem(drag, item.id, drag.source.closest<HTMLElement>('[data-plan-item-id]'))
    navigator.vibrate?.(20)
  }

  function moveMobileCheckboxDrag(event: PointerEvent) {
    const drag = mobileCheckboxDrag
    if (!drag || event.pointerId !== drag.pointerId) return

    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > MOBILE_CHECKBOX_HOLD_SLOP) {
        cancelMobileCheckboxDrag()
      }
      return
    }

    event.preventDefault()
    const hovered = document.elementFromPoint(event.clientX, event.clientY)
    const row = hovered?.closest<HTMLElement>('[data-plan-item-id]') ?? null
    if (!row || row.dataset.itemContainerId !== planId) return
    const hoveredItemId = row.dataset.planItemId
    if (hoveredItemId) updateMobileCheckboxDragRange(drag, hoveredItemId, row)
  }

  // Touchmove events can be sparse during a quick swipe. Fill the visible tree
  // range from the starting checkbox to the current row. Rebuilding that range
  // also removes rows as the finger retraces its path.
  function updateMobileCheckboxDragRange(drag: MobileCheckboxDrag, nextItemId: Id, nextRow: HTMLElement) {
    const itemIds = flattenPlanItemIds(allItems)
    const fromIndex = itemIds.indexOf(drag.anchorItemId)
    const toIndex = itemIds.indexOf(nextItemId)
    if (fromIndex === -1 || toIndex === -1) {
      addMobileCheckboxDragItem(drag, nextItemId, nextRow)
      return
    }

    const [start, end] = fromIndex < toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex]
    const nextItemIds = new Set(itemIds.slice(start, end + 1))
    for (const itemId of drag.itemIds) {
      if (!nextItemIds.has(itemId)) removeMobileCheckboxDragItem(drag, itemId)
    }

    const rowsById = new Map(
      Array.from(document.querySelectorAll<HTMLElement>('[data-plan-item-id]'))
        .filter((candidate) => candidate.dataset.itemContainerId === planId)
        .map((candidate) => [candidate.dataset.planItemId, candidate]),
    )
    for (const itemId of nextItemIds) {
      addMobileCheckboxDragItem(drag, itemId, itemId === nextItemId ? nextRow : rowsById.get(itemId) ?? null)
    }
  }

  function flattenPlanItemIds(items: PlanItem[]): Id[] {
    return items.flatMap((candidate) => [candidate.id, ...flattenPlanItemIds(candidate.children)])
  }

  function addMobileCheckboxDragItem(drag: MobileCheckboxDrag, itemId: Id, row: HTMLElement | null) {
    if (!row || drag.itemIds.has(itemId)) return
    drag.itemIds.add(itemId)
    drag.previewRows.set(itemId, row)
    row.classList.add('mobile-checkbox-drag-preview')
  }

  function removeMobileCheckboxDragItem(drag: MobileCheckboxDrag, itemId: Id) {
    drag.itemIds.delete(itemId)
    drag.previewRows.get(itemId)?.classList.remove('mobile-checkbox-drag-preview')
    drag.previewRows.delete(itemId)
  }

  function finishMobileCheckboxDrag(event: PointerEvent) {
    const drag = mobileCheckboxDrag
    if (!drag || event.pointerId !== drag.pointerId) return

    const commit = drag.active && drag.itemIds.size > 0 ? patchItemsDone : null
    const itemIds = [...drag.itemIds]
    if (drag.active) {
      event.preventDefault()
      suppressCheckboxClick = true
      setTimeout(() => (suppressCheckboxClick = false), 0)
    }
    clearMobileCheckboxDrag(drag)
    commit?.(planId, itemIds, true)
    if (commit) focusBelowAfterCheckboxCompletion(itemIds)
  }

  function cancelMobileCheckboxDragFromEvent(event: PointerEvent) {
    if (mobileCheckboxDrag?.pointerId === event.pointerId) cancelMobileCheckboxDrag()
  }

  function cancelMobileCheckboxDrag() {
    if (mobileCheckboxDrag) clearMobileCheckboxDrag(mobileCheckboxDrag)
  }

  function clearMobileCheckboxDrag(drag: MobileCheckboxDrag) {
    if (drag.holdTimer !== null) clearTimeout(drag.holdTimer)
    for (const row of drag.previewRows.values()) row.classList.remove('mobile-checkbox-drag-preview')
    if (drag.source.hasPointerCapture?.(drag.pointerId)) drag.source.releasePointerCapture(drag.pointerId)
    document.body.classList.remove('mobile-checkbox-dragging')
    window.removeEventListener('pointermove', moveMobileCheckboxDrag)
    window.removeEventListener('pointerup', finishMobileCheckboxDrag)
    window.removeEventListener('pointercancel', cancelMobileCheckboxDragFromEvent)
    if (mobileCheckboxDrag === drag) mobileCheckboxDrag = null
  }

  function handleCheckboxClick(event: MouseEvent) {
    if (!suppressCheckboxClick) return
    event.preventDefault()
    event.stopPropagation()
  }

  function handleCheckboxChange(event: Event & { currentTarget: HTMLInputElement }) {
    if (suppressCheckboxClick) return
    if (selected && toggleSelectedDone) {
      const done = toggleSelectedDone(planId)
      if (done !== null) {
        // A mixed selection is completed even when its checked box was clicked.
        event.currentTarget.checked = done
        return
      }
    }
    const done = event.currentTarget.checked
    patchItem(planId, item.id, { done })
    if (done) focusBelowAfterCheckboxCompletion([item.id])
  }

  function dismissActiveTaskEditor() {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-focus-target]')) return
    document.getSelection()?.removeAllRanges()
    active.blur()
  }

  function focusBelowAfterCheckboxCompletion(itemIds: Id[]) {
    // Checkbox taps are a complete mobile interaction: never move the editor or
    // reopen the software keyboard just because the checked row had the caret.
    if (!mobile) void focusTaskBelow(planId, itemIds)
  }

  onDestroy(cancelMobileCheckboxDrag)

  function removeTime() {
    mobileMenuOpen = false
    patchItem(planId, item.id, { startMinutes: null, endMinutes: null, timeHidden: null })
  }

  function startMobileSelection() {
    mobileMenuOpen = false
    onMobileSelectionStart(item.id)
  }

  function copyTask() {
    mobileMenuOpen = false
    onCopyItem(planId, item.id)
  }

  function pasteTask() {
    mobileMenuOpen = false
    void onPasteItem(planId, item.id)
  }

  function cutTask() {
    mobileMenuOpen = false
    onCutItem(planId, item.id)
  }

  function removeTask() {
    mobileMenuOpen = false
    deleteItem(planId, item.id)
  }

  function handleWindowPointerDown(event: PointerEvent) {
    if (
      !mobileMenuOpen ||
      mobileTaskActions?.contains(event.target as Node) ||
      mobileTaskMenu?.contains(event.target as Node)
    ) return
    mobileMenuOpen = false
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    if (mobileTimeEditorOpen) {
      mobileTimeEditorOpen = false
      return
    }
    mobileMenuOpen = false
  }

  function patchTimeRange(startMinutes: number, endMinutes: number) {
    patchItem(
      planId,
      item.id,
      { startMinutes, endMinutes },
      { mergeKey: `plan-item-time:${planId}:${item.id}`, mergeWindowMs: TIME_DRAG_MERGE_WINDOW_MS },
    )
  }

  function selectedTimeShiftTargets(): TimeShiftTarget[] | null {
    if (!selected || selectedItemIds.size < 2) return null

    const targets = collectSelectedTimedItems(allItems, selectedItemIds)
    return targets.some((target) => target.itemId === item.id) ? targets : null
  }

  function collectSelectedTimedItems(items: PlanItem[], selectedIds: Set<Id>): TimeShiftTarget[] {
    const targets: TimeShiftTarget[] = []

    for (const planItem of items) {
      if (selectedIds.has(planItem.id) && hasActiveTimeRange(planItem)) {
        targets.push({
          itemId: planItem.id,
          startMinutes: planItem.startMinutes,
          endMinutes: planItem.endMinutes,
        })
      }

      targets.push(...collectSelectedTimedItems(planItem.children, selectedIds))
    }

    return targets
  }

  function shiftSelectedTimeRanges(targets: TimeShiftTarget[], delta: number) {
    const clampedDelta = clampTimeShiftDelta(targets, delta)

    for (const target of targets) {
      patchItem(planId, target.itemId, {
        startMinutes: target.startMinutes + clampedDelta,
        endMinutes: target.endMinutes + clampedDelta,
      })
    }
  }

  function clampTimeShiftDelta(targets: TimeShiftTarget[], delta: number) {
    const earliestStart = Math.min(...targets.map((target) => target.startMinutes))
    const latestEnd = Math.max(...targets.map((target) => target.endMinutes))

    return Math.max(-earliestStart, Math.min(delta, MAX_TIMELINE_MINUTES - latestEnd))
  }

  async function handleTextArrowKey(direction: MoveDirection, current: HTMLDivElement, event: KeyboardEvent) {
    if (event.altKey) {
      const moved = moveItemWithinLevel(planId, item.id, direction)
      if (moved === false) return
      await tick()
      // Keyed reordering often moves the neighbouring row, leaving this editor
      // focused. Re-focusing and replacing its selection forces another style/
      // layout pass; use the existing node and only restore focus when lost.
      if (document.activeElement !== current) focusTextTarget(current)
      scrollMovedItemsIntoView('plan', [item.id], direction, planScopeFor(current))
      return
    }

    if (event.shiftKey) {
      onTextShiftArrow(item.id, direction)
      return
    }

    focusAdjacentTextInput(current, direction)
  }

  async function handleTextSplit(before: { html: string; text: string }, after: { html: string; text: string }) {
    const newItemId = splitItem(planId, item.id, before, after, childrenCollapsed && after.text.length === 0)
    await tick()
    focusItemTextInput(newItemId, 'start')
  }

  async function handleBackspaceEmpty(current: HTMLDivElement) {
    const scope = planScopeFor(current)
    const targets = Array.from(scope.querySelectorAll<HTMLDivElement>('[data-plan-text-focus-target]'))
    const index = targets.indexOf(current)

    deleteItem(planId, item.id)
    await tick()

    const nextTargets = Array.from(scope.querySelectorAll<HTMLDivElement>('[data-plan-text-focus-target]'))
    const target = nextTargets[Math.max(0, index - 1)] ?? nextTargets[0]
    if (target) focusTextTarget(target)
  }

  async function handleBackspaceStart(current: HTMLDivElement) {
    const result = backspaceItemAtStart(planId, item.id)

    if (!result) {
      if (item.text.trim() === '' && !item.html.includes('data-balance-image=')) await handleBackspaceEmpty(current)
      return
    }

    await tick()
    focusItemTextInputAtOffset(result.focusItemId, result.focusOffset)
  }

  async function handleMetaBackspaceEnd(current: HTMLDivElement) {
    const scope = planScopeFor(current)
    const targets = Array.from(scope.querySelectorAll<HTMLDivElement>('[data-plan-text-focus-target]'))
    const index = targets.indexOf(current)

    deleteItemPreservingChildren(planId, item.id)
    await tick()

    const nextTargets = Array.from(scope.querySelectorAll<HTMLDivElement>('[data-plan-text-focus-target]'))
    const target = nextTargets[Math.max(0, index - 1)] ?? nextTargets[0]
    if (target) focusTextTarget(target)
  }

  function handleHorizontalBoundaryKey(direction: 'left' | 'right', current: HTMLDivElement) {
    focusAdjacentTextInput(current, direction === 'left' ? 'up' : 'down', direction === 'left' ? 'end' : 'start')
  }

  function planScopeFor(element: HTMLElement): ParentNode {
    return element.closest<HTMLElement>('[data-plan-item-scope]') ?? document
  }

  function handleEmptyIndent(direction: 'in' | 'out', current: HTMLDivElement) {
    if (direction === 'out' && !parentId) return false
    void handleTextTab(direction, current)
    return true
  }

  async function handleTextTab(direction: 'in' | 'out', current: HTMLDivElement) {
    const caretOffset = textOffsetForCaret(current)

    if (direction === 'in') {
      const rows = Array.from(planScopeFor(current).querySelectorAll<HTMLElement>('[data-plan-item-id]'))
      const currentRow = current.closest<HTMLElement>('[data-plan-item-id]')
      const index = currentRow ? rows.indexOf(currentRow) : -1
      const targetId = findPreviousSameDepthPlanItemId(rows, index)

      if (targetId) {
        moveItem(planId, item.id, targetId, 'inside')
        await tick()
        focusItemTextInputAtOffset(item.id, caretOffset)
      }
      return
    }

    if (parentId) {
      outdentItem(planId, item.id)
      await tick()
      focusItemTextInputAtOffset(item.id, caretOffset)
    }
  }

  function textOffsetForCaret(input: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return input.textContent?.length ?? 0

    const range = selection.getRangeAt(0)
    if (!input.contains(range.startContainer)) return input.textContent?.length ?? 0

    const beforeCaret = document.createRange()
    beforeCaret.selectNodeContents(input)
    beforeCaret.setEnd(range.startContainer, range.startOffset)
    return beforeCaret.toString().length
  }

  function findPreviousSameDepthPlanItemId(rows: HTMLElement[], currentIndex: number): Id | null {
    for (let index = currentIndex - 1; index >= 0; index -= 1) {
      const rowDepth = Number(rows[index].dataset.planItemDepth ?? 0)

      if (rowDepth === depth) return rows[index].dataset.planItemId ?? null
      if (rowDepth < depth) return null
    }

    return null
  }

  function focusAdjacentTextInput(current: HTMLDivElement, direction: MoveDirection, position: 'start' | 'end' = 'end') {
    const targets = planTextFocusTargets(current)
    const index = targets.indexOf(current)
    const target = targets[direction === 'up' ? index - 1 : index + 1]

    if (target) focusTextTarget(target, position)
  }

  function focusItemTextInput(itemId: Id, position: 'start' | 'end' = 'end') {
    const input = planTextFocusTargets().find(
      (candidate) => candidate.dataset.planTextFocusTargetId === itemId,
    )

    if (input) focusTextTarget(input, position)
  }

  function focusItemTextInputAtOffset(itemId: Id, offset: number) {
    const input = Array.from(document.querySelectorAll<HTMLDivElement>('[data-plan-text-input]')).find(
      (candidate) => candidate.dataset.planTextInputId === itemId && !candidate.closest('[hidden], [inert]'),
    )

    if (input) focusTextInputAtOffset(input, offset)
  }

  function planTextFocusTargets(scopeFrom?: HTMLElement) {
    const root = scopeFrom ? planScopeFor(scopeFrom) : document
    return Array.from(root.querySelectorAll<HTMLDivElement>('[data-plan-text-focus-target]'))
      .filter((target) => !target.closest('[hidden], [inert]'))
  }

  function focusTextTarget(target: HTMLDivElement, position: 'start' | 'end' = 'end') {
    if (target.matches('[contenteditable="true"]')) {
      // Setting the caret also focuses editable hosts in Chromium and WebKit.
      // Do it once, before the fallback focus, rather than styling the old
      // selection on focus and then an intermediate empty selection.
      document.getSelection()?.collapse(target, position === 'start' ? 0 : target.childNodes.length)
    }
    if (document.activeElement === target) {
      // Programmatic carets don't scroll, so reveal one that landed off screen.
      revealCaret(target)
      return
    }
    target.focus()
  }

  function handleDisplayKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onLockedSelect(item.id)
      if (metricLink && !item.done) {
        onOpenLink(metricLink, item.id)
        return
      }
      const done = !item.done
      patchItem(planId, item.id, { done })
      if (done) void focusTaskBelow(planId, [item.id])
    }
  }

  // The locked display renders via {@html}, so its anchors have no Svelte
  // handlers. Route both internal and external links explicitly instead of
  // letting the embedded webview try to navigate to them.
  async function handleDisplayLinkClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null
    const anchor = target?.closest<HTMLAnchorElement>('a[href]')
    if (!anchor) return

    const link = itemLinkFromAnchor(anchor)
    if (link) {
      event.preventDefault()
      event.stopPropagation()
      onOpenLink(link, item.id)
      return
    }

    const href = anchor.href
    if (!isURL(href)) return

    event.preventDefault()
    event.stopPropagation()
    await openExternalURL(href)
  }

  function handleLockedRowClick(event: MouseEvent) {
    if (!locked) return

    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('a, button, input, textarea, select, [contenteditable="true"], .time-range, .check-target')) return

    onLockedSelect(item.id)
  }

  // Counts nested dragenter/dragleave pairs so moving across the row's
  // children does not flicker its drop highlight.
  let goalDragDepth = 0
  let goalDropPlacement: MovePlacement = 'inside'

  // Same edge bands as dragging a task, so the line lands where it would for
  // a moved task; the middle still appends to this task's text.
  function goalPlacementForEvent(event: DragEvent): MovePlacement {
    if (!insertGoalTask) return 'inside'
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const y = event.clientY - rect.top
    if (y < rect.height * 0.28) return 'before'
    if (y > rect.height * 0.72) return 'after'
    return 'inside'
  }

  function handleGoalDragEnter(event: DragEvent) {
    if (locked || !hasGoalDrag(event)) return
    event.preventDefault()
    goalDragDepth += 1
  }

  function handleGoalDragOver(event: DragEvent) {
    if (locked || !hasGoalDrag(event)) return
    event.preventDefault()
    event.dataTransfer!.dropEffect = 'copy'
    goalDropPlacement = goalPlacementForEvent(event)
  }

  function handleGoalDragLeave(event: DragEvent) {
    if (goalDragDepth > 0 && hasGoalDrag(event)) goalDragDepth -= 1
  }

  function handleGoalDrop(event: DragEvent) {
    if (!hasGoalDrag(event)) return
    goalDragDepth = 0
    event.preventDefault()
    if (locked) return
    const goal = goalFromDrag(event.dataTransfer!)
    if (!goal) return
    const placement = goalPlacementForEvent(event)
    if (placement !== 'inside' && insertGoalTask) {
      insertGoalTask(planId, goal, item.id, placement)
      return
    }
    // A focused editor keeps its live DOM over incoming props, so let it
    // persist and release focus before the appended text arrives.
    const row = event.currentTarget as HTMLElement
    if (document.activeElement instanceof HTMLElement && row.contains(document.activeElement)) document.activeElement.blur()
    patchItem(planId, item.id, appendGoalNameToItemText(item.html, item.text, goal))
  }

  function focusTextInputAtOffset(input: HTMLDivElement, offset: number) {
    input.focus()

    const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT)
    let remaining = offset
    let targetNode: Node = input
    let nodeOffset = 0
    let node = walker.nextNode()

    while (node) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) {
        targetNode = node
        nodeOffset = remaining
        break
      }

      remaining -= length
      node = walker.nextNode()
    }

    if (!node) {
      targetNode = input
      nodeOffset = input.childNodes.length
    }

    const range = document.createRange()
    range.setStart(targetNode, nodeOffset)
    range.collapse(true)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
</script>

<svelte:window on:pointerdown={handleWindowPointerDown} on:keydown={handleWindowKeydown} />

<TreeItemRow
  kind="plan"
  itemId={item.id}
  containerId={planId}
  {depth}
  stickyParent={hasChildren && !childrenCollapsed}
  ariaLabel={`Plan item: ${item.text || 'Untitled'}`}
  {selected}
  done={item.done}
  {selectionDragging}
  wholeRowSelection={mobileSelectionMode}
  interactive={!locked}
  showSelectionHandle={!mobile}
  movable={!projectName}
  {moveItem}
  {onSelectionPointerDown}
  {onSelectionPointerMove}
  {onSelectionPointerEnter}
  onWholeRowSelectionToggle={onMobileSelectionToggle}
  onRowClick={handleLockedRowClick}
  onRowDragEnter={handleGoalDragEnter}
  onRowDragOver={handleGoalDragOver}
  onRowDragLeave={handleGoalDragLeave}
  onRowDrop={handleGoalDrop}
  dropPlacement={goalDragDepth > 0 ? goalDropPlacement : null}
>
  <TaskCheckbox
    checked={item.done}
    mobileCheckboxDragEnabled={mobile && Boolean(patchItemsDone)}
    onPointerDown={beginMobileCheckboxDrag}
    onContextMenu={(event) => {
      if (mobileCheckboxDrag?.active) event.preventDefault()
    }}
    onClick={handleCheckboxClick}
    onChange={handleCheckboxChange}
  />

  <div class="plan-item-main" class:timed={hasActiveTimeRange(item)}>
    {#if hasActiveTimeRange(item) && !hideTime}
      {#if mobile}
        <button
          class="mobile-time-summary"
          class:warning-start={Boolean(timeWarning?.overlapsPrevious || timeWarning?.precedesAncestor)}
          class:warning-end={Boolean(timeWarning?.overlapsNext || timeWarning?.exceedsAncestor)}
          type="button"
          aria-label={`Edit time ${formatMinutes(item.startMinutes)} to ${formatMinutes(item.endMinutes)}`}
          on:click|stopPropagation={openMobileTimeEditor}
        >
          <span class="mobile-time-side mobile-time-start-side">{formatMinutes(item.startMinutes)}</span>
          <span class="mobile-time-dash">–</span>
          <span class="mobile-time-side mobile-time-end-side">{formatMinutes(item.endMinutes)}</span>
        </button>
      {:else}
        <TimeRange
          startMinutes={item.startMinutes}
          endMinutes={item.endMinutes}
          overlapsPrevious={timeWarning?.overlapsPrevious}
          overlapsNext={timeWarning?.overlapsNext}
          precedesAncestor={timeWarning?.precedesAncestor}
          exceedsAncestor={timeWarning?.exceedsAncestor}
          onChange={patchTimeRange}
          getShiftTargets={selectedTimeShiftTargets}
          onShift={shiftSelectedTimeRanges}
          onRemove={() => patchItem(planId, item.id, { startMinutes: null, endMinutes: null, timeHidden: null })}
        />
      {/if}
    {:else if !locked && !mobile && !hideTime}
        <button
          class="icon-button quiet add-time"
          type="button"
          title="Add time range"
          aria-label="Add time range"
          on:click={addTime}
        >
          <AlarmClockIcon />
        </button>
    {/if}

    {#if collapsible && hasChildren}
      <button
        class="icon-button quiet children-toggle"
        class:collapsed={childrenCollapsed}
        type="button"
        title={childrenToggleLabel}
        aria-label={childrenToggleLabel}
        aria-expanded={!childrenCollapsed}
        on:click|stopPropagation={() => setPlanItemCollapsed(item.id, !childrenCollapsed)}
      >
        <svg class="children-toggle-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="m4 7 4 4 4-4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" />
        </svg>
      </button>
    {/if}

    {#if locked}
      <!-- Generated list items are fixed: text is static, but inline links stay
           clickable and row clicks toggle completion. -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class="item-text item-text-display"
        class:done={item.done}
        role="button"
        tabindex="0"
        aria-label="Toggle item"
        on:keydown={handleDisplayKeydown}
        on:click={handleDisplayLinkClick}
      >{@html displayHTML}</div>
      {:else}
      <RichTextEditor
        className="item-text"
        kind="plan"
        inputId={item.id}
        html={item.html}
        text={item.text}
        done={item.done}
        {placeholder}
        ariaLabel={projectName ? 'Project name' : 'Plan item'}
        singleLine={projectName}
        revision={historyRevision}
        onChange={(html, text, options) => patchItem(planId, item.id, { html, text }, options)}
        onArrowKey={handleTextArrowKey}
        interceptShiftArrowAtBoundary
        onSplit={handleTextSplit}
        enterInsertsLineBreak={mobile && !projectName}
        onBackspaceEmpty={handleBackspaceEmpty}
        onBackspaceStart={handleBackspaceStart}
        onMetaBackspaceEnd={handleMetaBackspaceEnd}
        onHorizontalBoundaryKey={handleHorizontalBoundaryKey}
        onTabKey={handleTextTab}
        onEmptyIndent={mobileIndent ? handleEmptyIndent : null}
        internalLinkSegments={linkSegments}
        onInternalLinkClick={(link) => onOpenLink(link, item.id)}
      />
    {/if}
  </div>

  {#if matchedGoals.length > 0 || previewGoals.length > 0}
      <div class="plan-goal-badges" aria-label="Goals matched by this item">
        {#each previewGoals as goal (goal.id)}
          <button
            type="button"
            class="plan-goal-badge"
            style={`--goal-hue: ${goal.hue}; --goal-lightness-shift: ${goalLightnessShift(goal.lightness)}%`}
            title={`Will complete goal: ${goal.name} — show in goal rhythm`}
            aria-label={`${goal.name} — show in goal rhythm`}
            on:click|stopPropagation={() => onGoalBadgeClick(goal.id)}
          >{goal.name}</button>
        {/each}
        {#each matchedGoals as goal (goal.id)}
          <button
            type="button"
            class="plan-goal-badge"
            style={`--goal-hue: ${goal.hue}; --goal-lightness-shift: ${goalLightnessShift(goal.lightness)}%`}
            title={`Completes goal: ${goal.name} — show in goal rhythm`}
            on:click|stopPropagation={() => onGoalBadgeClick(goal.id)}
          >
            <span aria-hidden="true">✓</span>{goal.name}
          </button>
        {/each}
      </div>
  {/if}

  <slot name="trailing" />

  {#if mobile && !locked}
    <div class="mobile-task-actions" bind:this={mobileTaskActions}>
      {#if mobileSelectionMode}
        <button
          class="mobile-selection-toggle"
          class:selected
          type="button"
          aria-label={selected ? `Deselect ${item.text || 'task'}` : `Select ${item.text || 'task'}`}
          aria-pressed={selected}
          on:click|stopPropagation={() => onMobileSelectionToggle(item.id)}
        >{selected ? '✓' : ''}</button>
      {:else}
        <button
          class="mobile-task-menu-button"
          bind:this={mobileTaskMenuButton}
          type="button"
          title="Task options"
          aria-label={`Task options for ${item.text || 'untitled task'}`}
          aria-haspopup="menu"
          aria-expanded={mobileMenuOpen}
          on:pointerdown|stopPropagation={handleMobileMenuPointerDown}
          on:click|stopPropagation={handleMobileMenuClick}
        >⋮</button>
        {#if mobileMenuOpen}
          <div
            class="mobile-task-menu"
            class:positioned={mobileTaskMenuPosition !== null}
            use:mountMobileTaskMenu
            use:ignoreOpeningPress
            style:left={mobileTaskMenuPosition ? `${mobileTaskMenuPosition.left}px` : null}
            style:top={mobileTaskMenuPosition ? `${mobileTaskMenuPosition.top}px` : null}
            style:max-height={mobileTaskMenuPosition ? `${mobileTaskMenuPosition.maxHeight}px` : null}
            role="menu"
            aria-label={`Options for ${item.text || 'untitled task'}`}
          >
            {#if hideTime}
              <!-- Ideas carry no schedule. -->
            {:else if hasActiveTimeRange(item)}
              <button type="button" role="menuitem" on:click|stopPropagation={openMobileTimeEditor}>Edit time</button>
              <button type="button" role="menuitem" on:click|stopPropagation={removeTime}>Remove time</button>
            {:else}
              <button type="button" role="menuitem" on:click|stopPropagation={addTimeAndOpenEditor}>Add time</button>
            {/if}
            <button type="button" role="menuitem" on:click|stopPropagation={() => {
              mobileMenuOpen = false
              window.dispatchEvent(new CustomEvent('balance-copy-link', { detail: projectName ? `balance://projects/${item.id}` : `balance://task/${item.id}` }))
            }}>Copy link</button>
            <button type="button" role="menuitem" on:click|stopPropagation={copyTask}>Copy</button>
            <button type="button" role="menuitem" on:click|stopPropagation={pasteTask}>Paste</button>
            {#if !projectName}
              <button type="button" role="menuitem" on:click|stopPropagation={cutTask}>Cut</button>
              <button type="button" role="menuitem" on:click|stopPropagation={removeTask}>Remove</button>
            {/if}
            <button type="button" role="menuitem" on:click|stopPropagation={startMobileSelection}>Select tasks</button>
          </div>
        {/if}
      {/if}
    </div>
  {/if}

  <!-- Editable rows carry no per-row buttons: add-child is Tab and delete is
       Backspace / Del on a selection, and the width they cost is what makes
       deeply indented text unreadable. -->
  {#if locked && onEditTemplate}
      {@const edit = onEditTemplate}
      <div class="row-actions" class:edit-shortcut-action={showEditShortcutHint}>
        <button
          class="icon-button"
          type="button"
          title="Edit this item in Lists"
          aria-label="Edit this item in Lists"
          aria-keyshortcuts={showEditShortcutHint ? 'E' : undefined}
          on:click|stopPropagation={() => edit(item.id)}
        >✎</button>
        {#if showEditShortcutHint}
          <kbd class="edit-shortcut-hint" aria-hidden="true">E</kbd>
        {/if}
      </div>
  {/if}

  <svelte:fragment slot="children">
    {#if hasChildren && !childrenCollapsed}
      <div class="children">
        {#each item.children as child (child.id)}
          <svelte:self
            item={child}
            {allItems}
            {timeWarnings}
            depth={depth + 1}
            {planId}
            parentId={item.id}
            {patchItem}
            {patchItemsDone}
            {toggleSelectedDone}
            {splitItem}
            {backspaceItemAtStart}
            {deleteItem}
            {deleteItemPreservingChildren}
            {moveItem}
            {moveItemWithinLevel}
            {outdentItem}
            {historyRevision}
            {goals}
            {goalCompletions}
            {planDate}
            {selectedItemIds}
            {selectionDragging}
            {mobile}
            {mobileIndent}
            {mobileSelectionMode}
            {onSelectionPointerDown}
            {onSelectionPointerMove}
            {onSelectionPointerEnter}
            {onMobileSelectionStart}
            {onMobileSelectionToggle}
            {onCopyItem}
            {onPasteItem}
            {onCutItem}
            {onTextShiftArrow}
            {onGoalBadgeClick}
            {insertGoalTask}
            {listTemplates}
            {metrics}
            {notes}
            {onOpenLink}
            {onLockedSelect}
            {onEditTemplate}
            {showEditShortcutHint}
            {locked}
            {collapsible}
          />
        {/each}
      </div>
    {:else if childrenCollapsed}
      <div class="children hidden-children-rule" aria-hidden="true">
        <div class="item-shell" style={`--depth: ${depth + 1}`}>
          <div class="hidden-children-bar"></div>
        </div>
      </div>
    {/if}
  </svelte:fragment>
</TreeItemRow>

{#if mobile && mobileTimeEditorOpen && hasActiveTimeRange(item)}
  <!-- Changes persist during the drag, so closing only dismisses the editor;
       there is no separate save or cancel state to reconcile. -->
  <OverlayModal
    title="Edit time"
    ariaLabel={`Edit time for ${item.text || 'task'}`}
    cover="viewport"
    z={120}
    maxWidth={560}
    onClose={() => (mobileTimeEditorOpen = false)}
  >
    <div class="mobile-time-editor">
      <TimeRange
        startMinutes={item.startMinutes}
        endMinutes={item.endMinutes}
        overlapsPrevious={timeWarning?.overlapsPrevious}
        overlapsNext={timeWarning?.overlapsNext}
        precedesAncestor={timeWarning?.precedesAncestor}
        exceedsAncestor={timeWarning?.exceedsAncestor}
        onChange={patchTimeRange}
        onRemove={() => {}}
        expanded
        dragPixelsPerStep={12}
        showRemove={false}
      />
    </div>
  </OverlayModal>
{/if}
