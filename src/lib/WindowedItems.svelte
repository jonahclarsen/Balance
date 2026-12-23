<svelte:options immutable />

<script lang="ts">
  import { onMount, type Snippet } from 'svelte'
  import { readable } from 'svelte/store'
  import { itemWindowing } from './itemWindowing'
  import type { Id, PlanItem } from './types'

  export let items: PlanItem[]
  export let nested = false
  export let renderItem: Snippet<[PlanItem]>

  // Only Ideas windows its rows; elsewhere this is a plain list.
  const windowing = itemWindowing()
  const renderAll = windowing?.renderAll ?? readable(true)
  const keptIds = windowing?.keptIds ?? readable<ReadonlySet<Id>>(new Set())

  let list: HTMLDivElement
  let start = 0
  let end = windowing?.initialEnd(items) ?? 0

  $: windowed = !$renderAll && Boolean(windowing?.isLong(items))
  $: retainedIds = windowed ? retainWithNeighbours(items, $keptIds) : new Set<Id>()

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
    element: list,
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
