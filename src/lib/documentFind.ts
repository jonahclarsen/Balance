import { writable } from 'svelte/store'

type TextPiece = { node: Text; start: number; end: number }

// The query find is showing. Surfaces that abbreviate text use it to show the
// whole thing while it matches, so the match is really there to highlight.
export const activeFindQuery = writable('')

// Collapsed children stay searchable: a surface renders them hidden inside an
// element marked data-find-collapsed="<collapsed item id>", and find shows a
// match there by adding those ids here. Surfaces treat a revealed id as
// expanded without saving it, so closing find folds them again, unless the
// user moved into one (then the surface expands it for real).
export const findRevealedIds = writable<ReadonlySet<string>>(new Set())

const collapsedAttribute = 'data-find-collapsed'

export function isCollapsedFindRange(range: Range) {
  return !range.getClientRects().length && Boolean(range.startContainer.parentElement?.closest(`[${collapsedAttribute}]`))
}

export function revealFindRange(range: Range) {
  const ids: string[] = []
  for (
    let element = range.startContainer.parentElement?.closest<HTMLElement>(`[${collapsedAttribute}]`);
    element;
    element = element.parentElement?.closest<HTMLElement>(`[${collapsedAttribute}]`)
  ) {
    const id = element.getAttribute(collapsedAttribute)
    if (id) ids.push(id)
  }
  if (!ids.length) return false
  findRevealedIds.update((revealed) => new Set([...revealed, ...ids]))
  return true
}

// Collapsing a revealed item has to undo the reveal, since its saved state is
// already collapsed.
export function forgetFindReveal(id: string) {
  findRevealedIds.update((revealed) => {
    if (!revealed.has(id)) return revealed
    const next = new Set(revealed)
    next.delete(id)
    return next
  })
}

// Every highlighted range slows painting on older WebKit, and nobody steps
// through more than this many matches.
export const maxFindMatches = 1000

// Keep offsets in the original UTF-16 text: lowercasing can change its length
// (for example, İ becomes i + a combining dot).
export function normalizeFindText(value: string) {
  let text = ''
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  for (const character of value) {
    const end = offset + character.length
    const normalized = /\s/u.test(character) ? ' ' : character.toLowerCase()
    if (normalized === ' ' && text.endsWith(' ')) {
      ends[ends.length - 1] = end
    } else {
      text += normalized
      for (let index = 0; index < normalized.length; index += 1) {
        starts.push(offset)
        ends.push(end)
      }
    }
    offset = end
  }
  return { text, starts, ends }
}

export function findTextIncludes(text: string, query: string) {
  const needle = normalizeFindText(query).text.trim()
  return Boolean(needle) && normalizeFindText(text).text.includes(needle)
}

// The lines of a multi-line text to show while a query matches it: the first
// few, then each line a match touches, with an ellipsis line for each gap.
export function findExcerpt(text: string, query: string, { leadingLines = 2, matchedLines = 5 } = {}) {
  const needle = normalizeFindText(query).text.trim()
  if (!needle) return undefined
  const { text: haystack, starts, ends } = normalizeFindText(text)
  const lines = text.split('\n')
  const lineStarts = [0]
  for (const line of lines.slice(0, -1)) lineStarts.push(lineStarts.at(-1)! + line.length + 1)
  const lineAt = (offset: number) => lineStarts.findLastIndex((start) => start <= offset)
  const shown = new Set<number>()
  for (let line = 0; line < Math.min(leadingLines, lines.length); line += 1) shown.add(line)
  let matched = false
  let extra = 0
  for (let index = haystack.indexOf(needle); index !== -1 && extra < matchedLines; index = haystack.indexOf(needle, index + 1)) {
    matched = true
    const last = lineAt(ends[index + needle.length - 1] - 1)
    for (let line = lineAt(starts[index]); line <= last && extra < matchedLines; line += 1) {
      if (shown.has(line)) continue
      shown.add(line)
      extra += 1
    }
  }
  if (!matched) return undefined
  const excerpt: string[] = []
  let next = 0
  for (const line of [...shown].sort((a, b) => a - b)) {
    if (line > next) excerpt.push('…')
    excerpt.push(lines[line])
    next = line + 1
  }
  if (next < lines.length) excerpt.push('…')
  return excerpt.join('\n')
}

// WebKit reports truncated text at its ellipsis, not where it would really sit.
function untruncatedRect(range: Range, element: HTMLElement) {
  const previous = element.style.textOverflow
  element.style.textOverflow = 'clip'
  const rect = range.getBoundingClientRect()
  element.style.textOverflow = previous
  return rect
}

// Text past an ellipsis or a clipping edge can't be seen and, unlike a scroller's
// contents, can't be scrolled to, so it isn't on the page as far as find goes.
function isClippedAway(range: Range, root: HTMLElement) {
  let checkX = true
  let checkY = true
  for (let element = range.startContainer.parentElement; element && element !== root && (checkX || checkY); element = element.parentElement) {
    const style = getComputedStyle(element)
    if (checkX && /hidden|clip/.test(style.overflowX)) {
      const bounds = element.getBoundingClientRect()
      const truncated = style.textOverflow === 'ellipsis' && element.scrollWidth > element.clientWidth
      const rect = truncated ? untruncatedRect(range, element) : range.getBoundingClientRect()
      const ellipsisWidth = truncated ? parseFloat(style.fontSize) * (element.currentCSSZoom || 1) : 0
      if (rect.left >= bounds.right - ellipsisWidth || rect.right <= bounds.left) return true
    }
    if (checkY && /hidden|clip/.test(style.overflowY)) {
      const rect = range.getBoundingClientRect()
      const bounds = element.getBoundingClientRect()
      if (rect.top >= bounds.bottom || rect.bottom <= bounds.top) return true
    }
    if (/auto|scroll|overlay/.test(style.overflowX)) checkX = false
    if (/auto|scroll|overlay/.test(style.overflowY)) checkY = false
  }
  return false
}

export function findTextRanges(root: HTMLElement, query: string): Range[] {
  const needle = normalizeFindText(query).text.trim()
  if (!needle) return []
  const ranges: Range[] = []
  let text = ''
  let pieces: TextPiece[] = []
  // Collapsed text has no boxes to check; it shows once find reveals it.
  let collapsedRun = false

  function flush() {
    if (ranges.length >= maxFindMatches) {
      text = ''
      pieces = []
      collapsedRun = false
      return
    }
    const normalized = normalizeFindText(text)
    let pieceIndex = 0
    let previousEnd = -1
    for (let index = normalized.text.indexOf(needle); index !== -1; index = normalized.text.indexOf(needle, index + needle.length)) {
      const start = normalized.starts[index]!
      const end = normalized.ends[index + needle.length - 1]!
      // A case expansion must not produce duplicate ranges for one character.
      if (start < previousEnd) continue
      while (pieces[pieceIndex] && pieces[pieceIndex]!.end <= start) pieceIndex += 1
      const startPiece = pieces[pieceIndex]
      while (pieces[pieceIndex] && pieces[pieceIndex]!.end < end) pieceIndex += 1
      const endPiece = pieces[pieceIndex]
      if (!startPiece || !endPiece || start < startPiece.start || end <= endPiece.start) continue
      const range = document.createRange()
      range.setStart(startPiece.node, start - startPiece.start)
      range.setEnd(endPiece.node, end - endPiece.start)
      if (collapsedRun || (range.getClientRects().length && !isClippedAway(range, root))) ranges.push(range)
      if (ranges.length >= maxFindMatches) break
      previousEnd = end
    }
    text = ''
    pieces = []
    collapsedRun = false
  }

  function visit(node: Node, collapsed: boolean) {
    if (node instanceof Text) {
      if (collapsed) collapsedRun = true
      const start = text.length
      text += node.data
      pieces.push({ node, start, end: text.length })
      return
    }
    if (!(node instanceof HTMLElement)) return
    const folded = node.hasAttribute(collapsedAttribute)
    if (!folded && node.matches('script, style, noscript, input, textarea, select, [hidden], [aria-hidden="true"], [inert]')) {
      flush()
      return
    }
    const style = getComputedStyle(node)
    if (!folded && (style.display === 'none' || style.visibility !== 'visible' || style.contentVisibility === 'hidden')) {
      flush()
      return
    }
    if (node.tagName === 'BR') {
      text += '\n'
      return
    }
    // Inline formatting belongs to the same phrase; separate paragraphs,
    // controls and task rows must never be accidentally concatenated.
    const boundary = style.display !== 'inline' && style.display !== 'contents'
    if (boundary) flush()
    for (const child of node.childNodes) visit(child, collapsed || folded)
    if (boundary) flush()
  }

  visit(root, false)
  flush()
  return ranges
}

// A collapsed match has no box of its own; the row folding it stands in.
function findRangeRect(range: Range) {
  if (range.getClientRects().length) return range.getBoundingClientRect()
  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    if (element.getClientRects().length) return element.getBoundingClientRect()
  }
  return range.getBoundingClientRect()
}

// Like browser find, start from what is on screen instead of jumping to the top.
export function firstVisibleFindIndex(ranges: readonly Range[]) {
  if (!ranges.length) return -1
  const index = ranges.findIndex((range) => findRangeRect(range).bottom > 0)
  return index === -1 ? 0 : index
}

export function scrollFindRangeIntoView(range: Range) {
  const element = range.startContainer.parentElement
  if (!element) return
  // Scroll the range, not the editor: a note can be much taller than its viewport.
  // Matches already in view stay put, so stepping through them does not jump.
  for (let container: HTMLElement | null = element; container; container = container.parentElement) {
    const style = getComputedStyle(container)
    const rect = range.getBoundingClientRect()
    const bounds = container.getBoundingClientRect()
    const zoom = container.currentCSSZoom || 1
    if (/(auto|scroll|overlay)/.test(style.overflowY) && container.scrollHeight > container.clientHeight
      && (rect.top < bounds.top || rect.bottom > bounds.bottom)) {
      container.scrollTop += (rect.top - bounds.top - (bounds.height - rect.height) / 2) / zoom
    }
    if (/(auto|scroll|overlay)/.test(style.overflowX) && container.scrollWidth > container.clientWidth
      && (rect.left < bounds.left || rect.right > bounds.right)) {
      container.scrollLeft += (rect.left - bounds.left - (bounds.width - rect.width) / 2) / zoom
    }
  }
  const rect = range.getBoundingClientRect()
  if (rect.top < 0 || rect.bottom > window.innerHeight) {
    window.scrollBy({ top: rect.top - (window.innerHeight - rect.height) / 2, behavior: 'instant' })
  }
}
