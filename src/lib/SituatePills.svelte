<script lang="ts">
  import { situate, situateNow, situatePlatform, requestQuiz, activateMode, blockAgain, appNames, lookUpAppNames } from './situate/store'
  import { CATEGORIES, isActive, nextChange, sitePasses, type Target } from './situate/core'
  import { browsersMissingExtension, extensionSetupOpen } from './situate/extension'
  $: pills = $situate.modes.flatMap(mode => {
    const on = isActive($situate, mode, situatePlatform, $situateNow)
    const change = nextChange($situate, mode, situatePlatform, $situateNow)
    return on || change ? [{ mode, on, change }] : []
  })
  $: passes = sitePasses($situate, situatePlatform, $situateNow)
  $: lookUpAppNames(passes.filter(p => p.target.kind === 'app').map(p => p.target.value))
  $: label = (target: Target) => (target.kind === 'app' && $appNames[target.value]) || target.value
  const passColor = CATEGORIES.find(c => c.id === 'entertainment')!.color
  const mins = (at: number, now: number) => { const n = Math.ceil((at - now) / 60000); return `${n} min${n === 1 ? '' : 's'}` }
</script>
{#if pills.length || passes.length || $browsersMissingExtension.length}
  <div class="situate-pills" aria-label="Situate modes">
    {#each pills as { mode, on, change } (mode.id)}
      <button class="situate-pill" class:upcoming={!on} type="button" style:--mode={mode.color} title={mode.reminder ? mode.description : on ? `Take the quiz to turn off ${mode.name}` : `Turn on ${mode.name}`} on:click={() => on || mode.reminder ? requestQuiz(mode.id) : activateMode(mode.id).catch(() => {})}>{mode.name}{#if change}{' '}<span class="when">{on ? 'for' : 'in'} {mins(change, $situateNow)}</span>{/if}</button>
    {/each}
    {#each passes as { target, until } (target.id)}
      <button class="situate-pill" type="button" style:--mode={passColor} title={`Block ${label(target)} again`} on:click={() => blockAgain(target.id).catch(() => {})}>{label(target)} <span class="when">for {mins(until, $situateNow)}</span></button>
    {/each}
    {#if $browsersMissingExtension.length}<button class="situate-pill warning" type="button" title="Websites aren’t blocked in this browser" on:click={() => extensionSetupOpen.set(true)}>! Extension</button>{/if}
  </div>
{/if}
<style>
  .situate-pills { display:flex; flex-wrap:wrap; gap:6px; padding:8px 0; }
  .situate-pill { display:inline-flex; align-items:center; gap:5px; border:1px solid color-mix(in srgb, var(--mode) 55%, transparent); border-radius:999px; padding:4px 10px; font-size:12px; font-weight:600; min-height:28px; color:color-mix(in srgb, var(--mode) 72%, var(--ink)); background:color-mix(in srgb, var(--mode) 14%, transparent); }
  .situate-pill.upcoming { border-style:dashed; border-color:color-mix(in srgb, var(--mode) 35%, transparent); color:var(--muted); background:transparent; }
  .when { font-size:10px; font-weight:500; line-height:1; opacity:.68; }
  .situate-pill.warning { color:white; background:var(--danger); border-color:var(--danger); }
</style>
