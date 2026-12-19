// Controls inside a scrolling page must tell a drag from a scroll that happens
// to start on them. A mouse press is always deliberate; a finger has to show
// its intent first, by holding still or by moving along the control.

const HOLD_MS = 250
const HOLD_SLOP = 8
const SCROLL_SETTLE_MS = 150

let lastScrollAt = -Infinity
if (typeof document !== 'undefined') {
  document.addEventListener('scroll', () => (lastScrollAt = performance.now()), { capture: true, passive: true })
}

export function isTouchPress(event: PointerEvent): boolean {
  return event.pointerType === 'touch' || event.pointerType === 'pen'
}

/** Whether this touch landed on a page still moving, so it is stopping the scroll. */
export function touchStopsScroll(): boolean {
  return performance.now() - lastScrollAt < SCROLL_SETTLE_MS
}

/**
 * Call `onHold` once the pressed finger has rested for a moment. Moving or
 * lifting it sooner leaves the gesture to the page. The control needs a
 * touch-action that allows scrolling, and `claimTouch` to keep the page still
 * after the hold. Returns a function that abandons the wait.
 */
export function waitForTouchHold(event: PointerEvent, onHold: (clientX: number, clientY: number) => void): () => void {
  if (!event.isPrimary || touchStopsScroll()) return () => {}
  const { pointerId, clientX: startX, clientY: startY } = event
  let x = startX
  let y = startY

  const timer = setTimeout(() => {
    stop()
    onHold(x, y)
  }, HOLD_MS)

  function move(next: PointerEvent) {
    if (next.pointerId !== pointerId) return
    x = next.clientX
    y = next.clientY
    if (Math.hypot(x - startX, y - startY) > HOLD_SLOP) stop()
  }

  function end(next: PointerEvent) {
    if (next.pointerId === pointerId) stop()
  }

  function stop() {
    clearTimeout(timer)
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', end, true)
    window.removeEventListener('pointercancel', end, true)
  }

  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', end, true)
  window.addEventListener('pointercancel', end, true)
  return stop
}

/**
 * Stop the page from scrolling under a finger while `claimed()` is true. The
 * browser only honours a touchmove listener that was there when the touch
 * began, so this stays attached rather than being added once a drag starts.
 */
export function claimTouch(node: HTMLElement, claimed: () => boolean) {
  function touchmove(event: TouchEvent) {
    if (claimed() && event.cancelable) event.preventDefault()
  }
  node.addEventListener('touchmove', touchmove, { passive: false })
  return { destroy: () => node.removeEventListener('touchmove', touchmove) }
}
