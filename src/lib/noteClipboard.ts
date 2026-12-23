import { imageClipboardHTML } from './imageService'
import { escapeHTML, htmlToPlainText, linkifyExternalURLs, sanitizeInlineHTML } from './planner'
import { parseTaskClipboardAsNoteBlocks } from './taskClipboard'
import type { NoteItemKind } from './types'

export type NoteClipboardBlock = {
  kind: NoteItemKind
  depth: number
  html: string
  text: string
  done: boolean
  number: number
}

type NoteClipboardNode = NoteClipboardBlock & {
  children: NoteClipboardNode[]
}

export type ParsedNoteClipboardItem = {
  kind: NoteItemKind
  html: string
  text: string
  done: boolean
  children: ParsedNoteClipboardItem[]
}

export function noteClipboardPlainText(blocks: NoteClipboardBlock[]): string {
  if (blocks.length === 0) return ''

  const baseDepth = Math.min(...blocks.map((block) => block.depth))
  return blocks.map((block) => {
    const indent = '  '.repeat(Math.max(0, block.depth - baseDepth))
    const marker = plainTextMarker(block)
    const continuationIndent = `${indent}${' '.repeat(marker.length)}`
    const text = block.text.replace(/\r?\n/g, `\n${continuationIndent}`)
    return `${indent}${marker}${text}`
  }).join('\n')
}

export function noteClipboardHTML(blocks: NoteClipboardBlock[]): string {
  return imageClipboardHTML(renderNodes(buildForest(blocks)))
}

export function parseNoteClipboardHTML(html: string): ParsedNoteClipboardItem[] {
  if (!html.trim() || typeof DOMParser === 'undefined') return []

  const document = new DOMParser().parseFromString(html, 'text/html')
  return parseClipboardContainer(document.body)
}

export function parseNoteChecklistClipboard(plainText: string, html: string): ParsedNoteClipboardItem[] {
  const htmlItems = parseNoteClipboardHTML(html)
  const flattenedHTMLItems = flattenParsedItems(htmlItems)
  if (flattenedHTMLItems.length >= 2 && flattenedHTMLItems.every((item) => item.kind === 'checklist')) {
    return htmlItems
  }
  // Plain checkbox markers must not replace a mixed rich document and lose
  // its headings, images or formatting.
  if (html.trim()) return []

  return /^\s*[☐☑](?:\s|$)/m.test(plainText) ? parsePlainTextList(plainText) : []
}

const LIST_ROW = /^(\s*)(?:([☐☑])(?:\s+|$)|[-*+•]\s+\[([ xX])\]\s+|([-*+•])\s+|\d+[.)]\s+)(.*)$/

// Plain text holding a list of two or more rows (Markdown, or a copy that lost
// its formatting) as the blocks its markers stand for. Lines around the list
// stay paragraphs, headings or quotes, and a line indented under a row
// continues it. Empty for anything else, and for code, whose characters matter.
export function parsePlainTextList(plainText: string): ParsedNoteClipboardItem[] {
  const lines = plainText.replace(/\s+$/, '').split(/\r?\n/)
  if (lines.some((line) => /^\s*```/.test(line)) || lines.filter((line) => LIST_ROW.test(line)).length < 2) return []

  const roots: ParsedNoteClipboardItem[] = []
  let stack: { depth: number; item: ParsedNoteClipboardItem }[] = []
  const block = (kind: NoteItemKind, text: string, done = false): ParsedNoteClipboardItem =>
    ({ kind, html: linkifyExternalURLs(escapeHTML(text)), text, done, children: [] })

  for (const [index, line] of lines.entries()) {
    const row = LIST_ROW.exec(line)
    if (row) {
      const [, indent, box, mark, bullet, text] = row
      const depth = indentationWidth(indent!)
      const kind = box || mark !== undefined ? 'checklist' : bullet ? 'bullet' : 'numbered'
      const item = block(kind, text!, box === '☑' || mark?.toLowerCase() === 'x')
      while (stack.length > 0 && stack[stack.length - 1]!.depth >= depth) stack.pop()
      ;(stack.at(-1)?.item.children ?? roots).push(item)
      stack.push({ depth, item })
      continue
    }
    const current = stack.at(-1)?.item
    if (!line.trim()) {
      // Blank lines only space out the rows of a loose list.
      const next = lines.slice(index + 1).find((later) => later.trim())
      if (current && next && (LIST_ROW.test(next) || /^\s/.test(next))) continue
      stack = []
      roots.push(block('paragraph', ''))
      continue
    }
    if (current && /^\s/.test(line)) {
      const continuation = line.trim()
      current.html += `<br>${linkifyExternalURLs(escapeHTML(continuation))}`
      current.text += `\n${continuation}`
      continue
    }
    stack = []
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    const quote = /^>\s+(.*)$/.exec(line)
    roots.push(heading ? block('heading', heading[1]!) : quote ? block('quote', quote[1]!) : block('paragraph', line))
  }
  return roots
}

// The one entry point for turning a clipboard payload into note blocks: Balance
// task blocks first, then checklists, then plain lines, then block-structured
// HTML (Apple Notes, Notesnook, web pages). Empty when nothing structured was
// pasted, so callers can fall back to inline insertion.
export function parseNoteBlocksFromClipboard(plainText: string, html: string): ParsedNoteClipboardItem[] {
  let items = parseTaskClipboardAsNoteBlocks(plainText) ?? parseNoteChecklistClipboard(plainText, html)
  if (items.length === 0 && !html.trim()) items = parseNotePlainTextClipboard(plainText)
  if (items.length === 0 && html.trim()) {
    const htmlItems = parseNoteClipboardHTML(html)
    const flattened = flattenParsedItems(htmlItems)
    if (flattened.length >= 2 || flattened[0]?.kind !== 'paragraph') items = htmlItems
  }
  return items
}

export function parseNotePlainTextClipboard(plainText: string): ParsedNoteClipboardItem[] {
  const lines = plainText.split(/\r?\n/)
  if (lines.length < 2) return []
  return lines.map((text) => ({
    kind: 'paragraph',
    html: linkifyExternalURLs(escapeHTML(text)),
    text,
    done: false,
    children: [],
  }))
}

function flattenParsedItems(items: ParsedNoteClipboardItem[]): ParsedNoteClipboardItem[] {
  return items.flatMap((item) => [item, ...flattenParsedItems(item.children)])
}

function indentationWidth(indentation: string) {
  return Array.from(indentation).reduce((width, character) => width + (character === '\t' ? 2 : 1), 0)
}

function clipboardInlineContent(element: Element, trimBlockBreak = false): string {
  const span = element.ownerDocument.createElement('span')
  const content = linkifyExternalURLs(element.innerHTML)
  span.innerHTML = trimBlockBreak ? content.replace(/(?:<br>)+$/, '') : content
  if (element.hasAttribute('style')) span.setAttribute('style', element.getAttribute('style')!)
  return sanitizeInlineHTML(span.outerHTML)
}

function parseClipboardContainer(container: Element): ParsedNoteClipboardItem[] {
  const items: ParsedNoteClipboardItem[] = []
  const inline = container.ownerDocument.createElement('span')
  const append = (element: Element, kind: NoteItemKind = 'paragraph') => {
    const html = clipboardInlineContent(element)
    items.push({ kind, html, text: htmlToPlainText(html), done: false, children: [] })
  }
  const flush = () => {
    if (inline.textContent?.trim() || inline.querySelector('img,br')) append(inline)
    inline.replaceChildren()
  }
  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType !== Node.ELEMENT_NODE) { inline.append(node.cloneNode(true)); continue }
    const element = node as Element
    if (element.matches('meta, style, script, link')) continue
    if (element.matches('ul,ol')) { flush(); items.push(...parseClipboardList(element)); continue }
    if (element.matches('div,section,article') && element.querySelector('p,div,ul,ol,h1,h2,h3,h4,h5,h6,blockquote')) {
      flush(); items.push(...parseClipboardContainer(element)); continue
    }
    if (element.matches('p,div,blockquote,h1,h2,h3,h4,h5,h6')) {
      flush()
      append(element, element.matches('h1,h2,h3,h4,h5,h6') ? 'heading' : element.matches('blockquote') ? 'quote' : 'paragraph')
    } else inline.append(element.cloneNode(true))
  }
  flush()
  return items
}

function parseClipboardList(list: Element): ParsedNoteClipboardItem[] {
  return Array.from(list.children)
    .filter((element) => element.matches('li'))
    .map((element) => {
      const nestedLists = Array.from(element.children).filter((child) => child.matches('ul, ol'))
      const inline = element.cloneNode(true) as HTMLElement
      Array.from(inline.children).filter((child) => child.matches('ul, ol')).forEach((child) => child.remove())

      let kind: NoteItemKind = list.matches('ol') ? 'numbered' : 'bullet'
      let done = false
      if (list.matches('ul.checklist, ul[data-type="taskList"]') || element.matches('[data-type="taskItem"]')) {
        kind = 'checklist'
        done = element.classList.contains('checked') || element.getAttribute('data-checked') === 'true'
        inline.querySelectorAll('input[type="checkbox"]').forEach((node) => node.remove())
      } else if (list.matches('ul')) {
        const walker = document.createTreeWalker(inline, NodeFilter.SHOW_TEXT)
        const firstText = walker.nextNode() as Text | null
        const checkbox = firstText?.data.match(/^([☐☑])\s*/)
        if (firstText && checkbox) {
          kind = 'checklist'
          done = checkbox[1] === '☑'
          firstText.data = firstText.data.slice(checkbox[0].length)
        }
      }

      // Notesnook wraps list-item text in paragraphs; their trailing block
      // break is structural, not a soft line break within the list item.
      const html = clipboardInlineContent(inline, true)
      return {
        kind,
        html,
        text: htmlToPlainText(html),
        done,
        children: nestedLists.flatMap(parseClipboardList),
      }
    })
}

function plainTextMarker(block: NoteClipboardBlock): string {
  if (block.kind === 'quote') return '> '
  if (block.kind === 'bullet') return '- '
  if (block.kind === 'numbered') return `${block.number}. `
  if (block.kind === 'checklist') return `${block.done ? '☑' : '☐'} `
  return ''
}

function buildForest(blocks: NoteClipboardBlock[]): NoteClipboardNode[] {
  const forest: NoteClipboardNode[] = []
  const stack: NoteClipboardNode[] = []

  for (const block of blocks) {
    const node: NoteClipboardNode = { ...block, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].depth >= block.depth) stack.pop()

    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else forest.push(node)
    stack.push(node)
  }

  return forest
}

function renderNodes(nodes: NoteClipboardNode[]): string {
  let result = ''
  let index = 0

  while (index < nodes.length) {
    const node = nodes[index]
    const listTag = htmlListTag(node.kind)
    if (listTag) {
      const listNodes: NoteClipboardNode[] = []
      while (index < nodes.length && htmlListTag(nodes[index].kind) === listTag) {
        listNodes.push(nodes[index])
        index += 1
      }
      result += `<${listTag}>${listNodes.map(renderListItem).join('')}</${listTag}>`
      continue
    }

    const tag = node.kind === 'heading' ? 'h1' : node.kind === 'quote' ? 'blockquote' : 'p'
    result += `<${tag}>${clipboardInlineHTML(node.html) || '<br>'}</${tag}>`
    if (node.children.length > 0) result += renderNodes(node.children)
    index += 1
  }

  return result
}

function renderListItem(node: NoteClipboardNode): string {
  const checkbox = node.kind === 'checklist' ? `${node.done ? '☑' : '☐'} ` : ''
  const children = node.children.length > 0 ? renderNodes(node.children) : ''
  return `<li>${checkbox}${clipboardInlineHTML(node.html)}${children}</li>`
}

function clipboardInlineHTML(html: string): string {
  // Notion represents soft line breaks as literal newlines in its HTML
  // clipboard flavor and drops <br> elements when importing external HTML.
  return html.replace(/<br>/g, '\n')
}

function htmlListTag(kind: NoteItemKind): 'ul' | 'ol' | null {
  if (kind === 'numbered') return 'ol'
  if (kind === 'bullet' || kind === 'checklist') return 'ul'
  return null
}
