// Inline content <-> persisted HTML, and plain-text caret offsets.
//
// Export writes exactly the allowlisted vocabulary (<strong>, <em>, <u>, <s>, <code>,
// <br>, <a>, <img data-balance-image>, <time data-balance-time>) straight from the Lexical model — no
// DOM parsing per keystroke. Import turns sanitized inline HTML into nodes.
//
// Internal offsets count text characters and one per line break, image or
// time pill. Public NoteEditorCaret offsets count like `NoteItem.text`: zero
// per image and the label's length per time pill; translate at the adapter
// boundary so editing ranges can distinguish either side of an embed.

import {
  $createLineBreakNode,
  $isElementNode,
  $isLineBreakNode,
  $isTextNode,
  type ElementNode,
  type LexicalNode,
  type PointType,
  type TextNode,
} from 'lexical'
import { escapeHTML } from '../../planner'
import { imageHTML, type ImageLayout } from '../../imageMarkup'
import { audioHTML } from '../../audioMarkup'
import { noteTimeHTML, parseNoteTime } from '../../noteTimeMarkup'
import {
  $createNoteAudioNode,
  $createNoteImageNode,
  $createNoteLinkNode,
  $createNoteTextNode,
  $createNoteTimeNode,
  $isNoteAudioNode,
  $isNoteImageNode,
  $isNoteLinkNode,
  $isNoteTimeNode,
  ALLOWED_FORMATS,
  FORMAT_BOLD,
  FORMAT_CODE,
  FORMAT_ITALIC,
  FORMAT_STRIKETHROUGH,
  FORMAT_UNDERLINE,
  type NoteContentNode,
} from './nodes'

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export function $nodesFromInlineHTML(html: string): LexicalNode[] {
  if (!html) return []
  const template = document.createElement('template')
  template.innerHTML = html
  const nodes: LexicalNode[] = []
  const walk = (parent: Node, format: number, out: LexicalNode[]) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const parts = (child.textContent ?? '').split('\n')
        parts.forEach((part, index) => {
          if (index > 0) out.push($createLineBreakNode())
          if (part) out.push($createNoteTextNode(part).setFormat(format))
        })
        continue
      }
      if (!(child instanceof HTMLElement)) continue
      const tag = child.tagName
      if (tag === 'BR') out.push($createLineBreakNode())
      else if (tag === 'STRONG' || tag === 'B') walk(child, format | FORMAT_BOLD, out)
      else if (tag === 'EM' || tag === 'I') walk(child, format | FORMAT_ITALIC, out)
      else if (tag === 'U') walk(child, format | FORMAT_UNDERLINE, out)
      else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') walk(child, format | FORMAT_STRIKETHROUGH, out)
      else if (tag === 'CODE') walk(child, format | FORMAT_CODE, out)
      else if (tag === 'A' && child.getAttribute('href')) {
        const link = $createNoteLinkNode(child.getAttribute('href') ?? '')
        const inner: LexicalNode[] = []
        walk(child, format, inner)
        if (inner.length === 0) continue
        link.append(...inner)
        out.push(link)
      } else if (tag === 'IMG' && child.hasAttribute('data-balance-image')) {
        const layout = child.getAttribute('data-image-layout')
        out.push($createNoteImageNode(
          child.getAttribute('data-balance-image') ?? '',
          Number(child.getAttribute('width')) || 1,
          Number(child.getAttribute('height')) || 1,
          (layout === 'left' || layout === 'right' ? layout : 'inline') as ImageLayout,
        ))
      } else if (tag === 'TIME' && parseNoteTime(child)) {
        const time = parseNoteTime(child)!
        out.push($createNoteTimeNode(time.startMinutes, time.endMinutes))
      } else if (child.hasAttribute('data-balance-audio')) {
        out.push($createNoteAudioNode(child.getAttribute('data-balance-audio') ?? ''))
      } else walk(child, format, out)
    }
  }
  walk(template.content, 0, nodes)
  return nodes
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const MARKS: Array<[number, string]> = [[FORMAT_BOLD, 'strong'], [FORMAT_ITALIC, 'em'], [FORMAT_UNDERLINE, 'u'], [FORMAT_STRIKETHROUGH, 's'], [FORMAT_CODE, 'code']]

type Leaf = { node: LexicalNode; start: number; end: number }

// Serialize an element's inline children. `from`/`to` limit the output to a
// caret-offset range (used by copy); omit them for the whole content.
export function $serializeInline(element: ElementNode, from = 0, to = Number.POSITIVE_INFINITY): string {
  const state = { offset: 0 }
  return serializeChildren(element, state, from, to)
}

function serializeChildren(element: ElementNode, state: { offset: number }, from: number, to: number): string {
  let html = ''
  const open: string[] = []
  const closeAll = () => {
    while (open.length > 0) html += `</${open.pop()}>`
  }
  const setMarks = (format: number) => {
    const wanted = MARKS.filter(([flag]) => format & flag).map(([, tag]) => tag)
    // Keep the longest prefix of open marks that is still wanted.
    let keep = 0
    while (keep < open.length && wanted.includes(open[keep])) keep += 1
    while (open.length > keep) html += `</${open.pop()}>`
    for (const tag of wanted) {
      if (!open.includes(tag)) {
        html += `<${tag}>`
        open.push(tag)
      }
    }
  }

  for (const child of element.getChildren()) {
    if ($isTextNode(child)) {
      const text = child.getTextContent()
      const start = state.offset
      state.offset += text.length
      const sliceStart = Math.max(0, from - start)
      const sliceEnd = Math.min(text.length, to - start)
      if (sliceEnd <= sliceStart) continue
      const part = text.slice(sliceStart, sliceEnd)
      if (!part) continue
      setMarks(child.getFormat() & ALLOWED_FORMATS)
      html += escapeHTML(part)
    } else if ($isLineBreakNode(child)) {
      const start = state.offset
      state.offset += 1
      if (start >= from && start < to) {
        html += '<br>'
      }
    } else if ($isNoteImageNode(child)) {
      const start = state.offset++
      if (start >= from && start < to) {
        setMarks(0)
        html += imageHTML(child.__imageId, child.__width, child.__height, child.__layout)
      }
    } else if ($isNoteTimeNode(child)) {
      const start = state.offset++
      if (start >= from && start < to) {
        setMarks(0)
        const { startMinutes, endMinutes } = child.getRange()
        html += noteTimeHTML(startMinutes, endMinutes)
      }
    } else if ($isNoteAudioNode(child)) {
      const start = state.offset++
      if (start >= from && start < to) {
        setMarks(0)
        html += audioHTML(child.__audioId)
      }
    } else if ($isNoteLinkNode(child)) {
      const inner = serializeChildren(child, state, from, to)
      if (!inner) continue
      closeAll()
      const url = child.getURL()
      html += url.startsWith('balance://')
        ? `<a href="${escapeHTML(url)}">${inner}</a>`
        : `<a href="${escapeHTML(url)}" target="_blank" rel="noreferrer">${inner}</a>`
    } else if ($isElementNode(child)) {
      html += serializeChildren(child, state, from, to)
    }
  }
  closeAll()
  return html
}

// ---------------------------------------------------------------------------
// Leaves, text, offsets
// ---------------------------------------------------------------------------

// Inline leaves in document order with their caret-offset spans.
export function $inlineLeaves(content: ElementNode): Leaf[] {
  const leaves: Leaf[] = []
  let offset = 0
  const walk = (element: ElementNode) => {
    for (const child of element.getChildren()) {
      if ($isTextNode(child)) {
        const length = child.getTextContentSize()
        leaves.push({ node: child, start: offset, end: offset + length })
        offset += length
      } else if ($isLineBreakNode(child)) {
        leaves.push({ node: child, start: offset, end: offset + 1 })
        offset += 1
      } else if ($isElementNode(child)) walk(child)
      else {
        const length = $isEmbed(child) ? 1 : 0
        leaves.push({ node: child, start: offset, end: offset + length })
        offset += length
      }
    }
  }
  walk(content)
  return leaves
}

export function $caretLength(content: ElementNode): number {
  const leaves = $inlineLeaves(content)
  return leaves.length > 0 ? leaves[leaves.length - 1].end : 0
}

// `NoteItem.text`: text only; a line break contributes nothing.
export function $plainText(content: ElementNode): string {
  let text = ''
  const walk = (element: ElementNode) => {
    for (const child of element.getChildren()) {
      if ($isTextNode(child)) text += child.getTextContent()
      else if ($isElementNode(child)) walk(child)
    }
  }
  walk(content)
  return text
}

// Text aligned with internal caret offsets: "\n" per line break, U+FFFC per image.
export function $caretText(content: ElementNode): string {
  return $inlineLeaves(content).map(({ node, start, end }) =>
    $isTextNode(node) ? node.getTextContent() : $isLineBreakNode(node) ? '\n' : '\uFFFC'.repeat(end - start)).join('')
}

// Text with "\n" for line breaks (markdown triggers, slash queries).
export function $textWithBreaks(content: ElementNode): string {
  let text = ''
  const walk = (element: ElementNode) => {
    for (const child of element.getChildren()) {
      if ($isTextNode(child)) text += child.getTextContent()
      else if ($isLineBreakNode(child)) text += '\n'
      else if ($isElementNode(child)) walk(child)
    }
  }
  walk(content)
  return text
}

// Text before a caret offset ("\n" for line breaks, U+FFFC for images), so a
// slash query typed at the start of a block can be read ahead of its text.
export function $textBefore(content: ElementNode, offset: number): string {
  let text = ''
  for (const leaf of $inlineLeaves(content)) {
    if (leaf.start >= offset) break
    if ($isTextNode(leaf.node)) text += leaf.node.getTextContent().slice(0, offset - leaf.start)
    else if ($isLineBreakNode(leaf.node)) text += '\n'
    else if (leaf.end > leaf.start) text += '￼'
  }
  return text
}

// An image, audio chip or time pill: one caret character with no Lexical text.
export function $isEmbed(node: LexicalNode): boolean {
  return $isNoteImageNode(node) || $isNoteAudioNode(node) || $isNoteTimeNode(node)
}

export function $hasEmbed(content: ElementNode): boolean {
  let found = false
  const walk = (element: ElementNode) => {
    for (const child of element.getChildren()) {
      if (found) return
      if ($isEmbed(child)) found = true
      else if ($isElementNode(child)) walk(child)
    }
  }
  walk(content)
  return found
}

// Empty for Enter/Backspace purposes: no visible text, image, audio or time.
export function $isContentEmpty(content: ElementNode): boolean {
  return $plainText(content).trim() === '' && !$hasEmbed(content)
}

function isAncestorOrSelf(ancestor: LexicalNode, node: LexicalNode): boolean {
  let current: LexicalNode | null = node
  while (current) {
    if (current.is(ancestor)) return true
    current = current.getParent()
  }
  return false
}

// Caret offset of a Lexical point inside `content`.
export function $offsetOfPoint(content: NoteContentNode, point: PointType): number {
  const node = point.getNode()
  const leaves = $inlineLeaves(content)
  if (point.type === 'text') {
    const leaf = leaves.find((candidate) => candidate.node.is(node))
    return leaf ? leaf.start + Math.min(point.offset, leaf.end - leaf.start) : 0
  }
  // Element point: before child `offset` of `node` (or at its end).
  if (!$isElementNode(node)) {
    const leaf = leaves.find((candidate) => candidate.node.is(node))
    return leaf ? (point.offset > 0 ? leaf.end : leaf.start) : 0
  }
  const children = node.getChildren()
  const boundary = children[point.offset]
  if (!boundary) {
    // End of `node`: after its last leaf.
    let end = 0
    for (const leaf of leaves) if (isAncestorOrSelf(node, leaf.node)) end = leaf.end
    if (node.is(content)) return leaves.length > 0 ? leaves[leaves.length - 1].end : 0
    return end
  }
  const first = leaves.find((leaf) => isAncestorOrSelf(boundary, leaf.node))
  if (first) return first.start
  // Boundary without leaves (empty inline element): sum of leaves before it.
  let before = 0
  for (const leaf of leaves) {
    if (leaf.node.isBefore(boundary)) before = leaf.end
  }
  return before
}

export type PointSpec = { key: string; offset: number; type: 'text' | 'element' }

// Public width of an embed leaf: images count nothing, time pills their label.
function publicWidth(node: LexicalNode): number {
  return $isNoteTimeNode(node) ? node.label().length : 0
}

export function $publicOffset(content: NoteContentNode, offset: number): number {
  let shift = 0
  for (const leaf of $inlineLeaves(content)) {
    if (leaf.end > offset) break
    if ($isEmbed(leaf.node)) shift += publicWidth(leaf.node) - 1
  }
  return offset + shift
}

export function $internalOffset(content: NoteContentNode, offset: number): number {
  let shift = 0
  for (const leaf of $inlineLeaves(content)) {
    if (!$isEmbed(leaf.node)) continue
    const publicStart = leaf.start + shift
    if (publicStart > offset) break
    const width = publicWidth(leaf.node)
    // Inside a pill's label: snap to its nearer side.
    if (offset < publicStart + width) return offset - publicStart < width / 2 ? leaf.start : leaf.end
    // A public offset at an image lies after it.
    shift += width - 1
  }
  return Math.min($caretLength(content), offset - shift)
}

// Resolve a caret offset to a Lexical point, preferring text positions.
export function $pointAtOffset(content: NoteContentNode, target: number): PointSpec {
  const leaves = $inlineLeaves(content)
  let fallback: PointSpec | null = null
  for (const leaf of leaves) {
    if ($isTextNode(leaf.node)) {
      if (target >= leaf.start && target <= leaf.end) {
        // At a boundary between two text leaves prefer the earlier one, unless
        // it is inside a link and the next one is not (typing continues plain).
        return { key: leaf.node.getKey(), offset: target - leaf.start, type: 'text' }
      }
    } else if (target <= leaf.start) {
      const parent = leaf.node.getParentOrThrow()
      fallback = fallback ?? { key: parent.getKey(), offset: leaf.node.getIndexWithinParent(), type: 'element' }
      if (target === leaf.start) return fallback
    }
  }
  if (fallback) return fallback
  const last = leaves[leaves.length - 1]
  if (last && $isTextNode(last.node)) return { key: last.node.getKey(), offset: (last.node as TextNode).getTextContentSize(), type: 'text' }
  return { key: content.getKey(), offset: content.getChildrenSize(), type: 'element' }
}

// Remove the first `count` caret characters (markdown markers) from content.
export function $removeLeadingCharacters(content: NoteContentNode, count: number) {
  let remaining = count
  for (const leaf of $inlineLeaves(content)) {
    if (remaining <= 0) break
    const node = leaf.node
    if ($isTextNode(node)) {
      const length = node.getTextContentSize()
      if (length <= remaining) {
        remaining -= length
        node.remove()
      } else {
        node.spliceText(0, remaining, '', false)
        remaining = 0
      }
    } else if ($isLineBreakNode(node)) {
      remaining -= 1
      node.remove()
    }
  }
}
