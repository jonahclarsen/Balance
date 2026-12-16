<script lang="ts">
  export let colors: readonly string[]
  export let value: string
  export let onSelect: (color: string) => void
  export let label = 'Color'
</script>

<div class="swatches" role="group" aria-label={label}>
  {#each colors as color}
    <button type="button" class="swatch" style:--swatch={color} aria-label={color} aria-pressed={value.toLowerCase() === color} on:click={() => onSelect(color)}></button>
  {/each}
</div>

<style>
  .swatches { display: flex; gap: 6px; flex-wrap: wrap; }
  .swatch { width: 26px; height: 26px; padding: 0; border-radius: 50%; background: var(--swatch); border: 2px solid var(--paper-strong); box-shadow: 0 0 0 1px var(--line); }
  .swatch[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--swatch); }
</style>
