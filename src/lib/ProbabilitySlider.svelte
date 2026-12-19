<script lang="ts">
  import { onDestroy } from 'svelte'
  import { beginHapticDrag, endHapticDrag, vibrateSteps } from './haptics'
  import { claimTouch, isTouchPress, touchStopsScroll } from './touchIntent'

  export let value: number
  export let min = 0
  export let max = 100
  export let step = 1
  export let ariaLabel = 'Probability'
  export let onChange: (value: number) => void
  // When true the readout becomes an editable number box for typing a precise
  // percentage; otherwise it stays a plain readout.
  export let editable = false
  export let unset = false
  // Expands the transparent native control around the visible thumb while
  // keeping the slider's visual size and surrounding row spacing unchanged.
  export let generousHitbox = false

  // Position the visual thumb/fill by percentage so the handle reaches both
  // literal edges at min/max, instead of the native thumb's inset behaviour.
  $: pct = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0

  function clampToStep(next: number): number {
    const rounded = min + Math.round((next - min) / step) * step
    return Math.min(max, Math.max(min, rounded))
  }

  function handleInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    // The browser moves its own thumb as soon as a finger lands; the gesture
    // below decides what a touch means instead.
    if (fingerDown) {
      input.value = String(value)
      return
    }
    const next = Number(input.value)
    onChange(Number.isFinite(next) ? clampToStep(next) : min)
  }

  let activePointerId: number | null = null
  let lastPointerValue: number | null = null

  // A finger on the slider may only be scrolling the page. Moving sideways
  // slides the thumb from where it was, a tap sets the value, and anything
  // else belongs to the page.
  const TOUCH_SLOP = 8
  let fingerDown = false
  let touch: { pointerId: number; startX: number; startY: number; startValue: number; sliding: boolean } | null = null

  function trackFinger(event: TouchEvent) {
    fingerDown = event.targetTouches.length > 0
  }

  function beginTouch(event: PointerEvent) {
    if (!event.isPrimary || touchStopsScroll()) return
    touch = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startValue: value, sliding: false }
  }

  function moveTouch(event: PointerEvent) {
    if (!touch || event.pointerId !== touch.pointerId) return
    const input = event.currentTarget as HTMLInputElement
    const dx = event.clientX - touch.startX
    const dy = event.clientY - touch.startY
    if (!touch.sliding) {
      if (Math.hypot(dx, dy) <= TOUCH_SLOP) return
      if (Math.abs(dx) <= Math.abs(dy)) {
        touch = null
        return
      }
      touch.sliding = true
      touch.startX += Math.sign(dx) * TOUCH_SLOP
      input.focus({ preventScroll: true })
      lastPointerValue = value
      beginHapticDrag()
    }
    const width = input.getBoundingClientRect().width
    if (width > 0) setFromPointer(touch.startValue + ((event.clientX - touch.startX) / width) * (max - min))
  }

  function endTouch(event: PointerEvent) {
    if (!touch || event.pointerId !== touch.pointerId) return
    const { sliding } = touch
    touch = null
    if (sliding) {
      endHapticDrag()
    } else if (event.type === 'pointerup') {
      const input = event.currentTarget as HTMLInputElement
      input.focus({ preventScroll: true })
      lastPointerValue = value
      updateFromPointer(input, event.clientX)
    }
    lastPointerValue = null
  }

  // Native range controls keep their thumb center inset from both ends. That
  // makes their effective drag track narrower than our edge-to-edge custom
  // track, so the visual thumb reaches min/max before the pointer reaches the
  // corresponding end. Map pointer gestures against the visible bounds while
  // retaining the native input for keyboard and accessibility support.
  function updateFromPointer(input: HTMLInputElement, clientX: number) {
    const bounds = input.getBoundingClientRect()
    if (bounds.width <= 0) return

    const ratio = Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width))
    setFromPointer(min + ratio * (max - min))
  }

  function setFromPointer(target: number) {
    const next = clampToStep(target)
    if (next === lastPointerValue) return
    lastPointerValue = next
    vibrateSteps()
    onChange(next)
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return

    const input = event.currentTarget as HTMLInputElement
    event.preventDefault()
    if (isTouchPress(event)) {
      beginTouch(event)
      return
    }
    input.focus({ preventScroll: true })
    activePointerId = event.pointerId
    lastPointerValue = value
    beginHapticDrag()
    input.setPointerCapture(event.pointerId)
    updateFromPointer(input, event.clientX)
  }

  function handlePointerMove(event: PointerEvent) {
    moveTouch(event)
    if (event.pointerId !== activePointerId) return
    event.preventDefault()
    updateFromPointer(event.currentTarget as HTMLInputElement, event.clientX)
  }

  function finishPointer(event: PointerEvent) {
    endTouch(event)
    if (event.pointerId !== activePointerId) return

    const input = event.currentTarget as HTMLInputElement
    updateFromPointer(input, event.clientX)
    activePointerId = null
    lastPointerValue = null
    endHapticDrag()
    if (input.hasPointerCapture(event.pointerId)) input.releasePointerCapture(event.pointerId)
  }

  function cancelPointer(event: PointerEvent) {
    endTouch(event)
    if (event.pointerId === activePointerId) {
      activePointerId = null
      lastPointerValue = null
      endHapticDrag()
    }
  }

  onDestroy(() => {
    if (activePointerId !== null || touch?.sliding) endHapticDrag()
  })

  // Commit the typed value on change/blur so intermediate keystrokes aren't
  // clamped mid-entry; revert the box if the field is left empty/invalid.
  function handleNumberChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const next = Number(input.value)

    if (input.value.trim() === '' || !Number.isFinite(next)) {
      input.value = String(Math.round(value))
      return
    }

    const clamped = clampToStep(next)
    input.value = String(clamped)
    onChange(clamped)
  }
</script>

<div class="probability-slider" data-item-probability-control="">
  <div class="track-wrap" class:generous-hitbox={generousHitbox}>
    <div class="track"></div>
    <div class="fill" class:unset style={`width: ${pct}%`}></div>
    <div class="thumb" class:unset style={`left: ${pct}%`}></div>
    <input
      class="native"
      type="range"
      {min}
      {max}
      {step}
      value={value}
      aria-label={ariaLabel}
      aria-valuetext={unset ? 'Not set' : undefined}
      use:claimTouch={() => touch?.sliding ?? false}
      on:touchstart|passive={trackFinger}
      on:touchend={trackFinger}
      on:touchcancel={trackFinger}
      on:input={handleInput}
      on:pointerdown={handlePointerDown}
      on:pointermove={handlePointerMove}
      on:pointerup={finishPointer}
      on:pointercancel={cancelPointer}
    />
  </div>
  {#if editable}
    <label class="probability-input-wrap">
      <input
        class="probability-input"
        type="number"
        {min}
        {max}
        {step}
        value={Math.round(value)}
        aria-label={`${ariaLabel} percent`}
        on:change={handleNumberChange}
      />
      <span class="probability-suffix" aria-hidden="true">%</span>
    </label>
  {:else}
    <span class="probability-readout" class:unset-value={unset}>{unset ? 'Not set' : `${Math.round(value)}%`}</span>
  {/if}
</div>

<style>
  .unset { visibility: hidden; }
  .unset-value { min-width: 44px; white-space: nowrap; }
  .probability-slider {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
  }

  .track-wrap {
    position: relative;
    width: 96px;
    height: 16px;
    display: flex;
    align-items: center;
  }

  .track-wrap.generous-hitbox {
    height: 28px;
    margin-block: -6px;
  }

  .track {
    position: absolute;
    inset-inline: 0;
    height: 4px;
    border-radius: 999px;
    background: var(--line);
  }

  .fill {
    position: absolute;
    left: 0;
    height: 4px;
    border-radius: 999px;
    background: var(--accent);
    pointer-events: none;
  }

  .thumb {
    position: absolute;
    top: 50%;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--accent-strong);
    border: 1px solid var(--paper-strong);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
    transform: translate(-50%, -50%);
    pointer-events: none;
  }

  /* Transparent native input on top for interaction + accessibility. */
  .native {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    opacity: 0;
    cursor: pointer;
    touch-action: pan-y;
  }

  .probability-readout {
    width: var(--slider-readout-width, 32px);
    text-align: right;
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .probability-input-wrap {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    color: var(--muted);
    font-size: 12px;
  }

  .probability-input {
    width: 34px;
    padding: 1px 2px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--paper);
    color: inherit;
    font: inherit;
    text-align: right;
    font-variant-numeric: tabular-nums;
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .probability-input::-webkit-outer-spin-button,
  .probability-input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .probability-input:focus-visible {
    outline: none;
    border-color: var(--accent);
  }
</style>
