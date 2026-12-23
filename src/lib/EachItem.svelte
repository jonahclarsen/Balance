<svelte:options immutable />

<script lang="ts" generics="T extends { id: string }">
  import type { Snippet } from 'svelte'

  // `immutable` makes a row wake only when its own item is replaced. In other
  // components an {#each} wakes every row on each edit.
  export let items: T[]
  export let row: Snippet<[T]>
</script>

{#each items as item (item.id)}
  {@render row(item)}
{/each}
