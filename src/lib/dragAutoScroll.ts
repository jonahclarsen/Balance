import { stickyRowVisibleBottom } from './stickyParentRows'

const AUTO_SCROLL_EDGE = 56
const AUTO_SCROLL_MAX_SPEED = 810 // Pixels per second, independent of refresh rate.
const AUTO_SCROLL_CURVE = 2
const AUTO_SCROLL_RAMP = 0.08 // Seconds to reach ~63% of target velocity.

/**
 * Scroll the drag source's nearest scroll container while the pointer rests
 * near its top or bottom edge, easing in and speeding up toward the edge.
 * The top edge is the bottom of whatever covers the container there (the
 * mobile header and pinned parent rows), so scrolling starts just below that
 * and reaches full speed a little way inside it.
 */
export function dragAutoScroll(onScroll: () => void) {
  let pointer: { x: number; y: number } | null = null
  let container: HTMLElement | null = null
  let frame: number | null = null
  let time: number | null = null
  let velocity = 0
  let bottomInset = 0

  function schedule() {
    if (frame !== null) return
    time ??= performance.now()
    frame = requestAnimationFrame(step)
  }

  function step(now: number) {
    frame = null
    if (!pointer || !container) return
    const bounds = scrollBounds(container)
    const targetSpeed = autoScrollTargetSpeed(pointer.y, bounds.top, coveredTop(container, bounds.top), bounds.bottom - bottomInset)
    if (targetSpeed === 0) {
      velocity = 0
      time = null
      return
    }
    // Clamp long frames so resuming a backgrounded window cannot jump the list.
    const elapsed = Math.max(0, Math.min((now - (time ?? now)) / 1000, 0.05))
    time = now
    if (Math.sign(velocity) !== Math.sign(targetSpeed)) velocity = 0
    velocity += (targetSpeed - velocity) * (1 - Math.exp(-elapsed / AUTO_SCROLL_RAMP))
    const previousScrollTop = container.scrollTop
    container.scrollBy({ top: velocity * elapsed, left: 0, behavior: 'instant' })
    if (container.scrollTop !== previousScrollTop) onScroll()
    schedule()
  }

  return {
    start(source: HTMLElement, x: number, y: number) {
      container = nearestScrollContainer(source)
      bottomInset = safeAreaBottom()
      pointer = { x, y }
    },
    move(x: number, y: number) {
      if (!container) return
      pointer = { x, y }
      schedule()
    },
    stop() {
      time = null
      velocity = 0
      pointer = null
      container = null
      if (frame === null) return
      cancelAnimationFrame(frame)
      frame = null
    },
  }
}

function autoScrollTargetSpeed(clientY: number, top: number, cover: number, bottom: number) {
  const edge = Math.min(AUTO_SCROLL_EDGE, (bottom - top) / 2)
  if (edge <= 0) return 0
  // Below a cover, start a little under its edge and peak a little inside it.
  const upStart = cover > top + 1 ? Math.min(cover + edge / 2, (top + bottom) / 2) : top + edge
  const upFull = cover > top + 1 ? Math.max(top, cover - edge / 2) : top
  if (clientY < upStart) return -AUTO_SCROLL_MAX_SPEED * rampFraction(upStart - clientY, upStart - upFull)
  if (clientY > bottom - edge) return AUTO_SCROLL_MAX_SPEED * rampFraction(clientY - (bottom - edge), edge)
  return 0
}

function rampFraction(depth: number, span: number) {
  return Math.min(1, depth / Math.max(1, span)) ** AUTO_SCROLL_CURVE
}

// The lowest bottom edge of the header and pinned parent rows covering the
// top of the scroll container.
function coveredTop(scrollContainer: HTMLElement, top: number) {
  const root = scrollContainer === document.scrollingElement ? document : scrollContainer
  let cover = top
  const header = document.querySelector('.mobile-app-header')
  if (header) {
    const rect = header.getBoundingClientRect()
    if (rect.height > 0 && rect.top <= top + 1) cover = Math.max(cover, rect.bottom)
  }
  for (const row of root.querySelectorAll('.sticky-parent')) {
    const shell = row.parentElement
    if (!shell) continue
    const rowRect = row.getBoundingClientRect()
    // A pinned row has slid below its own place in the list.
    if (rowRect.top <= shell.getBoundingClientRect().top + 0.5) continue
    const visibleBottom = stickyRowVisibleBottom(row)
    if (visibleBottom > cover && rowRect.top < cover + 1) cover = visibleBottom
  }
  return cover
}

// Phones keep system gestures in the bottom safe area, where a drag cannot rest.
function safeAreaBottom() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom, 0px)'
  document.body.append(probe)
  const inset = probe.getBoundingClientRect().height
  probe.remove()
  return inset
}

function nearestScrollContainer(start: HTMLElement) {
  let candidate = start.parentElement
  while (candidate && candidate !== document.body && candidate !== document.documentElement) {
    const overflowY = getComputedStyle(candidate).overflowY
    if (/(auto|scroll|overlay)/.test(overflowY) && candidate.scrollHeight > candidate.clientHeight) return candidate
    candidate = candidate.parentElement
  }
  // Root overflow can be propagated from body to the viewport. In that case
  // body reports `overflow-y: auto`, but changing body.scrollTop does nothing;
  // scroll the browser's actual root scroller instead.
  return document.scrollingElement as HTMLElement | null
}

function scrollBounds(scrollContainer: HTMLElement) {
  if (scrollContainer === document.scrollingElement) {
    return { top: 0, bottom: window.visualViewport?.height ?? window.innerHeight }
  }
  const rect = scrollContainer.getBoundingClientRect()
  return {
    top: Math.max(0, rect.top),
    bottom: Math.min(window.visualViewport?.height ?? window.innerHeight, rect.bottom),
  }
}
