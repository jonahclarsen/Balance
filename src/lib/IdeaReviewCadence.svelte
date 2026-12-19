<script lang="ts">
  import { onDestroy } from 'svelte'
  import { beginHapticDrag, endHapticDrag, vibrateSteps } from './haptics'
  import { backlogPerDay, BACKLOG_PER_DAY_MAX, ideaReviewDays, IDEA_REVIEW_MAX_DAYS, type ScheduledIdeaReviewKind } from './ideas'
  import { plannerStore } from './store'
  import type { IdeaGroup } from './types'

  // Scheduled groups set days between reviews; Backlog sets ideas per day.
  export let kind: ScheduledIdeaReviewKind | 'backlog'
  export let groups: IdeaGroup[]
  export let label: string
  // A press that never drags counts as a press on whatever holds the value.
  export let onTap: (() => void) | undefined = undefined

  // Dragged like Today's times: one per step of the pointer.
  const PX_PER_STEP = 8
  let preview: number | null = null
  let drag: { originY: number; origin: number; steps: number; moved: boolean } | null = null

  $: max = kind === 'backlog' ? BACKLOG_PER_DAY_MAX : IDEA_REVIEW_MAX_DAYS
  $: value = kind === 'backlog' ? backlogPerDay(groups) : ideaReviewDays(groups, kind)
  $: shown = preview ?? value
  $: text = kind === 'backlog' ? `${shown} per day` : `Every ${shown} ${shown === 1 ? 'day' : 'days'}`

  function clamp(next: number) {
    return Math.min(max, Math.max(1, next))
  }

  function save(next: number) {
    if (next === value) return
    if (kind === 'backlog') plannerStore.setBacklogPerDay(next)
    else plannerStore.setIdeaReviewDays(kind, next)
  }

  function begin(event: PointerEvent) {
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    drag = { originY: event.clientY, origin: value, steps: 0, moved: false }
    beginHapticDrag()
  }

  function move(event: PointerEvent) {
    if (!drag) return
    const steps = Math.round((drag.originY - event.clientY) / PX_PER_STEP)
    if (steps !== drag.steps) {
      vibrateSteps(Math.abs(steps - drag.steps))
      drag.steps = steps
      drag.moved = true
    }
    preview = clamp(drag.origin + steps)
  }

  function end(event?: PointerEvent) {
    if (!drag) return
    const tapped = event?.type === 'pointerup' && !drag.moved
    drag = null
    endHapticDrag()
    if (preview !== null) save(preview)
    preview = null
    if (tapped) onTap?.()
  }

  function key(event: KeyboardEvent) {
    const delta = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    save(clamp(value + delta * (event.shiftKey ? 7 : 1)))
  }

  onDestroy(() => end())
</script>

<span class="time-range idea-review-cadence">
  <button
    class="time-part"
    type="button"
    role="spinbutton"
    aria-label={kind === 'backlog' ? `${label} ideas per day` : `${label} review days`}
    aria-valuenow={shown}
    aria-valuemin={1}
    aria-valuemax={max}
    aria-valuetext={text}
    title="Drag up or down, or use the arrow keys"
    on:pointerdown={begin}
    on:pointermove={move}
    on:pointerup={end}
    on:pointercancel={() => end()}
    on:keydown={key}
  >{text}</button>
</span>

<style>
  .idea-review-cadence { font-size: 12px; }
  .idea-review-cadence .time-part { padding: 3px 8px; white-space: nowrap; }
</style>
