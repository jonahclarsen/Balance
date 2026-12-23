// Chrome on Android doesn't scroll while a selection handle is dragged, so a
// touch selection couldn't reach text past the visible part of the note
// (behind the keyboard, under the docked toolbar or off the screen). Scroll
// the note once the dragged end reaches a visible edge: slowly at first, then
// faster the further past the edge it is.

const MIN_SPEED = 70 // px per second
const MAX_SPEED = 600
const SPEED_PER_PX = 3
const RAMP_MS = 400

export function scrollParent(node: HTMLElement): HTMLElement | null {
  let scroller = node.parentElement
  while (scroller && scroller !== document.scrollingElement) {
    if (['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)
      && scroller.scrollHeight > scroller.clientHeight) return scroller
    scroller = scroller.parentElement
  }
  return document.scrollingElement as HTMLElement | null
}

function pointRect(node: Node, offset: number): DOMRect | null {
  const range = document.createRange()
  range.setStart(node, offset)
  const rect = range.getClientRects()[0]
  if (rect?.height) return rect
  const child = node.childNodes[offset] ?? node.childNodes[offset - 1] ?? node
  const element = child instanceof Element ? child : child.parentElement
  const box = element?.getBoundingClientRect()
  return box?.height ? box : null
}

// The part of the scroller the reader can see, excluding the keyboard, the
// phone header and note bar, and the sticky or docked formatting toolbar.
function visibleBounds(root: HTMLElement, scroller: HTMLElement) {
  const viewport = window.visualViewport
  const box = scroller === document.scrollingElement
    ? { top: 0, bottom: window.innerHeight }
    : scroller.getBoundingClientRect()
  let top = Math.max(box.top, viewport?.offsetTop ?? 0)
  let bottom = Math.min(box.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight))
  const noteDocument = root.closest('.note-document')
  if (scroller === document.scrollingElement) {
    for (const bar of document.querySelectorAll<HTMLElement>('.mobile-app-header, .notes-drawer')) {
      if (getComputedStyle(bar).position === 'sticky') top = Math.max(top, bar.getBoundingClientRect().bottom)
    }
  }
  for (const toolbar of document.querySelectorAll<HTMLElement>('[data-note-editor-toolbar]')) {
    const position = getComputedStyle(toolbar).position
    if (position === 'fixed') bottom = Math.min(bottom, toolbar.getBoundingClientRect().top)
    else if (position === 'sticky' && noteDocument?.contains(toolbar)) top = Math.max(top, toolbar.getBoundingClientRect().bottom)
  }
  return { top, bottom }
}

export function touchSelectionScroll(root: HTMLElement): () => void {
  let touch = false
  let wasRange = false
  let anchor: [Node | null, number] = [null, 0]
  let focus: [Node | null, number] = [null, 0]
  let scroller: HTMLElement | null = null
  let remaining = 0
  let speed = 0
  let pending = 0
  let startedAt = 0
  let lastFrameAt = 0
  let frame: number | null = null

  function stop() {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }

  function step(now: number) {
    frame = null
    if (!scroller) return
    const ramp = Math.min(1, (now - startedAt) / RAMP_MS)
    pending += Math.max(MIN_SPEED, speed * ramp) * Math.min(50, now - lastFrameAt) / 1000
    lastFrameAt = now
    // Scroll positions can round to whole pixels; carry the rest over.
    if (pending >= 1) {
      const distance = Math.min(Math.abs(remaining), pending)
      const before = scroller.scrollTop
      scroller.scrollTop += Math.sign(remaining) * distance / (scroller.currentCSSZoom || 1)
      // The end of the note, where scrollTop can no longer move.
      if (scroller.scrollTop === before) return
      remaining -= Math.sign(remaining) * distance
      pending = 0
    }
    if (Math.abs(remaining) >= 1) frame = requestAnimationFrame(step)
  }

  function onPointerDown(event: PointerEvent) {
    touch = event.pointerType !== 'mouse'
    stop()
  }

  function onSelectionChange() {
    const selection = document.getSelection()
    const anchorMoved = anchor[0] !== (selection?.anchorNode ?? null) || anchor[1] !== (selection?.anchorOffset ?? 0)
    const focusMoved = focus[0] !== (selection?.focusNode ?? null) || focus[1] !== (selection?.focusOffset ?? 0)
    anchor = [selection?.anchorNode ?? null, selection?.anchorOffset ?? 0]
    focus = [selection?.focusNode ?? null, selection?.focusOffset ?? 0]
    const extending = wasRange
    wasRange = Boolean(selection && !selection.isCollapsed)
    if (!touch || !wasRange || !focus[0] || !root.contains(focus[0])) {
      stop()
      return
    }
    // Only a dragged handle moves one end of an existing selection. A long
    // press creates one and Select all moves both ends; neither scrolls.
    if (!extending || anchorMoved === focusMoved) return
    const [node, offset] = focusMoved ? focus : anchor
    const rect = node && pointRect(node, offset)
    scroller = scrollParent(root)
    if (!rect || !scroller) return
    const { top, bottom } = visibleBounds(root, scroller)
    const past = rect.bottom > bottom ? rect.bottom - bottom : rect.top < top ? rect.top - top : 0
    if (!past) {
      stop()
      return
    }
    // Uncover the dragged line and a little of the next one to drag onto.
    remaining = Math.sign(past) * Math.min(Math.abs(past) + rect.height, bottom - top)
    speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.abs(past) * SPEED_PER_PX))
    if (frame === null) {
      pending = 0
      startedAt = lastFrameAt = performance.now()
      frame = requestAnimationFrame(step)
    }
  }

  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('selectionchange', onSelectionChange)
  return () => {
    stop()
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('selectionchange', onSelectionChange)
  }
}
