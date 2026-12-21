<script lang="ts">
  import { onDestroy } from 'svelte'
  import { beginHapticDrag, endHapticDrag, vibrateSteps } from './haptics'
  import { afterlifePerReview, backlogPerDay, IDEA_COUNT_MAX, ideaReviewDays, IDEA_REVIEW_MAX_DAYS, type ScheduledIdeaReviewKind } from './ideas'
  import { plannerStore } from './store'
  import type { IdeaGroup } from './types'

  // Scheduled groups set days between reviews; Backlog sets ideas per day;
  // Idea Afterlife sets both its sample size and days between samples.
  export let kind: ScheduledIdeaReviewKind | 'backlog'
  export let groups: IdeaGroup[]
  export let label: string
  // A press that never drags counts as a press on whatever holds the value.
  export let onTap: (() => void) | undefined = undefined

  // Dragged like Today's times: one per step of the pointer.
  const PX_PER_STEP = 8

  type Field = 'count' | 'days'
  type Spinner = { field: Field; value: number; max: number; ariaLabel: string; text: (value: number) => string }
  let preview: { field: Field; value: number } | null = null
  let drag: { field: Field; originY: number; origin: number; steps: number; moved: boolean } | null = null

  const daysText = (value: number) => `${kind === 'afterlife' ? 'every' : 'Every'} ${value} ${value === 1 ? 'day' : 'days'}`
  $: days = kind === 'backlog' ? null : ideaReviewDays(groups, kind)
  $: spinners = [
    ...(kind === 'backlog' ? [{ field: 'count', value: backlogPerDay(groups), max: IDEA_COUNT_MAX, ariaLabel: `${label} ideas per day`, text: (value: number) => `${value} per day` }] : []),
    ...(kind === 'afterlife' ? [{ field: 'count', value: afterlifePerReview(groups), max: IDEA_COUNT_MAX, ariaLabel: `${label} ideas per review`, text: (value: number) => `${value} ${value === 1 ? 'idea' : 'ideas'}` }] : []),
    ...(days === null ? [] : [{ field: 'days', value: days, max: IDEA_REVIEW_MAX_DAYS, ariaLabel: `${label} review days`, text: daysText }]),
  ] as Spinner[]

  function clamp(spinner: Spinner, next: number) {
    return Math.min(spinner.max, Math.max(1, next))
  }

  function save(spinner: Spinner, next: number) {
    if (next === spinner.value) return
    if (spinner.field === 'days') plannerStore.setIdeaReviewDays(kind as ScheduledIdeaReviewKind, next)
    else if (kind === 'backlog') plannerStore.setBacklogPerDay(next)
    else plannerStore.setAfterlifePerReview(next)
  }

  function begin(spinner: Spinner, event: PointerEvent) {
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    drag = { field: spinner.field, originY: event.clientY, origin: spinner.value, steps: 0, moved: false }
    beginHapticDrag()
  }

  function move(spinner: Spinner, event: PointerEvent) {
    if (!drag || drag.field !== spinner.field) return
    const steps = Math.round((drag.originY - event.clientY) / PX_PER_STEP)
    if (steps !== drag.steps) {
      vibrateSteps(Math.abs(steps - drag.steps))
      drag.steps = steps
      drag.moved = true
    }
    preview = { field: spinner.field, value: clamp(spinner, drag.origin + steps) }
  }

  function end(event?: PointerEvent) {
    if (!drag) return
    const tapped = event?.type === 'pointerup' && !drag.moved
    const spinner = spinners.find((candidate) => candidate.field === drag!.field)
    drag = null
    endHapticDrag()
    if (preview && spinner) save(spinner, preview.value)
    preview = null
    if (tapped) onTap?.()
  }

  function key(spinner: Spinner, event: KeyboardEvent) {
    const delta = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    save(spinner, clamp(spinner, spinner.value + delta * (event.shiftKey ? 7 : 1)))
  }

  onDestroy(() => end())
</script>

<span class="time-range idea-review-cadence">
  {#each spinners as spinner (spinner.field)}
    {@const shown = preview?.field === spinner.field ? preview.value : spinner.value}
    <button
      class="time-part"
      type="button"
      role="spinbutton"
      aria-label={spinner.ariaLabel}
      aria-valuenow={shown}
      aria-valuemin={1}
      aria-valuemax={spinner.max}
      aria-valuetext={spinner.text(shown)}
      title="Drag up or down, or use the arrow keys"
      on:pointerdown={(event) => begin(spinner, event)}
      on:pointermove={(event) => move(spinner, event)}
      on:pointerup={end}
      on:pointercancel={() => end()}
      on:keydown={(event) => key(spinner, event)}
    >{spinner.text(shown)}</button>
  {/each}
</span>

<style>
  .idea-review-cadence { font-size: 12px; }
  .idea-review-cadence .time-part { padding: 3px 8px; white-space: nowrap; }
</style>
