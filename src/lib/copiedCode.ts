import { readCodeSpan } from './inlineCode'
import { escapeHTML, htmlToPlainText, htmlToPlainTextWithBreaks, sanitizeInlineHTML } from './planner'

// Copied code reads as Markdown backticks in other apps' plain text. Inside
// Balance the same text pastes formatted, so remember the last copy with code.
let copied: { text: string; html: string } | null = null

const normalize = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')

// `html` is the inline equivalent of `text`, with <br> between lines.
export function rememberCopiedCode(text: string, html = htmlFromBackticks(text)) {
  copied = html.includes('<code>') ? { text: normalize(text), html: sanitizeInlineHTML(html) } : null
}

// The formatted version of pasted plain text, if Balance copied it with code.
export function copiedCodeHTML(text: string | null | undefined): string | null {
  return text && copied && copied.text === normalize(text) ? copied.html : null
}

// Paste and Match Style: code stays code, other formatting goes.
export function copiedCodeOnlyHTML(text: string | null): string | null {
  return copiedCodeHTML(text)?.replace(/<(?!\/?code>|br>)[^>]*>/g, '') ?? null
}

// Titles, search and other plain fields can't show code, so drop its backticks.
export function pasteCopiedCodeIntoField(event: ClipboardEvent) {
  const field = event.target
  if (event.defaultPrevented || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return
  const html = copiedCodeHTML(event.clipboardData?.getData('text/plain'))
  if (!html) return
  event.preventDefault()
  const text = htmlToPlainTextWithBreaks(html)
  document.execCommand('insertText', false, field instanceof HTMLInputElement ? text.replace(/\n/g, ' ') : text)
}

// Splits inline HTML at its line breaks, closing and reopening the formatting
// that spans one.
export function htmlLines(html: string): string[] {
  const open: string[] = []
  return sanitizeInlineHTML(html).replace(/<(\/?)([a-z]+)[^>]*>/g, (tag, close: string, name: string) => {
    if (name === 'br') {
      const closing = open.map((mark) => `</${/^<([a-z]+)/.exec(mark)![1]}>`).reverse().join('')
      return `${closing}<br>${open.join('')}`
    }
    if (close) open.pop()
    else if (name !== 'img') open.push(tag)
    return tag
  }).split('<br>').map((line) => {
    const text = htmlToPlainText(line)
    return text.trim() || line.includes('data-balance-') ? line : text
  })
}

function htmlFromBackticks(text: string): string {
  let html = ''
  let index = 0
  while (index < text.length) {
    const start = text.indexOf('`', index)
    if (start < 0) break
    const code = readCodeSpan(text, start)
    const end = code?.end ?? start + /^`+/.exec(text.slice(start))![0].length
    html += escapeHTML(text.slice(index, start))
    html += code ? `<code>${escapeHTML(code.text)}</code>` : escapeHTML(text.slice(start, end))
    index = end
  }
  return (html + escapeHTML(text.slice(index))).replace(/\r?\n/g, '<br>')
}
