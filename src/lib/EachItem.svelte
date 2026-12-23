<script lang="ts" generics="T extends { id: string }">
  import type { Snippet } from 'svelte'

  // Runes for speed, as in WindowedItems: a row wakes only when its own item is
  // replaced. An {#each} in a legacy component wakes every row on each edit.
  let { items, row }: { items: T[]; row: Snippet<[T]> } = $props()
</script>

{#each items as item (item.id)}
  {@render row(item)}
{/each}
