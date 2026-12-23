import type { Readable } from 'svelte/store'
import type { Id } from './types'

// The selected rows of a task list. Each row listens for its own ID, because a
// new Set passed to every row wakes them all, and their editors, on each change.
export class RowSelection {
  ids: ReadonlySet<Id>
  private listeners = new Map<Id, Set<(selected: boolean) => void>>()

  constructor(ids: Iterable<Id> = []) {
    this.ids = new Set(ids)
  }

  get size() {
    return this.ids.size
  }

  has(id: Id) {
    return this.ids.has(id)
  }

  update(ids: Iterable<Id>) {
    const previous = this.ids
    const next = new Set(ids)
    this.ids = next
    for (const id of previous) if (!next.has(id)) this.notify(id, false)
    for (const id of next) if (!previous.has(id)) this.notify(id, true)
  }

  row(id: Id): Readable<boolean> {
    return {
      subscribe: (listener) => {
        const listeners = this.listeners.get(id) ?? new Set()
        this.listeners.set(id, listeners.add(listener))
        listener(this.ids.has(id))
        return () => {
          listeners.delete(listener)
          if (!listeners.size && this.listeners.get(id) === listeners) this.listeners.delete(id)
        }
      },
    }
  }

  private notify(id: Id, selected: boolean) {
    for (const listener of [...this.listeners.get(id) ?? []]) listener(selected)
  }
}

export const NO_ROW_SELECTION = new RowSelection()
