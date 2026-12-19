import { rememberCopiedCode } from './copiedCode'
import { codeHTMLWithBackticks } from './inlineCode'

const INLINE_MARKS = 'a, b, strong, i, em, u, s, code:not([class])'

// Copying or cutting selected text that includes inline code: plain text gets
// Markdown backticks, rich text keeps the formatting. Anything else is native.
export function copySelectedCode(event: ClipboardEvent) {
  const selection = document.getSelection()
  if (event.defaultPrevented || !event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('input, textarea')) return
  if (event.type === 'cut' && !(target instanceof HTMLElement && target.isContentEditable)) return

  const range = selection.getRangeAt(0)
  const ancestor = range.commonAncestorContainer instanceof Element
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement
  const container = document.createElement('div')
  container.append(range.cloneContents())
  // A selection inside formatted text leaves the formatting elements behind.
  for (let mark = ancestor; mark?.matches(INLINE_MARKS); mark = mark.parentElement) {
    const wrapper = mark.cloneNode() as Element
    wrapper.append(...container.childNodes)
    container.append(wrapper)
  }
  const html = container.innerHTML
  if (!html.includes('<code>')) return

  event.preventDefault()
  event.clipboardData.setData('text/html', html)
  const text = renderedText(codeHTMLWithBackticks(html), ancestor)
  event.clipboardData.setData('text/plain', text)
  rememberCopiedCode(text)
  if (event.type === 'cut') document.execCommand('delete')
}

// innerText needs layout to place line breaks, so render the copy out of sight.
function renderedText(html: string, context: Element | null): string {
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
  if (context) element.style.whiteSpace = getComputedStyle(context).whiteSpace
  element.innerHTML = html
  document.body.append(element)
  for (const child of element.querySelectorAll('*')) {
    const style = getComputedStyle(child)
    if ((style.userSelect || style.webkitUserSelect) === 'none') child.remove()
  }
  const text = element.innerText.replace(/\u00a0/g, ' ')
  element.remove()
  return text
}
