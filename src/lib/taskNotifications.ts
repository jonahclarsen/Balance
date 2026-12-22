import type { AppState, DailyPlan, PlanItem } from './types'

const cachedItemIds = new WeakMap<PlanItem[], ReadonlySet<string>>()
export function taskItemIds(items: PlanItem[]): ReadonlySet<string> {
  const cached = cachedItemIds.get(items)
  if (cached) return cached
  const ids = new Set<string>()
  for (const item of items) {
    ids.add(item.id)
    if (item.children.length) for (const id of taskItemIds(item.children)) ids.add(id)
  }
  cachedItemIds.set(items, ids)
  return ids
}

export function reconcileTaskNotifications(before: AppState, after: AppState): AppState {
  if (before.plans === after.plans && before.lists === after.lists && before.taskNotifications === after.taskNotifications) return after
  if (!after.taskNotifications.length) return after
  // A synced day ID may be replaced while its tasks survive. Native scheduling
  // resolves the source ID alias and checks the task's calendar-day membership.
  const inDay = (plan: DailyPlan | undefined, itemId: string) => Boolean(plan && taskItemIds(plan.items).has(itemId))
  const records = after.taskNotifications.filter(record => {
    if (record.sourceKind === 'plan') {
      return inDay(after.plans.find(plan => plan.id === record.sourceId), record.itemId) ||
        after.plans.some(plan => inDay(plan, record.itemId))
    }
    if (record.sourceKind === 'list') {
      const list = after.lists.find(list => list.id === record.sourceId)
      return Boolean(list && taskItemIds(list.items).has(record.itemId))
    }
    // A future client may add another source kind to this collection.
    return true
  })
  return records.length === after.taskNotifications.length ? after : { ...after, taskNotifications: records }
}
