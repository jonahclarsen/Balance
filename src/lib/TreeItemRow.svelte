<script lang="ts" module>
  export type ExternalDrop = {
    selector: string
    // Rows it declines drag only within their list.
    accepts?: (itemId: Id) => boolean
    onDraggingChange: (dragging: boolean) => void
    onDrop: (containerId: Id, itemId: Id, destination: HTMLElement) => void
  }
</script>

<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { dragAutoScroll } from './dragAutoScroll'
  import { trackStickyParentRow } from './stickyParentRows'
  import { vibrateSteps } from './haptics'
  import { claimTouch, isTouchPress, waitForTouchHold } from './touchIntent'
  import { captureTreeEditorSelection, restoreTreeEditorSelection, type TreeEditorSelection } from './treeEditorSelection'
  import type { Id, MovePlacement } from './types'

  type TreeItemRowKind = 'plan' | 'day-template' | 'list-template' | 'metric' | 'note'

  export let kind: TreeItemRowKind
  export let itemId: Id
  export let containerId: Id
  export let depth = 0
  export let ariaLabel: string
  export let dragLabel = 'Drag to move item'
  export let selected = false
  export let done = false
  export let selectionDragging = false
  export let wholeRowSelection = false
  export let interactive = true
  export let showSelectionHandle = true
  export let movable = true
  // A row whose children are showing sticks below its own ancestors while
  // any of those children are still in view.
  export let stickyParent = false
  export let moveItem: (containerId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) => void
  export let externalDrop: ExternalDrop | undefined = undefined
  export let onSelectionPointerDown: (itemId: Id, event: PointerEvent) => void = () => {}
  export let onSelectionPointerMove: (event: PointerEvent) => void = () => {}
  export let onSelectionPointerEnter: (itemId: Id) => void = () => {}
  export let onWholeRowSelectionToggle: (itemId: Id) => void = () => {}
  export let onRowClick: (event: MouseEvent) => void = () => {}

  type RowDropTarget = { element: HTMLElement; containerId: Id; targetId: Id; placement: MovePlacement }
  type DropTarget = RowDropTarget | { element: HTMLElement; placement: 'external' }
  const dropMarkerClasses = ['drop-before', 'drop-inside', 'drop-after', 'drop-external']

  let dragSelection: TreeEditorSelection | null = null
  let shellElement: HTMLDivElement
  let rowElement: HTMLDivElement

  // Each sticky row publishes its pinned height for its own depth, so a row's
  // offset is the sum of the rows stuck above it.
  $: stickyTop = `calc(${['var(--tree-sticky-base, 0px)', ...Array.from({ length: depth }, (_, ancestorDepth) => `var(--tree-sticky-row-${ancestorDepth}, 0px)`)].join(' + ')})`
  $: if (shellElement && rowElement) trackStickyRow(stickyParent, depth)

  let stopStickyRow: (() => void) | null = null
  function trackStickyRow(sticky: boolean, rowDepth: number) {
    stopStickyRow?.()
    stopStickyRow = sticky ? trackStickyParentRow(shellElement, rowElement, `--tree-sticky-row-${rowDepth}`) : null
  }

  async function restoreDragSelection(saved: TreeEditorSelection | null) {
    if (!saved) return
    await tick()
    restoreTreeEditorSelection(saved)
  }

  let dragging = false
  let dragPointerId: number | null = null
  let activeDropTarget: DropTarget | null = null
  let activeExternalDrop: ExternalDrop | undefined
  let dragPointer: { x: number; y: number } | null = null
  const autoScroller = dragAutoScroll(() => {
    if (dragging && dragPointer) updateDropTarget(dragPointer.x, dragPointer.y)
  })

  $: rowSelector =
    kind === 'plan'
      ? '[data-plan-item-id]'
      : kind === 'day-template'
        ? '[data-template-item-id]'
        : kind === 'list-template'
          ? '[data-list-template-item-id]'
          : kind === 'metric'
            ? '[data-metric-question-id]'
          : '[data-note-item-id]'

  function rowItemId(row: HTMLElement): Id | null {
    if (kind === 'plan') return row.dataset.planItemId ?? null
    if (kind === 'day-template') return row.dataset.templateItemId ?? null
    if (kind === 'list-template') return row.dataset.listTemplateItemId ?? null
    if (kind === 'metric') return row.dataset.metricQuestionId ?? null
    return row.dataset.noteItemId ?? null
  }

  function rowContainerId(row: HTMLElement): Id {
    return row.dataset.itemContainerId ?? containerId
  }

  function dropTargetAt(clientX: number, clientY: number): DropTarget | null {
    const hovered = document.elementFromPoint(clientX, clientY)
    if (!(hovered instanceof Element)) return null

    if (activeExternalDrop) {
      const destination = hovered.closest<HTMLElement>(activeExternalDrop.selector)
      if (destination) return { element: destination, placement: 'external' }
    }

    const row = hovered.closest<HTMLElement>(rowSelector)
    if (row) {
      const targetId = rowItemId(row)
      if (!targetId || targetId === itemId) return null
      return { element: row, containerId: rowContainerId(row), targetId, placement: placementForRow(row, clientY) }
    }

    return null
  }

  function placementForRow(row: HTMLElement, clientY: number): MovePlacement {
    const rect = row.getBoundingClientRect()
    const y = clientY - rect.top
    if (kind === 'metric') return y < rect.height / 2 ? 'before' : 'after'
    if (y < rect.height * 0.28) return 'before'
    if (y > rect.height * 0.72) return 'after'
    return 'inside'
  }

  function clearDropMarker() {
    activeDropTarget?.element.classList.remove(...dropMarkerClasses)
    activeDropTarget = null
  }

  function markDropTarget(target: DropTarget) {
    if (activeDropTarget?.element !== target.element) clearDropMarker()
    activeDropTarget = target
    target.element.classList.remove(...dropMarkerClasses)
    target.element.classList.add(`drop-${target.placement}`)
  }

  let abandonHold: (() => void) | null = null

  function pressDragHandle(event: PointerEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (dragging) return
    const handle = event.currentTarget as HTMLElement
    const { pointerId } = event
    if (!isTouchPress(event)) {
      startPointerDrag(handle, pointerId, event.clientX, event.clientY, false)
      return
    }
    abandonHold?.()
    abandonHold = waitForTouchHold(event, (x, y) => startPointerDrag(handle, pointerId, x, y, true))
  }

  function startPointerDrag(handle: HTMLElement, pointerId: number, clientX: number, clientY: number, touch: boolean) {
    dragSelection = captureTreeEditorSelection(handle.closest('.item-shell, .template-item'))
    const focusedElement = document.activeElement
    if ((touch || usesMobileLayout()) && focusedElement instanceof HTMLElement) {
      // Preventing the drag handle's default focus change can otherwise leave a
      // contenteditable focused, keeping Android's soft keyboard on screen.
      document.getSelection()?.removeAllRanges()
      focusedElement.blur()
    }
    // Buzz as the hold completes, so the finger knows the row is picked up.
    if (touch) vibrateSteps()
    dragging = true
    activeExternalDrop = externalDrop && (externalDrop.accepts?.(itemId) ?? true) ? externalDrop : undefined
    activeExternalDrop?.onDraggingChange(true)
    dragPointerId = pointerId
    dragPointer = { x: clientX, y: clientY }
    if (usesMobileLayout()) autoScroller.start(handle, clientX, clientY)
    handle.setPointerCapture(pointerId)
    window.addEventListener('pointermove', continuePointerDrag)
    window.addEventListener('pointerup', endPointerDrag)
    window.addEventListener('pointercancel', cancelPointerDrag)
  }

  function continuePointerDrag(event: PointerEvent) {
    if (!dragging || event.pointerId !== dragPointerId) return
    dragPointer = { x: event.clientX, y: event.clientY }
    autoScroller.move(event.clientX, event.clientY)
    updateDropTarget(event.clientX, event.clientY)
  }

  function updateDropTarget(clientX: number, clientY: number) {
    const target = dropTargetAt(clientX, clientY)
    if (!target || (target.placement !== 'external' && target.containerId !== containerId)) {
      clearDropMarker()
      return
    }
    markDropTarget(target)
  }

  function usesMobileLayout() {
    return window.matchMedia('(max-width: 760px)').matches
  }

  function stopAutoScroll() {
    dragPointer = null
    autoScroller.stop()
  }

  function endPointerDrag(event: PointerEvent) {
    if (!dragging || event.pointerId !== dragPointerId) return
    // Re-resolve at the drop point: the pointer may have moved within the last
    // hovered row, which changes before/inside/after.
    const target = dropTargetAt(event.clientX, event.clientY)
      ?? (activeDropTarget?.placement === 'external' ? null : activeDropTarget)
    const destination = activeExternalDrop
    clearDropMarker()
    dragging = false
    removeDragListeners()
    stopAutoScroll()
    const savedSelection = dragSelection
    dragSelection = null
    if (target?.placement === 'external' && destination) {
      destination.onDrop(containerId, itemId, target.element)
      return
    }
    if (target && target.placement !== 'external' && target.containerId === containerId && target.targetId !== itemId) {
      moveItem(containerId, itemId, target.targetId, target.placement)
    }
    void restoreDragSelection(savedSelection)
  }

  function cancelPointerDrag(event: PointerEvent) {
    if (event.pointerId !== dragPointerId) return
    dragging = false
    clearDropMarker()
    removeDragListeners()
    stopAutoScroll()
    const savedSelection = dragSelection
    dragSelection = null
    void restoreDragSelection(savedSelection)
  }

  function removeDragListeners() {
    dragPointerId = null
    activeExternalDrop?.onDraggingChange(false)
    activeExternalDrop = undefined
    window.removeEventListener('pointermove', continuePointerDrag)
    window.removeEventListener('pointerup', endPointerDrag)
    window.removeEventListener('pointercancel', cancelPointerDrag)
  }

  onDestroy(() => {
    stopStickyRow?.()
    abandonHold?.()
    removeDragListeners()
    stopAutoScroll()
    clearDropMarker()
  })

</script>

<div
  bind:this={shellElement}
  class:item-shell={kind === 'plan'}
  class:template-item={kind !== 'plan'}
  class:sticky-shell={stickyParent}
  style={`--depth: ${depth}; --tree-sticky-top: ${stickyTop}`}
>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={rowElement}
    class:plan-row={kind === 'plan'}
    class:template-main={kind !== 'plan'}
    class:sticky-parent={stickyParent}
    class:whole-row-selection={wholeRowSelection}
    class:done
    class:selected
    data-item-container-id={containerId}
    data-plan-item-id={kind === 'plan' ? itemId : undefined}
    data-plan-item-depth={kind === 'plan' ? depth : undefined}
    data-template-item-id={kind === 'day-template' ? itemId : undefined}
    data-template-item-depth={kind === 'day-template' ? depth : undefined}
    data-list-template-item-id={kind === 'list-template' ? itemId : undefined}
    data-list-template-item-depth={kind === 'list-template' ? depth : undefined}
    data-metric-question-id={kind === 'metric' ? itemId : undefined}
    data-note-item-id={kind === 'note' ? itemId : undefined}
    data-note-item-depth={kind === 'note' ? depth : undefined}
    role="listitem"
    aria-label={ariaLabel}
    on:click={onRowClick}
    on:pointerenter={() => {
      if (selectionDragging) onSelectionPointerEnter(itemId)
    }}
  >
    {#if wholeRowSelection}
      <!-- The visible selection toggle remains the accessible control. This
           layer makes the rest of the row one large mobile tap target without
           letting its editor, checkbox, or time button take focus first. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="whole-row-selection-target"
        aria-hidden="true"
        on:pointerdown|preventDefault|stopPropagation
        on:click|preventDefault|stopPropagation={() => onWholeRowSelectionToggle(itemId)}
      ></div>
    {/if}

    {#if interactive && showSelectionHandle}
      <button
        class="select-handle"
        class:selected
        type="button"
        title={selected ? 'Selected' : 'Select item'}
        aria-label={selected ? 'Selected item' : 'Select item'}
        aria-pressed={selected}
        on:pointerdown={(event) => onSelectionPointerDown(itemId, event)}
        on:pointermove={onSelectionPointerMove}
      ></button>
    {/if}

    {#if interactive}
      <button
        class="drag-handle"
        class:dragging
        style:visibility={movable ? null : 'hidden'}
        type="button"
        title={dragLabel}
        aria-label={dragLabel}
        use:claimTouch={() => dragging}
        on:pointerdown={pressDragHandle}
        on:contextmenu|preventDefault
      >
        <span class="handle-dots" aria-hidden="true"></span>
      </button>
    {/if}

    <slot></slot>
  </div>

  <slot name="children"></slot>
</div>
