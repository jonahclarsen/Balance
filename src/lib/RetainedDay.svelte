<svelte:options immutable />

<script lang="ts">
  import { buildItemTimeWarnings, type ItemTimeWarning } from './planner'
  import type { DailyPlan, Id } from './types'

  export let plan: DailyPlan
  export let active: boolean

  // Every edit replaces the plan. Anything a row reads from it would wake all
  // rows, so hand them values that only change when their content does.
  let planId = plan.id
  let planDate = plan.date
  let timeWarnings = buildItemTimeWarnings(plan.items)
  $: planId = plan.id
  $: planDate = plan.date
  $: keepTimeWarnings(buildItemTimeWarnings(plan.items))

  function keepTimeWarnings(next: ReadonlyMap<Id, ItemTimeWarning>) {
    const same = next.size === timeWarnings.size && [...next].every(([id, warning]) => {
      const known = timeWarnings.get(id)
      return known && known.overlapsPrevious === warning.overlapsPrevious && known.overlapsNext === warning.overlapsNext &&
        known.precedesAncestor === warning.precedesAncestor && known.exceedsAncestor === warning.exceedsAncestor
    })
    if (!same) timeWarnings = next
  }
</script>

<div class="retained-day" hidden={!active} inert={!active}>
  <slot {plan} {planId} {planDate} {timeWarnings} />
</div>

<style>
  .retained-day { display: contents; }
  .retained-day[hidden] { display: none; }
</style>
