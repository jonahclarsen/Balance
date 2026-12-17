// How far inside the next row's edges a repeated tap must land, in viewport
// pixels, so it reliably hits that row rather than its border.
export const nextTapDeadZone = 16

// Tapping a list row scrolls it toward the top. Stop that scroll (a viewport
// pixel delta) early once the row after it reaches the same tap point, so the
// list can be tapped through without moving the finger. A row too short for
// the dead zone on both sides stops centered on the tap instead. It never
// scrolls past the top, which would hide the tapped row.
export function limitScrollForNextTap(
  scrollDelta: number,
  next: { top: number; bottom: number },
  tapY: number,
  deadZone = nextTapDeadZone,
): number {
  const limit = next.bottom - next.top < deadZone * 2
    ? (next.top + next.bottom) / 2 - tapY
    : next.bottom - deadZone - tapY
  return Math.min(scrollDelta, limit)
}
