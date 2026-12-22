import { createListTemplateItem, createListTemplateItemAlternative, createTemplateItem, createTemplateOption, escapeHTML, htmlToClipboardText, htmlToPlainText, isPlainInlineText, sanitizeInlineHTML } from './planner'
import { codeSpan, readCodeSpan } from './inlineCode'
import type { Id, ListTemplateItem, NoteItemKind, PlanItem, TemplateItem, TemplateListExpansion } from './types'

// A marked block avoids interpreting ordinary multiline prose as planner rows.
// Newlines inside a task stay real newlines (continuation lines indented past
// the "- " marker) so the text reads naturally wherever it is pasted.
// Inline code is written literally between backticks; elsewhere backslash
// escapes keep literal brackets, backticks and tabs unambiguous.
function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\r/g, '').replace(/\t/g, '\\t').replace(/([\[\]`])/g, '\\$1')
}

type TextRun = { text: string; code: boolean; href: string | null }

function taskLine(item: PlanItem): string {
  const { html } = item
  if (!html || !globalThis.document) return escapeText(item.text)
  if (isPlainInlineText(html)) return escapeText(html)
  const template = document.createElement('template')
  template.innerHTML = sanitizeInlineHTML(html)
  // Runs that differ only in other formatting join, so one piece of code or
  // one link is written once.
  const runs: TextRun[] = []
  const append = (text: string, code: boolean, href: string | null) => {
    const last = runs.at(-1)
    if (last && last.code === code && last.href === href) last.text += text
    else runs.push({ text, code, href })
  }
  const visit = (node: Node, code: boolean, href: string | null) => {
    if (node.nodeType === Node.TEXT_NODE) return append(node.textContent ?? '', code, href)
    if (!(node instanceof Element)) return
    if (node.tagName === 'BR') return append('\n', code, href)
    if (node.tagName === 'CODE') code = true
    if (node.tagName === 'A') {
      href = (node.getAttribute('href') ?? '').replace(/[\\()\s]/g, (char) => encodeURIComponent(char).replace('(', '%28').replace(')', '%29'))
    }
    node.childNodes.forEach((child) => visit(child, code, href))
  }
  template.content.childNodes.forEach((node) => visit(node, false, null))

  let line = ''
  runs.forEach(({ text, code, href }, index) => {
    if (href !== null && runs[index - 1]?.href !== href) line += '['
    line += code && text.trim() ? codeSpan(text) : escapeText(text)
    if (href !== null && runs[index + 1]?.href !== href) line += `](${href})`
  })
  return line
}

// Copied rows as one inline HTML run: a line per item, indented by depth.
export function itemRowsHTML<T extends { children: T[] }>(
  items: T[], content: (item: T) => { html: string; text: string } | undefined, depth = 0,
): string {
  return items.flatMap((item) => {
    const { html, text } = content(item) ?? { html: '', text: '' }
    const row = `${'  '.repeat(depth)}${html || escapeHTML(text)}`
    return item.children.length ? [row, itemRowsHTML(item.children, content, depth + 1)] : row
  }).join('<br>')
}

export function planItemsClipboardText(items: PlanItem[], portable = false): string {
  if (!portable) return htmlToClipboardText(itemRowsHTML(items, (item) => item))
  const lines: string[] = []
  function visit(nodes: PlanItem[], depth: number) {
    for (const item of nodes) {
      const marker = `${'  '.repeat(depth)}- `
      const continuation = ' '.repeat(marker.length)
      taskLine(item).split('\n').forEach((line, index) => lines.push(`${index === 0 ? marker : continuation}${line}`))
      if (item.children.length) visit(item.children, depth + 1)
    }
  }
  visit(items, 0)
  return `<balance>\n${lines.join('\n')}\n</balance>`
}

// Reads task text back to HTML from `start`. Inside a link label it stops at the
// closing bracket; `end` is null when that bracket never comes.
function readTaskText(value: string, start = 0, inLabel = false): { html: string; end: number | null } {
  const plain = (text: string) => escapeHTML(text).replace(/\n/g, '<br>')
  let html = ''
  let index = start
  while (index < value.length) {
    const char = value[index]!
    const escaped = char === '\\' ? /[\\nt[\]`]/.exec(value[index + 1] ?? '')?.[0] : undefined
    if (escaped) {
      html += plain(escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped)
      index += 2
      continue
    }
    if (char === '`') {
      const code = readCodeSpan(value, index)
      const literal = /^`+/.exec(value.slice(index))![0]
      html += code ? `<code>${plain(code.text)}</code>` : literal
      index = code ? code.end : index + literal.length
      continue
    }
    if (char === ']' && inLabel) return { html, end: index }
    if (char === '[' && !inLabel) {
      const label = readTaskText(value, index + 1, true)
      const href = label.end === null ? null : /^\]\(([^\s()]*)\)/.exec(value.slice(label.end))
      if (href) {
        html += `<a href="${escapeHTML(href[1]!)}">${label.html}</a>`
        index = label.end! + href[0].length
        continue
      }
    }
    html += plain(char)
    index += 1
  }
  return { html, end: null }
}

function lineHTML(text: string): string {
  return sanitizeInlineHTML(readTaskText(text).html)
}

export function parsePlainTaskClipboard(raw: string | null): PlanItem[] | null {
  if (!raw) return null
  const lines = raw.trim().replace(/\r\n?/g, '\n').split('\n')
  if (lines.shift()?.trim() !== '<balance>' || lines.pop()?.trim() !== '</balance>') return null
  type Row = { indent: number; lines: string[]; children: Row[] }
  const roots: Row[] = []
  const ancestors: Row[] = []
  let baseIndent: number | null = null
  for (const line of lines) {
    const match = /^([ \t]*)(.*)$/.exec(line)!
    const indent = match[1]!.replace(/\t/g, '  ').length
    const task = /^-(?: |$)(.*)$/.exec(match[2]!)
    const current = ancestors.at(-1)
    if (!task && current) {
      // A line without a marker continues the task above it; its indentation
      // matches the marker width, so strip at most that much.
      current.lines.push(line.replace(new RegExp(`^[ \\t]{0,${current.indent + 2}}`), ''))
      continue
    }
    if (!line.trim()) continue
    baseIndent ??= indent
    if (indent < baseIndent) return null
    const row: Row = { indent, lines: [task ? task[1]! : match[2]!], children: [] }
    while (ancestors.length && ancestors.at(-1)!.indent >= indent) ancestors.pop()
    const parent = ancestors.at(-1)
    ;(parent ? parent.children : roots).push(row)
    ancestors.push(row)
  }
  const build = (row: Row): PlanItem => {
    const content = row.lines
    while (content.length > 1 && !content.at(-1)!.trim()) content.pop()
    const html = lineHTML(content.join('\n'))
    return {
      id: crypto.randomUUID(), text: htmlToPlainText(html), html,
      done: false, startMinutes: null, endMinutes: null, children: row.children.map(build),
    }
  }
  return roots.length ? roots.map(build) : null
}

export type TaskNoteBlock = { kind: NoteItemKind; html: string; text: string; done: boolean; children: TaskNoteBlock[] }

// Tasks pasted into a note become one bulleted item per task, nested the same way.
export function parseTaskClipboardAsNoteBlocks(raw: string | null): TaskNoteBlock[] | null {
  const items = parsePlainTaskClipboard(raw)
  if (!items) return null
  const convert = (nodes: PlanItem[]): TaskNoteBlock[] =>
    nodes.map((item) => ({ kind: 'bullet', html: item.html, text: item.text, done: false, children: convert(item.children) }))
  return convert(items)
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'LI', 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'HR', 'FORM', 'FIELDSET', 'ADDRESS'])
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'TEMPLATE', 'NOSCRIPT'])

// Block-structured HTML (a bulleted list copied from Notes, paragraphs from a
// web page) pasted into a single task keeps its line breaks and list markers
// as inline content, the way the plain-text rendering would read. Returns
// null when the HTML is already inline so callers keep their usual path.
export function flattenClipboardHTML(html: string): string | null {
  if (!html.trim() || typeof DOMParser === 'undefined') return null
  const body = new DOMParser().parseFromString(html, 'text/html').body
  if (!body.querySelector('p,div,h1,h2,h3,h4,h5,h6,blockquote,pre,li,ul,ol,table,tr,hr,dl')) return null
  let out = ''
  let atLineStart = true
  const breakLine = () => {
    if (atLineStart) return
    out += '<br>'
    atLineStart = true
  }
  const append = (markup: string) => {
    if (!markup) return
    out += markup
    atLineStart = false
  }
  const visit = (node: Node, depth: number) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\r\n?/g, '\n')
      if (!text.trim()) {
        if (!text.includes('\n') && !atLineStart) append(' ')
        return
      }
      text.split('\n').forEach((segment, index) => {
        if (index > 0) { out += '<br>'; atLineStart = true }
        append(escapeHTML(segment))
      })
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const element = node as Element
    const tag = element.tagName
    if (SKIPPED_TAGS.has(tag)) return
    if (tag === 'BR') {
      out += '<br>'
      atLineStart = true
      return
    }
    if (tag === 'IMG') {
      append(element.outerHTML)
      return
    }
    if (tag === 'UL' || tag === 'OL') {
      breakLine()
      let number = 0
      for (const child of Array.from(element.children)) {
        if (child.tagName !== 'LI') { visit(child, depth); continue }
        number += 1
        breakLine()
        const text = (child.textContent ?? '').trimStart()
        const marker = /^[☐☑]/.test(text) ? '' : tag === 'OL' ? `${number}. ` : '- '
        append(`${'  '.repeat(depth)}${marker}`)
        for (const grandchild of Array.from(child.childNodes)) visit(grandchild, depth + 1)
        breakLine()
      }
      return
    }
    if (tag === 'TD' || tag === 'TH') {
      if (!atLineStart) append('\t')
      for (const child of Array.from(element.childNodes)) visit(child, depth)
      return
    }
    if (BLOCK_TAGS.has(tag)) {
      breakLine()
      for (const child of Array.from(element.childNodes)) visit(child, depth)
      breakLine()
      return
    }
    const shell = element.cloneNode(false) as Element
    shell.textContent = ''
    const outer = shell.outerHTML
    const close = `</${tag.toLowerCase()}>`
    const open = outer.endsWith(close) ? outer.slice(0, -close.length) : outer
    out += open
    for (const child of Array.from(element.childNodes)) visit(child, depth)
    if (outer.endsWith(close)) out += close
  }
  for (const child of Array.from(body.childNodes)) visit(child, 0)
  return out.replace(/^(?:<br>)+/, '').replace(/(?:<br>)+$/, '')
}

// An HTML list (copied from a web page, Notes or a doc) pastes into a template
// as rows: each top-level item becomes a row and nested lists its children.
// Returns null unless the clipboard is lists only, with at least two items.
export function parseClipboardHTMLList(html: string | null): PlanItem[] | null {
  if (!html?.trim() || typeof DOMParser === 'undefined') return null
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const lists: Element[] = []
  const collect = (node: Element): boolean => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent?.trim()) return false
        continue
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const element = child as Element
      if (SKIPPED_TAGS.has(element.tagName) || element.tagName === 'BR') continue
      if (element.tagName === 'UL' || element.tagName === 'OL') lists.push(element)
      else if (!collect(element)) return false
    }
    return true
  }
  if (!collect(body)) return null
  const build = (list: Element): PlanItem[] => Array.from(list.children).filter((child) => child.tagName === 'LI').map((li) => {
    const own = li.cloneNode(true) as Element
    const nested = Array.from(own.children).filter((child) => child.tagName === 'UL' || child.tagName === 'OL')
    for (const list of nested) list.remove()
    const html = sanitizeInlineHTML(flattenClipboardHTML(own.innerHTML) ?? own.innerHTML.trim())
    return {
      id: crypto.randomUUID(), text: htmlToPlainText(html), html,
      done: false, startMinutes: null, endMinutes: null,
      children: Array.from(li.children).filter((child) => child.tagName === 'UL' || child.tagName === 'OL').flatMap(build),
    }
  })
  const items = lists.flatMap(build)
  return items.length >= 2 ? items : null
}

// Tasks copied from Today paste into templates as always-included rows. Store
// pastes assign fresh ids, so only the content and hierarchy matter here.
export function planItemsToTemplateItems(items: PlanItem[]): TemplateItem[] {
  return items.map((item) => {
    const templateItem = createTemplateItem()
    Object.assign(templateItem.options[0]!, { text: item.text, html: item.html })
    return {
      ...templateItem, startMinutes: item.startMinutes, endMinutes: item.endMinutes,
      ...(item.timeHidden ? { timeHidden: true } : {}), children: planItemsToTemplateItems(item.children),
    }
  })
}

export function planItemsToListTemplateItems(items: PlanItem[]): ListTemplateItem[] {
  return items.map((item) => ({
    ...createListTemplateItem(), text: item.text, html: item.html, children: planItemsToListTemplateItems(item.children),
  }))
}

// List rows have one choice; day alternatives become individual list rows.
// A question row instead becomes one item answering with its wordings, keeping
// the row's ID so its question can follow it. Wordings keep their option's ID
// so list expansion choices can follow them; pasting assigns fresh IDs.
export function templateItemsToListTemplateItems(items: TemplateItem[], questionIds: ReadonlySet<Id> = new Set()): ListTemplateItem[] {
  return items.flatMap((item) => {
    if (questionIds.has(item.id)) {
      const [first, ...rest] = item.options
      const share = Math.floor(100 / item.options.length)
      return [{
        ...createListTemplateItem(), id: item.id, text: first?.text ?? '', html: first?.html ?? '',
        ...(rest.length > 0 ? { alternatives: rest.map(({ id, text, html }) => ({ ...createListTemplateItemAlternative(text, share), id, html })) } : {}),
        children: templateItemsToListTemplateItems(item.children, questionIds),
      }]
    }
    return item.options.map((option) => ({
      ...createListTemplateItem(), id: option.id, text: option.text, html: option.html,
      probability: option.probability, children: templateItemsToListTemplateItems(item.children, questionIds),
    }))
  })
}

// A question row's first answer becomes its item's own wording, so that
// answer's expansion choice moves to the item's ID.
export function dayListExpansionsToListItems(
  items: TemplateItem[],
  questionIds: ReadonlySet<Id>,
  expansions: TemplateListExpansion[],
): TemplateListExpansion[] {
  const itemIds = new Map<Id, Id>()
  const visit = (rows: TemplateItem[]) => rows.forEach((item) => {
    if (questionIds.has(item.id) && item.options[0]) itemIds.set(item.options[0].id, item.id)
    visit(item.children)
  })
  visit(items)
  return expansions.map((record) => ({ ...record, id: itemIds.get(record.id) ?? record.id }))
}

// A question item's wordings become the day row's answers. Options keep their
// wording's ID for list expansion choices.
export function listTemplateItemsToTemplateItems(items: ListTemplateItem[], questionIds: ReadonlySet<Id> = new Set()): TemplateItem[] {
  return items.map((item) => {
    const row = createTemplateItem()
    const children = listTemplateItemsToTemplateItems(item.children, questionIds)
    if (questionIds.has(item.id)) {
      const options = [item, ...(item.alternatives ?? [])].map(({ id, text, html }) => ({ ...createTemplateOption(text, 0), id, html }))
      return { ...row, id: item.id, options, children }
    }
    Object.assign(row.options[0]!, { id: item.id, text: item.text, html: item.html, probability: item.probability })
    return { ...row, children }
  })
}
