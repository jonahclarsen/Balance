<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'
  import { readable } from 'svelte/store'
  import { itemWindowing } from './itemWindowing'
  import type { Id, PlanItem } from './types'

  // This component uses runes for speed: legacy components treat every item as
  // changed when the list changes, which wakes each row on each edit. Here a row
  // wakes only when its own item is replaced.
  let { items, nested = false, renderItem }: {
    items: PlanItem[]
    nested?: boolean
    renderItem: Snippet<[PlanItem]>
  } = $props()

  // Only Ideas windows its rows; elsewhere this is a plain list.
  const windowing = itemWindowing()
  const renderAll = windowing?.renderAll ?? readable(true)
  const keptIds = windowing?.keptIds ?? readable<ReadonlySet<Id>>(new Set())
  const NONE: ReadonlySet<Id> = new Set()

  let list = $state<HTMLDivElement>()
  let start = $state(0)
  let end = $state(untrack(() => windowing?.initialEnd(items) ?? 0))

  const windowed = $derived(!$renderAll && Boolean(windowing?.isLong(items)))
  const retainedIds = $derived(windowed ? retainWithNeighbours(items, $keptIds) : NONE)

  function retainWithNeighbours(items: PlanItem[], ids: ReadonlySet<Id>) {
    const retained = new Set<Id>()
    items.forEach((item, index) => {
      if (!ids.has(item.id)) return
      for (const near of items.slice(Math.max(0, index - 1), index + 2)) retained.add(near.id)
    })
    // Arrow keys and indenting enter a neighbouring idea at its first or last row.
    if (nested) for (const item of [items[0], items.at(-1)]) if (item) retained.add(item.id)
    return retained
  }

  onMount(() => windowing?.register({
    element: list!,
    nested,
    items: () => items,
    range: () => [start, end],
    setRange: (nextStart, nextEnd) => {
      start = nextStart
      end = nextEnd
    },
  }))
</script>

{#if windowing}
  <div bind:this={list} data-item-window={windowed ? 'long' : ''}>
    {#each items as item, index (item.id)}
      {@const visible = !windowed || (index >= start && index < end) || retainedIds.has(item.id)}
      <div data-item-window-row={item.id} style:min-height={visible ? undefined : `${windowing.heightOf(item)}px`}>
        {#if visible}
          {@render renderItem(item)}
        {/if}
      </div>
    {/each}
  </div>
{:else}
  {#each items as item (item.id)}
    {@render renderItem(item)}
  {/each}
{/if}
