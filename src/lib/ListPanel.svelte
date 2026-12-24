<script lang="ts">
  import { onMount, tick } from 'svelte'
  import EachItem from './EachItem.svelte'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import { RowSelection } from './rowSelection'
  import TaskListRing from './TaskListRing.svelte'
  import { limitScrollForNextTap } from './fingerScroll'
  import { pinnedParentsLine } from './itemScroll'
  import { buildItemTimeWarnings, findPlanItem, flattenPlanItems, isURL, itemLinkFromAnchor, itemMetricLink, linkifyItemText, renderItemDisplayHTML, type ItemLink } from './planner'
  import { openExternalURLFromShortcut } from './externalLinks'
  import { plannerStore } from './store'
  import { focusTaskBelow, TASK_COMPLETION_FOCUS_EVENT, type TaskCompletionFocusDetail } from './taskCompletionFocus'
  import type { Id, ListTemplate, Metric, Note, PlanItem } from './types'

  export let active = true
  export let instance: { id: Id; items: PlanItem[] }
  export let listTemplates: ListTemplate[]
  export let metrics: Metric[]
  export let notes: Note[] = []
  // Open an internal [[list]] / [[metric]] link from one of the rows.
  export let onOpenLink: (link: ItemLink, itemId: Id) => void
  // Jump a generated row to its source item on the list-templates page to edit.
  export let onEditTemplate: (itemId: Id) => void
  // In a modal the panel doesn't reliably hold DOM focus, so Escape is left to
  // the dialog to close it. On a plain page Escape just drops the selection.
  export let escapeClearsSelection = false
  export let selectedItemId: Id | null = null
  export let initialScrollTop: number | null = null
  export let onScrollTopChange: ((scrollTop: number) => void) | null = null
  export let initialBottomCollapse = 0
  export let onBottomCollapseSettled: ((pixels: number) => void) | null = null
  // Modal list panels show the E hint beneath each edit button. The page version
  // omits it because the plain-key shortcut is modal-only.
  export let showEditShortcutHint = false
  // In the overlay, arrowing onto a metric-linked row starts its survey. Keep
  // this opt-in so keyboard navigation on the full Lists page stays unchanged.
  export let openMetricOnArrowSelection = false

  // As on Today, avoid a reactive scan of the store for every row action.
  const {
    patchListItem, splitListItem, backspaceListItemAtStart, deleteListItem,
    deleteListItemPreservingChildren, moveListItem, moveListItemWithinLevel, outdentListItem,
  } = plannerStore

  let panel: HTMLDivElement
  let scrollContainer: HTMLElement | null = null
  let scrollAnimationFrame: number | null = null
  let animationBottomCollapseTarget: number | null = null
  let bottomCollapse = initialBottomCollapse
  let expandedModalHeight: number | null = null

  let wasActive = active
  let scrollRestoreNonce = 0
  let restoringScroll = false
  let retainedScrollTop: number | null = null
  $: if (active !== wasActive) {
    wasActive = active
    const restoreNonce = ++scrollRestoreNonce
    restoringScroll = active
    if (!active) {
      if (scrollAnimationFrame !== null) cancelAnimationFrame(scrollAnimationFrame)
      scrollAnimationFrame = null
      animationBottomCollapseTarget = null
      onBottomCollapseSettled?.(bottomCollapse)
    } else {
      // The retained dialog has no new mount hook to reclaim keyboard focus.
      // Wait for the page's caret restoration, then focus without scrolling.
      const savedScrollTop = retainedScrollTop ?? initialScrollTop
      void tick().then(async () => {
        // WebKit needs a layout frame after displaying the retained backdrop.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        if (!active || restoreNonce !== scrollRestoreNonce) return
        focusSelectedRowWithoutScroll()
        if (scrollContainer && savedScrollTop !== null) scrollContainer.scrollTop = savedScrollTop
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        if (restoreNonce === scrollRestoreNonce) restoringScroll = false
      })
    }
  }

  export function rememberBeforeLeaving() {
    // Capture before the parent hides the backdrop. WebKit can omit a pending
    // scroll event, so the last callback alone may be behind the live position.
    if (wasActive && scrollContainer) {
      retainedScrollTop = scrollContainer.scrollTop
      onScrollTopChange?.(retainedScrollTop)
    }
  }

  const selectionScrollDurationMs = 235

  // Touch adjustment can move a tap's click toward its target's center, so
  // keep where the finger actually pressed.
  let pressY: number | null = null
  function selectTappedItem(itemId: Id, clickY: number | undefined) {
    const tapY = clickY === undefined ? undefined : pressY ?? clickY
    pressY = null
    selectItem(itemId, true, false, tapY)
  }

  // Drop a stale selection when the item it pointed at disappears.
  $: if (selectedItemId && !findPlanItem(instance.items, selectedItemId)) selectedItemId = null
  const rowSelection = new RowSelection()
  $: rowSelection.update(selectedItemId ? [selectedItemId] : [])
  $: historyRevision = $plannerStore.historyRevision
  $: timeWarnings = buildItemTimeWarnings(instance.items)

  onMount(() => {
    panel.addEventListener(TASK_COMPLETION_FOCUS_EVENT, handleCompletionFocus)
    const setup = async () => {
      await tick()
      if (!panel) return

      scrollContainer = findScrollContainer(panel)
      setBottomCollapse(initialBottomCollapse)
      if (scrollContainer && onScrollTopChange) {
        scrollContainer.addEventListener('scroll', handleScrollContainerScroll)
      }
      scrollContainer?.addEventListener('wheel', handleScrollContainerWheel, { passive: true })

      if (initialScrollTop != null && scrollContainer) {
        scrollContainer.scrollTop = initialScrollTop
        focusSelectedRowWithoutScroll()
      } else if (selectedItemId) {
        await focusSelectedRow('auto')
      }
    }

    void setup()

    return () => {
      scrollRestoreNonce += 1
      panel.removeEventListener(TASK_COMPLETION_FOCUS_EVENT, handleCompletionFocus)
      scrollContainer?.removeEventListener('scroll', handleScrollContainerScroll)
      scrollContainer?.removeEventListener('wheel', handleScrollContainerWheel)
      if (scrollAnimationFrame !== null) cancelAnimationFrame(scrollAnimationFrame)
      onBottomCollapseSettled?.(bottomCollapse)
    }
  })

  // Selecting a row also moves DOM focus onto it (keeping focus inside the panel
  // so the next keystroke still reaches handleKeydown) and scrolls it into view.
  // Moving down checks off the row being left; moving up reopens both the row
  // being left and the row being selected. Clicking a different row completes
  // the previous row. A tap's viewport Y keeps the row after it under the finger.
  function selectItem(itemId: Id, selectedItemDone?: boolean, updateWhenUnchanged = false, tapY?: number) {
    const previousItemId = selectedItemId
    selectedItemId = itemId
    if (selectedItemDone !== undefined && (previousItemId !== itemId || updateWhenUnchanged)) {
      updateItemsForSelectionMove(previousItemId, itemId, selectedItemDone)
    }
    void focusSelectedRow('smooth', tapY)
  }

  function updateItemsForSelectionMove(itemId: Id | null, nextItemId: Id, done: boolean) {
    if (!itemId) return

    const itemIds = done ? [itemId] : Array.from(new Set([itemId, nextItemId]))
    for (const id of itemIds) {
      const item = findPlanItem(instance.items, id)
      if (!item || item.done === done) continue
      // Items that reference a metric can only be completed via their survey,
      // so advancing past one must not silently check it off.
      if (done && itemMetricLink(item.text, listTemplates, metrics)) continue
      plannerStore.patchListItem(instance.id, item.id, { done })
    }
  }

  async function focusSelectedRow(behavior: ScrollBehavior, tapY?: number) {
    await tick()
    if (!selectedItemId || !panel) return

    const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-plan-item-id]')).find(
      (candidate) => candidate.dataset.planItemId === selectedItemId,
    )
    const focusTarget = row?.querySelector<HTMLElement>('.item-text-display')
    if (focusTarget && row) {
      focusTarget.focus({ preventScroll: true })
      scrollRowNearTop(row, behavior, tapY)
    }
  }

  function focusSelectedRowWithoutScroll() {
    if (!selectedItemId || !panel) return

    const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-plan-item-id]')).find(
      (candidate) => candidate.dataset.planItemId === selectedItemId,
    )
    row?.querySelector<HTMLElement>('.item-text-display')?.focus({ preventScroll: true })
  }

  function handleScrollContainerScroll() {
    if (active && !restoringScroll && scrollContainer) onScrollTopChange?.(scrollContainer.scrollTop)
  }

  function handleScrollContainerWheel(event: WheelEvent) {
    if (event.deltaY >= 0 || bottomCollapse <= 0 || animationBottomCollapseTarget === 0) return
    animateBottomCollapse(0)
  }

  // The viewport delta to scroll by, limited after a tap so the next row lands
  // under the finger.
  function scrollDeltaForRow(row: HTMLElement, delta: number, tapY: number | undefined) {
    if (tapY === undefined || !panel) return delta
    const rows = Array.from(panel.querySelectorAll<HTMLElement>('[data-plan-item-id]'))
      .filter((candidate) => candidate.getClientRects().length > 0)
    const next = rows[rows.indexOf(row) + 1]
    return next ? limitScrollForNextTap(delta, next.getBoundingClientRect(), tapY) : delta
  }

  function scrollRowNearTop(row: HTMLElement, behavior: ScrollBehavior, tapY?: number) {
    const scrollContainer = findScrollContainer(row)
    // A parent row pinned above its children sits below its own place, so
    // measure from its shell to scroll it back there in full.
    const rowRect = (row.classList.contains('sticky-parent') && row.parentElement ? row.parentElement : row).getBoundingClientRect()
    if (scrollContainer) {
      const effectiveZoom = row.currentCSSZoom || 1
      const containerRect = scrollContainer.getBoundingClientRect()
      // Keep the target below the header and stable while the modal bottom
      // collapses, and clear of the parents that will pin above it.
      const selectionTop = Math.max(
        containerRect.top + (containerRect.height + bottomCollapse * effectiveZoom) * 0.08,
        (pinnedParentsLine(row) ?? -Infinity) + 8 * effectiveZoom,
      )
      const targetTop = Math.max(
        0,
        scrollContainer.scrollTop + scrollDeltaForRow(row, rowRect.top - selectionTop, tapY) / effectiveZoom,
      )
      const expandedMaxScrollTop = Math.max(
        0,
        scrollContainer.scrollHeight - scrollContainer.clientHeight - bottomCollapse,
      )
      const targetBottomCollapse = Math.max(0, targetTop - expandedMaxScrollTop)
      scrollToPosition(scrollContainer, targetTop, behavior, targetBottomCollapse)
      return
    }
    // A modal list that fits needs no scrolling; the page behind it must stay put.
    if (row.closest('.overlay-backdrop')) return
    // On mobile the page scrolls beneath the sticky app header, so measure the
    // visible area from its bottom edge, as the modal does from its body.
    const header = document.querySelector<HTMLElement>('.mobile-app-header')?.getBoundingClientRect()
    const visibleTop = header && header.top <= 1 && header.bottom > 0 ? header.bottom : 0
    const selectionTop = Math.max(
      visibleTop + (window.innerHeight - visibleTop) * 0.08,
      (pinnedParentsLine(row) ?? -Infinity) + 8,
    )
    scrollToPosition(null, Math.max(0, window.scrollY + scrollDeltaForRow(row, rowRect.top - selectionTop, tapY)), behavior, 0)
  }

  function scrollToPosition(
    container: HTMLElement | null,
    top: number,
    behavior: ScrollBehavior,
    targetBottomCollapse: number,
  ) {
    if (scrollAnimationFrame !== null) {
      cancelAnimationFrame(scrollAnimationFrame)
      scrollAnimationFrame = null
    }
    animationBottomCollapseTarget = targetBottomCollapse

    const setScrollTop = (nextTop: number) => {
      if (container) container.scrollTo({ top: nextTop, behavior: 'auto' })
      else window.scrollTo({ top: nextTop, behavior: 'auto' })
    }
    const startTop = container ? container.scrollTop : window.scrollY
    if (behavior !== 'smooth' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setBottomCollapse(targetBottomCollapse)
      setScrollTop(top)
      onBottomCollapseSettled?.(bottomCollapse)
      animationBottomCollapseTarget = null
      return
    }

    const startedAt = performance.now()
    const distance = top - startTop
    const startBottomCollapse = bottomCollapse
    const collapseDistance = targetBottomCollapse - startBottomCollapse
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / selectionScrollDurationMs)
      const easedProgress = 1 - Math.pow(1 - progress, 3)
      setBottomCollapse(startBottomCollapse + collapseDistance * easedProgress)
      setScrollTop(startTop + distance * easedProgress)
      if (progress < 1) scrollAnimationFrame = requestAnimationFrame(step)
      else {
        scrollAnimationFrame = null
        animationBottomCollapseTarget = null
        onBottomCollapseSettled?.(bottomCollapse)
      }
    }
    scrollAnimationFrame = requestAnimationFrame(step)
  }

  function animateBottomCollapse(targetBottomCollapse: number) {
    if (scrollAnimationFrame !== null) {
      cancelAnimationFrame(scrollAnimationFrame)
      scrollAnimationFrame = null
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setBottomCollapse(targetBottomCollapse)
      animationBottomCollapseTarget = null
      onBottomCollapseSettled?.(bottomCollapse)
      return
    }

    animationBottomCollapseTarget = targetBottomCollapse
    const startedAt = performance.now()
    const startBottomCollapse = bottomCollapse
    const collapseDistance = targetBottomCollapse - startBottomCollapse
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / selectionScrollDurationMs)
      const easedProgress = 1 - Math.pow(1 - progress, 3)
      setBottomCollapse(startBottomCollapse + collapseDistance * easedProgress)
      if (progress < 1) scrollAnimationFrame = requestAnimationFrame(step)
      else {
        scrollAnimationFrame = null
        animationBottomCollapseTarget = null
        onBottomCollapseSettled?.(bottomCollapse)
      }
    }
    scrollAnimationFrame = requestAnimationFrame(step)
  }

  // Flex centering would normally move both card edges as its height changes.
  // Lifting it by half the collapse cancels the top-edge movement, so only the
  // bottom edge rises. The shared selection animation drives both CSS variables.
  function setBottomCollapse(pixels: number) {
    const modalCard = panel?.closest<HTMLElement>('.overlay-card')
    if (!modalCard) {
      bottomCollapse = 0
      return
    }

    const requestedCollapse = Math.max(0, pixels)
    if (requestedCollapse === 0) {
      bottomCollapse = 0
      modalCard.style.setProperty('--overlay-bottom-collapse', '0px')
      modalCard.style.setProperty('--overlay-bottom-lift', '0px')
      expandedModalHeight = null
      return
    }
    if (expandedModalHeight === null) {
      expandedModalHeight = modalCard.getBoundingClientRect().height / (modalCard.currentCSSZoom || 1)
    }
    const maxCollapse = expandedModalHeight === null ? 0 : Math.max(0, expandedModalHeight - 160)
    bottomCollapse = Math.min(requestedCollapse, maxCollapse)
    modalCard.style.setProperty('--overlay-bottom-collapse', `${bottomCollapse}px`)
    modalCard.style.setProperty('--overlay-bottom-lift', `${bottomCollapse / 2}px`)
  }

  function findScrollContainer(element: HTMLElement): HTMLElement | null {
    let current = element.parentElement
    while (current) {
      const overflowY = window.getComputedStyle(current).overflowY
      if (/(auto|scroll|overlay)/.test(overflowY) && current.scrollHeight > current.clientHeight) {
        return current
      }
      current = current.parentElement
    }
    return null
  }

  // Arrow keys move the selection, updating the row behind the direction of
  // travel: down completes the row being left (including the final row), while
  // up reopens both the row being left and the row being selected.
  export function moveSelection(direction: -1 | 1) {
    const items = flattenPlanItems(instance.items)
    if (items.length === 0) return

    const currentIndex = selectedItemId ? items.findIndex((item) => item.id === selectedItemId) : -1
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : items.length - 1
        : Math.min(items.length - 1, Math.max(0, currentIndex + direction))
    const nextItem = items[nextIndex]
    const selectionChanged = nextItem.id !== selectedItemId

    selectItem(nextItem.id, direction === 1, true)
    if (!openMetricOnArrowSelection || !selectionChanged) return

    // Resolve only the row reached by this keypress. This avoids maintaining a
    // reactive full-list link index while adding only the existing bounded
    // metric-name lookup to an actual selection change.
    const metricLink = itemMetricLink(nextItem.text, listTemplates, metrics)
    if (metricLink) onOpenLink(metricLink, nextItem.id)
  }

  export function toggleSelectedDone() {
    if (!selectedItemId) return
    const item = findPlanItem(instance.items, selectedItemId)
    if (!item) return
    // A metric-linked item can only be checked off through its survey; route the
    // keyboard shortcut there instead. Unchecking a done item stays direct.
    const metricLink = itemMetricLink(item.text, listTemplates, metrics)
    if (metricLink && !item.done) {
      onOpenLink(metricLink, item.id)
      return
    }
    const done = !item.done
    plannerStore.patchListItem(instance.id, item.id, { done })
    if (done) void focusTaskBelow(instance.id, [item.id])
  }

  export function hasSelection() {
    return Boolean(selectedItemId)
  }

  export function openSelectedLink(): boolean {
    if (!selectedItemId) return false
    const item = findPlanItem(instance.items, selectedItemId)
    if (!item) return false
    const template = document.createElement('template')
    // Resolve the same anchors as clicks, including destinations behind custom labels.
    template.innerHTML = renderItemDisplayHTML(
      item.html, item.text, linkifyItemText(item.text, listTemplates, metrics, notes),
    )
    const anchors = Array.from(template.content.querySelectorAll<HTMLAnchorElement>('a[href]'))
    const externalURL = anchors
      .map((anchor) => anchor.getAttribute('href')?.trim() ?? '')
      .find(isURL)
    if (externalURL) {
      openExternalURLFromShortcut(externalURL)
      return true
    }
    const internalLink = anchors.map(itemLinkFromAnchor).find((link) => link !== null)
    if (!internalLink) return false

    onOpenLink(internalLink, item.id)
    return true
  }

  export function editSelectedTemplateItem() {
    if (selectedItemId) onEditTemplate(selectedItemId)
  }

  // The panel only holds focus once a row is clicked, so this fires reliably
  // regardless of what else is on the page. When the panel lives inside a modal
  // the host also routes keys here via the exported helpers above.
  function handleKeydown(event: KeyboardEvent) {
    const primaryModifier = event.metaKey || event.ctrlKey

    if (escapeClearsSelection && event.key === 'Escape' && selectedItemId) {
      event.preventDefault()
      selectedItemId = null
      return
    }

    if (!event.shiftKey && !event.altKey && !primaryModifier && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      moveSelection(event.key === 'ArrowUp' ? -1 : 1)
      return
    }

    // W/O move up and S/L move down, mirroring the arrow keys (as in the overlay).
    const key = event.key.toLowerCase()
    if (
      !event.shiftKey &&
      !event.altKey &&
      !primaryModifier &&
      (key === 'w' || key === 'o' || key === 's' || key === 'l') &&
      !(event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]'))
    ) {
      event.preventDefault()
      moveSelection(key === 'w' || key === 'o' ? -1 : 1)
      return
    }

    if (event.altKey && !primaryModifier && !event.shiftKey && event.code === 'KeyG' && openSelectedLink()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }

    if (primaryModifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd' && selectedItemId) {
      event.preventDefault()
      toggleSelectedDone()
    }
  }

  // Finishing one survey and advancing onto another survey row opens the next
  // survey right away, so a run of metric rows can be answered back to back.
  function handleCompletionFocus(event: Event) {
    const { itemId, completedItemId } = (event as CustomEvent<TaskCompletionFocusDetail>).detail ?? {}
    const item = itemId ? findPlanItem(instance.items, itemId) : null
    if (!item) return
    selectedItemId = item.id

    if (!openMetricOnArrowSelection || item.done || !completedItemId) return
    const completedItem = findPlanItem(instance.items, completedItemId)
    if (!completedItem || !itemMetricLink(completedItem.text, listTemplates, metrics)) return
    const metricLink = itemMetricLink(item.text, listTemplates, metrics)
    if (metricLink) onOpenLink(metricLink, item.id)
  }
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<div class="list-panel ringed checklist-panel" data-balance-link={`balance://list/${instance.id}`} role="list" bind:this={panel} on:keydown={handleKeydown} on:pointerdown={(event) => (pressY = event.clientY)}>
   <TaskListRing />
  {#if instance.items.length === 0}
    <p class="empty">This list generated no items.</p>
  {/if}
  <EachItem items={instance.items}>
    {#snippet row(item: PlanItem)}
      <PlanItemEditor
        {item}
        allItems={instance.items}
        {timeWarnings}
        planId={instance.id}
        patchItem={patchListItem}
        splitItem={splitListItem}
        backspaceItemAtStart={backspaceListItemAtStart}
        deleteItem={deleteListItem}
        deleteItemPreservingChildren={deleteListItemPreservingChildren}
        moveItem={moveListItem}
        moveItemWithinLevel={moveListItemWithinLevel}
        outdentItem={outdentListItem}
        {historyRevision}
        {listTemplates}
        {metrics}
        {notes}
        selectedItemIds={rowSelection}
        onLockedSelect={selectTappedItem}
        onOpenLink={(link, itemId) => onOpenLink(link, itemId)}
        onEditTemplate={onEditTemplate}
        {showEditShortcutHint}
        locked
      />
    {/snippet}
  </EachItem>
</div>
