<script lang="ts" module>
  export type TimeShiftTarget = {
    itemId: string
    startMinutes: number
    endMinutes: number
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte'
  import { beginHapticDrag, endHapticDrag, vibrateSteps } from './haptics'
  import { installHeldModifiers, modifiersFor, type HeldModifiers } from './heldModifiers'
  import { formatMinutes } from './planner'
  import { claimTouch, isTouchPress, waitForTouchHold } from './touchIntent'
  import { draggedTimeRange, timeDragDelta, timeDragStepMinutes } from './timeRangeDrag'

  export let startMinutes: number
  export let endMinutes: number
  export let onChange: (startMinutes: number, endMinutes: number) => void
  export let onRemove: () => void
  export let overlapsPrevious = false
  export let overlapsNext = false
  export let precedesAncestor = false
  export let exceedsAncestor = false
  export let getShiftTargets: (() => TimeShiftTarget[] | null) | null = null
  export let onShift: ((targets: TimeShiftTarget[], delta: number) => void) | null = null
  export let expanded = false
  export let dragPixelsPerStep = 10
  export let showRemove = true

  $: warningReasons = [
    overlapsPrevious ? 'starts before the previous timed item ends' : null,
    overlapsNext ? 'ends after the next timed item starts' : null,
    precedesAncestor ? 'starts before a parent or ancestor starts' : null,
    exceedsAncestor ? 'ends after a parent or ancestor ends' : null,
  ].filter(Boolean)
  $: warningTitle = warningReasons.length > 0 ? `This time ${warningReasons.join(' and ')}` : null

  type DragModifiers = HeldModifiers
  installHeldModifiers()

  let dragState:
    | {
        mode: 'start' | 'end'
        originY: number
        originStart: number
        originEnd: number
        shiftTargets: TimeShiftTarget[] | null
        shiftingTargets: boolean
        clientY: number
        modifiers: DragModifiers
        lastSteps: number
      }
    | null = null

  let abandonHold: (() => void) | null = null

  function pressTime(mode: 'start' | 'end', event: PointerEvent) {
    event.preventDefault()
    const part = event.currentTarget as HTMLElement
    const { pointerId } = event
    const modifiers = modifiersFor(event)
    // The expanded range has its own dialog, with no page to scroll past it.
    if (expanded || !isTouchPress(event)) {
      beginDrag(mode, part, pointerId, event.clientY, modifiers)
      return
    }
    abandonHold?.()
    abandonHold = waitForTouchHold(event, (_x, y) => beginDrag(mode, part, pointerId, y, modifiers))
  }

  function beginDrag(mode: 'start' | 'end', part: HTMLElement, pointerId: number, clientY: number, modifiers: DragModifiers) {
    part.setPointerCapture(pointerId)
    dragState = {
      mode,
      originY: clientY,
      originStart: startMinutes,
      originEnd: endMinutes,
      shiftTargets: getShiftTargets?.() ?? null,
      shiftingTargets: false,
      clientY,
      modifiers,
      lastSteps: 0,
    }
    // Modifiers are read live, so pressing or releasing Alt or Shift
    // mid-drag takes effect immediately, even without moving the pointer.
    window.addEventListener('keydown', updateDragModifiers, true)
    window.addEventListener('keyup', updateDragModifiers, true)
    beginHapticDrag()
    vibrateSteps()
  }

  function continueDrag(event: PointerEvent) {
    if (!dragState) return
    dragState.clientY = event.clientY
    dragState.modifiers = modifiersFor(event)
    applyDrag()
  }

  function updateDragModifiers(event: KeyboardEvent) {
    if (!dragState) return
    const modifiers = modifiersFor(event)
    if (modifiers.altKey === dragState.modifiers.altKey && modifiers.shiftKey === dragState.modifiers.shiftKey) return
    dragState.modifiers = modifiers
    applyDrag()
  }

  function applyDrag() {
    if (!dragState) return

    const steps = Math.round((dragState.originY - dragState.clientY) / dragPixelsPerStep)
    const stepMinutes = timeDragStepMinutes(dragState.modifiers.shiftKey)
    const origin = dragState.mode === 'start' ? dragState.originStart : dragState.originEnd
    const delta = timeDragDelta(origin, steps, stepMinutes)
    const adjustStartOnly = dragState.mode === 'start' && dragState.modifiers.altKey

    if (steps !== dragState.lastSteps) {
      const crossedSteps = Math.abs(steps - dragState.lastSteps)
      dragState.lastSteps = steps
      vibrateSteps(crossedSteps)
    }

    if (dragState.shiftTargets && !adjustStartOnly) {
      dragState.shiftingTargets = true
      onShift?.(dragState.shiftTargets, delta)
      return
    }

    // Alt pressed mid-drag on a multi-selection: put the other selected
    // items back where they started before adjusting only this start.
    if (dragState.shiftingTargets && dragState.shiftTargets) {
      dragState.shiftingTargets = false
      onShift?.(dragState.shiftTargets, 0)
    }

    const next = draggedTimeRange(dragState.mode, dragState.originStart, dragState.originEnd, delta, stepMinutes, adjustStartOnly)
    onChange(next.startMinutes, next.endMinutes)
  }

  function endDrag() {
    if (!dragState) return
    dragState = null
    window.removeEventListener('keydown', updateDragModifiers, true)
    window.removeEventListener('keyup', updateDragModifiers, true)
    endHapticDrag()
  }

  onDestroy(() => {
    abandonHold?.()
    endDrag()
  })
</script>

<span
  class="time-range"
  class:expanded
  class:warning-start={overlapsPrevious || precedesAncestor}
  class:warning-end={overlapsNext || exceedsAncestor}
  aria-label="Time range"
  title={warningTitle}
>
  <span class="time-side time-start-side">
    <button
      class="time-part"
      class:warning={overlapsPrevious || precedesAncestor}
      type="button"
      aria-label={`Start time ${formatMinutes(startMinutes)}. Drag up or down to move the scheduled block.`}
      title="Drag up or down to move the whole time range. Hold Alt to change only the start time. Hold Shift for 5-minute increments."
      use:claimTouch={() => dragState !== null}
      on:pointerdown={(event) => pressTime('start', event)}
      on:pointermove={continueDrag}
      on:pointerup={endDrag}
      on:pointercancel={endDrag}
      on:contextmenu|preventDefault
    >
      {formatMinutes(startMinutes)}
    </button>
  </span>
  <span class="dash">-</span>
  <span class="time-side time-end-side">
    <button
      class="time-part"
      class:warning={overlapsNext || exceedsAncestor}
      type="button"
      aria-label={`End time ${formatMinutes(endMinutes)}. Drag up or down to change the end time.`}
      title="Drag up or down to change only the end time. Hold Shift for 5-minute increments."
      use:claimTouch={() => dragState !== null}
      on:pointerdown={(event) => pressTime('end', event)}
      on:pointermove={continueDrag}
      on:pointerup={endDrag}
      on:pointercancel={endDrag}
      on:contextmenu|preventDefault
    >
      {formatMinutes(endMinutes)}
    </button>
    {#if showRemove}
      <button class="icon-button quiet" type="button" title="Remove time" on:click={onRemove}>×</button>
    {/if}
  </span>
</span>

<style>
  /* A finger scrolls past these unless it holds first. */
  .time-range:not(.expanded) .time-part { touch-action: pan-y; }
</style>
