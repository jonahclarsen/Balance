<svelte:options immutable />

<script lang="ts">
  import { onDestroy } from 'svelte'
  import { buildItemTimeWarnings } from './planner'
  import type { DailyPlan, Id } from './types'

  export let plans: DailyPlan[]
  export let activePlanId: Id | null

  // Retain editor DOM, not snapshots of planner data. Hidden days receive edits,
  // undo and sync updates through the same live plans as the visible day.
  const RETENTION_MS = 3 * 60 * 1000
  const MAX_DAYS = 3
  let retainedPlans: DailyPlan[] = []
  let previousActiveId: Id | null = null
  const inactiveSince = new Map<Id, number>()
  let expiryTimer: ReturnType<typeof setTimeout> | undefined

  function retain(activeId: Id | null, availablePlans: DailyPlan[]) {
    const now = Date.now()
    if (activeId !== previousActiveId) {
      if (previousActiveId) inactiveSince.set(previousActiveId, now)
      if (activeId) inactiveSince.delete(activeId)
      previousActiveId = activeId
    }
    // Resolve only the retained days against the current data. Most edits
    // replace one plan, while the workspace can hold years of other days.
    const ids = retainedPlans.map((plan) => plan.id)
    if (activeId && !ids.includes(activeId)) ids.push(activeId)
    const next: DailyPlan[] = []
    for (const id of ids) {
      if (id !== activeId && now - (inactiveSince.get(id) ?? 0) >= RETENTION_MS) continue
      const plan = availablePlans.find((entry) => entry.id === id)
      if (plan) next.push(plan)
    }
    if (next.length > MAX_DAYS) {
      const oldest = next.filter((plan) => plan.id !== activeId)
        .sort((a, b) => (inactiveSince.get(a.id) ?? 0) - (inactiveSince.get(b.id) ?? 0))[0]
      next.splice(next.indexOf(oldest), 1)
    }
    for (const id of inactiveSince.keys()) {
      if (!next.some((plan) => plan.id === id)) inactiveSince.delete(id)
    }
    if (next.length !== retainedPlans.length || next.some((plan, index) => plan !== retainedPlans[index])) {
      retainedPlans = next
    }
    clearTimeout(expiryTimer)
    const deadlines = [...inactiveSince.values()].map((since) => since + RETENTION_MS - now)
    if (deadlines.length) expiryTimer = setTimeout(() => retain(activePlanId, plans), Math.min(...deadlines))
  }

  $: retain(activePlanId, plans)
  onDestroy(() => clearTimeout(expiryTimer))
</script>

{#each retainedPlans as plan (plan.id)}
  <div class="retained-day" hidden={plan.id !== activePlanId} inert={plan.id !== activePlanId}>
    <slot {plan} timeWarnings={buildItemTimeWarnings(plan.items)} />
  </div>
{/each}

<style>
  .retained-day { display: contents; }
  .retained-day[hidden] { display: none; }
</style>
