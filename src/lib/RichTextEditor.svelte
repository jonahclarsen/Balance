<script lang="ts">
  import { isQuoteKey, wrapRangeInQuotes } from './quoteSelection'
  import { insertTextAroundCode, isBacktickKey, toggleSelectionCode } from './inlineCode'
  import { copiedCodeHTML } from './copiedCode'
  import { imageEditing } from './imageEditing'
  import { IMAGE_SELECTOR } from './imageMarkup'
  import { onMount } from 'svelte'
  import { openExternalURL } from './externalLinks'
  import {
    escapeHTML,
    htmlToPlainText,
    internalLinkId,
    isURL,
    itemLinkFromAnchor,
    itemLinkFromURL,
    linkifyExternalURLs,
    renderItemDisplayHTML,
    sanitizeInlineHTML,
    type ItemLink,
    type ItemTextSegment,
  } from './planner'
  import { flattenClipboardHTML } from './taskClipboard'
  import { pastedBalanceLinkHTML } from './linkTitles'
  import { plannerStore } from './store'
  import { get } from 'svelte/store'
  import type { Id, MoveDirection } from './types'

  type HorizontalBoundaryDirection = 'left' | 'right'
  type InlineFormatCommand = 'bold' | 'italic' | 'underline' | 'strikeThrough'
  type SavedSelection = {
    start: number
    end: number
  }
  type TextChangeOptions = {
    imageEdit?: boolean
    mergeHistory?: boolean
  }

  const SINGLE_SPACE = /^[ \u00a0]$/

  export let html = ''
  export let text = ''
  export let inputId: Id
  export let kind: 'plan' | 'template-option' | 'list-template-item' | 'metric-question' | 'project-name' | 'note' | 'idea'
  export let className = ''
  export let done = false
  export let singleLine = false
  // Touch keyboards have no Shift+Enter, so Enter inserts a line break and only
  // Enter at the very start or right after a line break splits via onSplit.
  export let enterInsertsLineBreak = false
  export let placeholder = ''
  export let ariaLabel = 'Text'
  export let revision = 0
  export let onChange: (html: string, text: string, options?: TextChangeOptions, editor?: HTMLDivElement) => void
  export let onArrowKey:
    | ((direction: MoveDirection, editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>)
    | null = null
  export let interceptShiftArrow = false
  export let interceptShiftArrowAtBoundary = false
  export let onSplit:
    | ((before: { html: string; text: string }, after: { html: string; text: string }, editor: HTMLDivElement) => void | Promise<void>)
    | null = null
  export let onBackspaceEmpty: ((editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>) | null = null
  export let onBackspaceStart: ((editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>) | null = null
  export let onDeleteEnd: ((editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>) | null = null
  export let onMetaBackspaceEnd: ((editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>) | null = null
  export let onHorizontalBoundaryKey:
    | ((direction: HorizontalBoundaryDirection, editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>)
    | null = null
  export let onTabKey:
    | ((direction: 'in' | 'out', editor: HTMLDivElement, event: KeyboardEvent) => void | Promise<void>)
    | null = null
  export let onEmptyIndent: ((direction: 'in' | 'out', editor: HTMLDivElement) => boolean) | null = null
  export let onFocusChange: ((focused: boolean) => void) | null = null
  export let onBeforeInput: ((editor: HTMLDivElement, event: InputEvent) => void) | null = null
  export let onKeyDown: ((editor: HTMLDivElement, event: KeyboardEvent) => void) | null = null
  export let internalLinkSegments: ItemTextSegment[] = []
  export let onInternalLinkClick: ((link: ItemLink, event: MouseEvent) => void | Promise<void>) | null = null

  let editor: HTMLDivElement
  let renderedHTML = renderEditorHTML(html, text, internalLinkSegments)
  let lastRevision = revision
  let lastInternalLinkKey = internalLinkKey(internalLinkSegments)
  // Legacy array props invalidate sibling editors when one row changes. Their
  // source markup is unchanged, so reuse its sanitized/linkified rendering.
  let renderSourceHTML = html
  let renderSourceText = text
  let renderSourceLinkKey = lastInternalLinkKey
  let sourceRenderedHTML = renderedHTML
  let savedSelection: SavedSelection | null = null
  let lastInteractionSelection: SavedSelection | null = null
  let editorBlurPendingWindowOutcome = false
  let restoreSelectionOnNextFocus = false
  let windowBlurred = false
  let restoreRequest = 0
  let pendingPasteInput = false
  let pendingNativeEnter: { split: boolean } | null = null
  let pendingNativeIndent: string | null = null
  let focusListeners: AbortController | null = null

  onMount(() => {
    // Own the editable DOM here. A reactive {@html} block would replace it a
    // second time after a backend revision, discarding the live selection.
    editor.innerHTML = renderedHTML
    const pasteListener = (event: Event) => handleProgrammaticPaste(event as CustomEvent<{ plainText: string | null; html: string | null }>)
    const formatListener = (event: Event) => handleProgrammaticFormat(event as CustomEvent<{ command: InlineFormatCommand }>)
    editor.addEventListener('balancepaste', pasteListener)
    editor.addEventListener('balanceformat', formatListener)
    return () => {
      editor.removeEventListener('balancepaste', pasteListener)
      editor.removeEventListener('balanceformat', formatListener)
      focusListeners?.abort()
    }
  })

  $: {
    const nextInternalLinkKey = internalLinkKey(internalLinkSegments)
    if (html !== renderSourceHTML || text !== renderSourceText || nextInternalLinkKey !== renderSourceLinkKey) {
      renderSourceHTML = html
      renderSourceText = text
      renderSourceLinkKey = nextInternalLinkKey
      sourceRenderedHTML = renderEditorHTML(html, text, internalLinkSegments)
    }
    const nextHTML = sourceRenderedHTML
    const revisionWasApplied = revision !== lastRevision

    if (revisionWasApplied) {
      lastRevision = revision
      lastInternalLinkKey = nextInternalLinkKey
      renderedHTML = nextHTML
      // Background reads also advance revision. Leave the DOM alone when only
      // browser markup differs (for example <b> versus <strong>): rewriting
      // it would move every editor's layout and drop the caret. When the
      // focused editor's content really changed, keep the caret at its offset.
      if (
        editor && editor.innerHTML !== nextHTML &&
        sanitizeInlineHTML(editor.innerHTML) !== sanitizeInlineHTML(nextHTML)
      ) {
        const focused = editor === document.activeElement
        if (focused) saveSelection(editor)
        editor.innerHTML = nextHTML
        if (focused) {
          if (savedSelection) restoreSelection(editor)
          else focusTextInput(editor)
        }
      }
    } else if (nextInternalLinkKey !== lastInternalLinkKey && editor !== document.activeElement) {
      lastInternalLinkKey = nextInternalLinkKey
      renderedHTML = nextHTML
      if (editor && editor.innerHTML !== nextHTML) editor.innerHTML = nextHTML
    } else if (nextHTML !== renderedHTML && editor !== document.activeElement) {
      lastInternalLinkKey = nextInternalLinkKey
      renderedHTML = nextHTML
      if (editor && editor.innerHTML !== nextHTML) editor.innerHTML = nextHTML
    }
  }

  async function handleKeydown(event: KeyboardEvent) {
    const activeEditor = event.currentTarget as HTMLDivElement

    if (onKeyDown) {
      onKeyDown(activeEditor, event)
      if (event.defaultPrevented) return
    }

    if (isQuoteKey(event) && hasNonCollapsedSelectionInside(activeEditor)) {
      event.preventDefault()
      const selection = document.getSelection()!
      const backward = selection.anchorNode === selection.getRangeAt(0).endContainer &&
        selection.anchorOffset === selection.getRangeAt(0).endOffset
      const range = wrapRangeInQuotes(selection.getRangeAt(0), event.key)
      selection.setBaseAndExtent(
        backward ? range.endContainer : range.startContainer,
        backward ? range.endOffset : range.startOffset,
        backward ? range.startContainer : range.endContainer,
        backward ? range.startOffset : range.endOffset,
      )
      persistEditor(activeEditor, false, { mergeHistory: false })
      lastInteractionSelection = saveSelection(activeEditor)
      return
    }

    if (isBacktickKey(event) && hasNonCollapsedSelectionInside(activeEditor) && toggleSelectionCode(activeEditor)) {
      event.preventDefault()
      persistEditor(activeEditor, false, { mergeHistory: false })
      lastInteractionSelection = saveSelection(activeEditor)
      return
    }

    if (
      event.key === 'Delete' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      onDeleteEnd &&
      isCaretAtEnd(activeEditor)
    ) {
      event.preventDefault()
      await onDeleteEnd(activeEditor, event)
      return
    }

    if (
      event.key === 'Backspace' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      onBackspaceStart &&
      isCaretAtStart(activeEditor)
    ) {
      event.preventDefault()
      if (!event.isComposing && onEmptyIndent && isEmptyForIndent(activeEditor) && onEmptyIndent('out', activeEditor)) return
      await onBackspaceStart(activeEditor, event)
      return
    }

    if (
      event.key === 'Backspace' &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      onMetaBackspaceEnd &&
      isCaretAtEnd(activeEditor)
    ) {
      event.preventDefault()
      await onMetaBackspaceEnd(activeEditor, event)
      return
    }

    if (
      event.key === 'Backspace' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      onBackspaceEmpty &&
      isEditorEmpty(activeEditor)
    ) {
      event.preventDefault()
      await onBackspaceEmpty(activeEditor, event)
      return
    }

    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey && onTabKey) {
      event.preventDefault()
      await onTabKey(event.shiftKey ? 'out' : 'in', activeEditor, event)
      return
    }

    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
      // Mobile keyboards can send a paragraph edit without a usable keydown.
      // Handle plain Enter once, at the edit event, in mobile task editors.
      if (usesMobileEnter() && !event.shiftKey) return
      if (singleLine || event.shiftKey || onSplit) {
        event.preventDefault()
        await applyEnter(activeEditor, event.shiftKey)
        return
      }
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'b') {
      event.preventDefault()
      toggleInlineFormat(activeEditor, 'bold')
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'i') {
      event.preventDefault()
      toggleInlineFormat(activeEditor, 'italic')
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'u') {
      event.preventDefault()
      toggleInlineFormat(activeEditor, 'underline')
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.shiftKey && event.code === 'KeyS') {
      event.preventDefault()
      toggleInlineFormat(activeEditor, 'strikeThrough')
      return
    }

    if (
      onHorizontalBoundaryKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      ((event.key === 'ArrowLeft' && isCaretAtStart(activeEditor)) ||
        (event.key === 'ArrowRight' && isCaretAtEnd(activeEditor)))
    ) {
      event.preventDefault()
      await onHorizontalBoundaryKey(event.key === 'ArrowLeft' ? 'left' : 'right', activeEditor, event)
      return
    }

    if (!onArrowKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    if (event.ctrlKey) return

    const direction = event.key === 'ArrowUp' ? 'up' : 'down'
    let navigationEditor = activeEditor
    if (event.shiftKey && !event.metaKey && !event.altKey && !interceptShiftArrow) {
      if (!interceptShiftArrowAtBoundary) return
      navigationEditor = selectionFocusEditor(activeEditor)
      if (!isSelectionFocusOnBoundaryLine(navigationEditor, direction)) return
    }
    const alwaysMoveBetweenItems = event.metaKey || event.altKey || event.shiftKey
    if (!alwaysMoveBetweenItems && !isCaretOnBoundaryLine(activeEditor, direction)) return

    event.preventDefault()
    await onArrowKey(direction, navigationEditor, event)
  }

  function selectionFocusEditor(fallback: HTMLDivElement) {
    const focusNode = document.getSelection()?.focusNode
    const focusElement = focusNode instanceof Element ? focusNode : focusNode?.parentElement
    return focusElement?.closest<HTMLDivElement>('[data-rich-text-input]') ?? fallback
  }

  function isSelectionFocusOnBoundaryLine(activeEditor: HTMLDivElement, direction: MoveDirection) {
    const selection = document.getSelection()
    if (!selection?.focusNode || !activeEditor.contains(selection.focusNode)) return false

    // A non-collapsed selection carries visual affinity that a bare DOM point
    // does not. At a soft-wrap boundary, the same text offset represents both
    // the end of the preceding visual line and the start of the next one.
    // Collapsing a forward selection at that offset makes the browser report
    // the next line, even though the visible selection ends on the preceding
    // line. Use the first/last painted selection rect while both endpoints are
    // in this editor so boundary navigation follows the endpoint the user sees.
    if (
      !selection.isCollapsed &&
      selection.rangeCount > 0 &&
      selection.anchorNode &&
      activeEditor.contains(selection.anchorNode)
    ) {
      const focusRect = visualSelectionFocusRect(selection)
      if (focusRect) return isRectOnBoundaryLine(activeEditor, focusRect, direction)
    }

    const focusRange = document.createRange()
    focusRange.setStart(selection.focusNode, selection.focusOffset)
    focusRange.collapse(true)
    return isRangeOnBoundaryLine(activeEditor, focusRange, direction)
  }

  function visualSelectionFocusRect(selection: Selection): DOMRect | null {
    const range = selection.getRangeAt(0)
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0 && rect.width > 0)
    if (rects.length === 0) return null

    const focusIsRangeStart =
      range.startContainer === selection.focusNode && range.startOffset === selection.focusOffset
    return focusIsRangeStart ? rects[0] : rects[rects.length - 1]
  }

  function isCaretOnBoundaryLine(activeEditor: HTMLDivElement, direction: MoveDirection) {
    const selection = document.getSelection()
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return false

    const caretRange = selection.getRangeAt(0)
    if (!rangeIsInside(activeEditor, caretRange)) return false

    return isRangeOnBoundaryLine(activeEditor, caretRange, direction)
  }

  function isRangeOnBoundaryLine(activeEditor: HTMLDivElement, caretRange: Range, direction: MoveDirection) {
    const caretRect = caretLineRect(caretRange)
    // If the caret position can't be measured at all, treat it as being on the
    // boundary line so navigation isn't silently swallowed.
    if (!caretRect) return true

    return isRectOnBoundaryLine(activeEditor, caretRect, direction)
  }

  function isRectOnBoundaryLine(activeEditor: HTMLDivElement, caretRect: DOMRect, direction: MoveDirection) {
    const contentRange = document.createRange()
    contentRange.selectNodeContents(activeEditor)
    const contentRects = Array.from(contentRange.getClientRects()).filter((rect) => rect.height > 0)
    if (contentRects.length === 0) return true

    const lineHeight = Number.parseFloat(getComputedStyle(activeEditor).lineHeight) || 20
    const tolerance = lineHeight * 0.4

    if (direction === 'up') {
      const firstLineTop = Math.min(...contentRects.map((rect) => rect.top))
      return caretRect.top <= firstLineTop + tolerance
    }

    const lastLineBottom = Math.max(...contentRects.map((rect) => rect.bottom))
    return caretRect.bottom >= lastLineBottom - tolerance
  }

  // A collapsed range resting on an element boundary — e.g. right after
  // focusTextInput() runs selectNodeContents()+collapse(), leaving the caret at
  // (editor, childCount) — reports an empty 0×0 rect in both Blink and WebKit.
  // That empty rect made vertical boundary detection misfire (down navigation
  // got stuck until an arrow key dropped the caret back into a text node, which
  // is why pressing Left/Right first "fixed" it). Re-anchor to the boundary
  // character so the caret's real line can always be measured.
  function caretLineRect(caretRange: Range): DOMRect | null {
    const direct = caretRange.getBoundingClientRect()
    if (direct.height > 0) return direct

    let node: Node = caretRange.startContainer
    let offset = caretRange.startOffset

    // Walk an element boundary down to the adjacent leaf node.
    while (node.nodeType === Node.ELEMENT_NODE) {
      const children: NodeListOf<ChildNode> = node.childNodes
      if (children.length === 0) break

      if (offset > 0) {
        const next = children[Math.min(offset, children.length) - 1]
        offset = next.nodeType === Node.TEXT_NODE ? next.textContent?.length ?? 0 : next.childNodes.length
        node = next
      } else {
        node = children[0]
        offset = 0
      }
    }

    if (node.nodeType !== Node.TEXT_NODE) return caretMarkerRect(caretRange)

    const text = node as Text
    if (text.length === 0) return caretMarkerRect(caretRange)

    const probe = document.createRange()
    if (offset >= text.length) {
      probe.setStart(text, text.length - 1)
      probe.setEnd(text, text.length)
    } else {
      probe.setStart(text, offset)
      probe.setEnd(text, offset + 1)
    }

    const rect = probe.getBoundingClientRect()
    return rect.height > 0 ? rect : caretMarkerRect(caretRange)
  }

  // A genuinely empty visual line has no adjacent text character to probe. Insert a
  // zero-width marker just long enough to measure that line, then restore the exact
  // collapsed selection. No input event is emitted, so the marker is never persisted.
  function caretMarkerRect(caretRange: Range): DOMRect | null {
    const container = caretRange.startContainer
    const offset = caretRange.startOffset
    if (container.nodeType !== Node.ELEMENT_NODE || (container as Element).matches('br, img')) return null

    const marker = document.createElement('span')
    marker.textContent = '\u200b'

    const probe = caretRange.cloneRange()
    probe.insertNode(marker)
    const measured = marker.getBoundingClientRect()
    marker.remove()

    const restored = document.createRange()
    restored.setStart(container, offset)
    restored.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(restored)

    return measured.height > 0 ? measured : null
  }

  function isEditorEmpty(activeEditor: HTMLDivElement) {
    return !activeEditor.querySelector(IMAGE_SELECTOR) && htmlToPlainText(sanitizeInlineHTML(activeEditor.innerHTML)).trim() === ''
  }

  function isEmptyForIndent(activeEditor: HTMLDivElement) {
    // An empty contenteditable may have one browser placeholder break.
    return activeEditor.textContent === '' &&
      !activeEditor.querySelector(IMAGE_SELECTOR) &&
      activeEditor.querySelectorAll('br').length <= 1
  }

  function isCaretAtStart(activeEditor: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return false

    const range = selection.getRangeAt(0)
    if (!rangeIsInside(activeEditor, range)) return false

    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(activeEditor)
    beforeRange.setEnd(range.startContainer, range.startOffset)
    const fragment = beforeRange.cloneContents()
    // A line break before the caret is editable content, even though the
    // task's plain-text representation omits it. Let native Backspace delete it.
    return !fragment.querySelector(`${IMAGE_SELECTOR}, br`) && htmlToPlainText(sanitizeFragment(fragment)) === ''
  }

  function isCaretAtEnd(activeEditor: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return false

    const range = selection.getRangeAt(0)
    if (!rangeIsInside(activeEditor, range)) return false

    const afterRange = document.createRange()
    afterRange.selectNodeContents(activeEditor)
    afterRange.setStart(range.startContainer, range.startOffset)
    const fragment = afterRange.cloneContents()
    return !fragment.querySelector(IMAGE_SELECTOR) && htmlToPlainText(sanitizeFragment(fragment)) === ''
  }

  function handleInput(event: Event) {
    const activeEditor = event.currentTarget as HTMLDivElement
    const nativeIndent = pendingNativeIndent
    pendingNativeIndent = null
    if (nativeIndent !== null && onEmptyIndent && SINGLE_SPACE.test(activeEditor.textContent ?? '')) {
      activeEditor.innerHTML = nativeIndent
      document.getSelection()?.collapse(activeEditor, 0)
      if (onEmptyIndent('in', activeEditor)) return
    }
    const nativeEnter = pendingNativeEnter
    pendingNativeEnter = null
    if (nativeEnter && usesMobileEnter()) {
      finishNativeEnter(activeEditor, nativeEnter.split)
      return
    }
    const mergeHistory = !pendingPasteInput
    pendingPasteInput = false
    persistEditor(activeEditor, false, { mergeHistory })
    lastInteractionSelection = saveSelection(activeEditor)
  }

  function usesMobileEnter() {
    return enterInsertsLineBreak && onSplit && !singleLine
  }

  async function applyEnter(activeEditor: HTMLDivElement, forceLineBreak: boolean) {
    if (singleLine && (forceLineBreak || !onSplit)) return
    if (forceLineBreak || (usesMobileEnter() && !mobileEnterSplits(activeEditor))) {
      if (forceLineBreak || !insertTrailingMobileLineBreak(activeEditor)) {
        document.execCommand('insertLineBreak')
      }
      persistEditor(activeEditor, false)
      lastInteractionSelection = saveSelection(activeEditor)
      return
    }

    await splitAtCaret(activeEditor)
  }

  function mobileEnterSplits(activeEditor: HTMLDivElement) {
    return isCaretAtStart(activeEditor) || caretFollowsLineBreak(activeEditor)
  }

  // Like mobileEnterSplits, at the start of the text an edit replaces (a
  // composing word), instead of at the caret after it.
  function mobileEnterSplitsAt(activeEditor: HTMLDivElement, event: InputEvent) {
    const target = event.getTargetRanges?.()[0]
    if (!target) return mobileEnterSplits(activeEditor)
    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(activeEditor)
    try {
      beforeRange.setEnd(target.startContainer, target.startOffset)
    } catch {
      return mobileEnterSplits(activeEditor)
    }
    if (!activeEditor.contains(target.startContainer)) return mobileEnterSplits(activeEditor)
    const fragment = beforeRange.cloneContents()
    const atStart = !fragment.querySelector(`${IMAGE_SELECTOR}, br`) && htmlToPlainText(sanitizeFragment(fragment)) === ''
    const before = document.createElement('div')
    before.append(fragment)
    return atStart || edgeRenderedNodeIsLineBreak(before, 'last')
  }

  async function splitAtCaret(activeEditor: HTMLDivElement) {
    if (!onSplit) return
    const split = splitEditorAtSelection(activeEditor)
    // The line break before the caret becomes the item boundary instead.
    if (enterInsertsLineBreak) {
      split.before = withoutEdgeLineBreaks(split.before.html, 'last')
      split.after = withoutEdgeLineBreaks(split.after.html, 'first')
    }
    const source = split.before.html === '' && split.before.text === '' ? split.after : split.before
    activeEditor.innerHTML = source.html
    renderedHTML = source.html
    await onSplit(split.before, split.after, activeEditor)
  }

  // Text typed before a mobile Enter, or null when the edit isn't an Enter.
  // Android keyboards send Enter as insertParagraph, insertLineBreak, or as
  // committed text ending in a newline (often while a word is composing).
  function mobileEnterText(event: InputEvent) {
    if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') return ''
    if (event.inputType !== 'insertText' && event.inputType !== 'insertCompositionText') return null
    const match = /^([^\r\n]*)\r?\n$/.exec(event.data ?? '')
    return match ? match[1] : null
  }

  // The browser inserted Enter itself, as block elements (<div><br></div>).
  // Turn them into the editor's <br> lines, keeping the caret, then either
  // keep the single new line or split the task like a handled Enter would.
  function finishNativeEnter(activeEditor: HTMLDivElement, split: boolean) {
    const selection = document.getSelection()
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    const marker = document.createElement('span')
    if (range && rangeIsInside(activeEditor, range)) {
      range.collapse(false)
      range.insertNode(marker)
    } else {
      activeEditor.append(marker)
    }
    unwrapLineBlocks(activeEditor)

    let trailingBreaks = 0
    for (let node = activeEditor.lastChild; node; node = node.previousSibling) {
      if (node === marker || (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '') === '')) continue
      if (node.nodeName !== 'BR') break
      trailingBreaks++
    }
    // A final line break needs its contenteditable-only placeholder break.
    if (trailingBreaks === 1 && (activeEditor.textContent ?? '').trim() !== '') {
      activeEditor.append(document.createElement('br'))
    }

    const caret = document.createRange()
    caret.setStartBefore(marker)
    caret.collapse(true)
    marker.remove()
    selection?.removeAllRanges()
    selection?.addRange(caret)

    if (split) {
      void splitAtCaret(activeEditor)
      return
    }
    persistEditor(activeEditor, false)
    lastInteractionSelection = saveSelection(activeEditor)
  }

  function unwrapLineBlocks(parent: ParentNode) {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeName !== 'DIV' && node.nodeName !== 'P') continue
      const block = node as HTMLElement
      unwrapLineBlocks(block)
      let previous = block.previousSibling
      while (previous && previous.nodeType === Node.TEXT_NODE && (previous.textContent ?? '') === '') {
        previous = previous.previousSibling
      }
      if (previous) {
        block.before(document.createElement('br'))
        // An empty line's own placeholder break is replaced by the break above.
        const lineBreaks = Array.from(block.childNodes).filter((child) => child.nodeName === 'BR')
        const onlyBreak = lineBreaks.length === 1 && (block.textContent ?? '') === ''
        if (onlyBreak) lineBreaks[0].remove()
      }
      block.replaceWith(...Array.from(block.childNodes))
    }
  }

  function insertTrailingMobileLineBreak(activeEditor: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection?.isCollapsed || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    if (!rangeIsInside(activeEditor, range)) return false

    const tail = selectionRangeAtEnd(activeEditor)
    tail.setStart(range.startContainer, range.startOffset)
    if (selectionLength(tail.cloneContents()) !== 0) return false

    // Give the empty line a caret position using the same trailing placeholder
    // as renderEditorHTML. WebViews can otherwise insert their own extra break.
    const lineBreak = document.createElement('br')
    const breaks = document.createDocumentFragment()
    breaks.append(lineBreak, document.createElement('br'))
    range.insertNode(breaks)
    range.setStartAfter(lineBreak)
    range.collapse(true)
    return true
  }

  function handleBeforeInput(event: InputEvent) {
    const activeEditor = event.currentTarget as HTMLDivElement
    pendingNativeIndent = null
    onBeforeInput?.(activeEditor, event)
    if (event.defaultPrevented) return
    if (onEmptyIndent && isEmptyForIndent(activeEditor) && isCaretAtStart(activeEditor)) {
      if (event.inputType === 'deleteContentBackward' && event.cancelable && onEmptyIndent('out', activeEditor)) {
        event.preventDefault()
        return
      }
      if ((event.inputType === 'insertText' || event.inputType === 'insertCompositionText') && SINGLE_SPACE.test(event.data ?? '')) {
        if (!event.cancelable) {
          // Some mobile keyboards commit a space through a native composition edit.
          pendingNativeIndent = activeEditor.innerHTML
          return
        }
        if (onEmptyIndent('in', activeEditor)) {
          event.preventDefault()
          return
        }
      }
    }
    const enterText = usesMobileEnter() ? mobileEnterText(event) : null
    if (enterText !== null) {
      if (event.cancelable && !event.isComposing) {
        event.preventDefault()
        if (enterText) document.execCommand('insertText', false, enterText)
        void applyEnter(activeEditor, false)
      } else {
        // Keyboards that commit Enter as composed text can't be cancelled.
        // Let the browser insert its paragraph, then rewrite it in handleInput.
        pendingNativeEnter = { split: mobileEnterSplitsAt(activeEditor, event) }
      }
      return
    }
    if (event.inputType !== 'insertText' || !event.data) return
    if (!insertTextAroundCode(activeEditor, event.data)) return
    event.preventDefault()
    persistEditor(activeEditor, false, { mergeHistory: event.data !== '`' })
    lastInteractionSelection = saveSelection(activeEditor)
  }

  function handleKeyup(event: KeyboardEvent) {
    if (windowBlurred || editorBlurPendingWindowOutcome || restoreSelectionOnNextFocus) return
    lastInteractionSelection = saveSelection(event.currentTarget as HTMLDivElement)
  }

  function handlePointerup(event: PointerEvent) {
    if (windowBlurred || editorBlurPendingWindowOutcome || restoreSelectionOnNextFocus) return
    lastInteractionSelection = saveSelection(event.currentTarget as HTMLDivElement)
  }

  function handleFocus() {
    // Keep tracking through a window blur, until an in-app interaction
    // confirms the editor lost focus. Idle rows need no document listeners.
    if (!focusListeners) {
      focusListeners = new AbortController()
      const options = { signal: focusListeners.signal }
      window.addEventListener('blur', handleWindowBlur, options)
      window.addEventListener('focus', handleWindowFocus, options)
      document.addEventListener('visibilitychange', handleDocumentVisibilityChange, options)
      document.addEventListener('selectionchange', handleDocumentSelectionChange, options)
      document.addEventListener('focusin', handleDocumentInteraction, options)
      document.addEventListener('keydown', handleDocumentInteraction, options)
      document.addEventListener('pointerup', handleDocumentInteraction, options)
    }
    onFocusChange?.(true)
    if (!restoreSelectionOnNextFocus) return

    scheduleSelectionRestore()
  }

  function handleBlur() {
    if (!editor) return

    onFocusChange?.(false)
    // Input, keyup, and pointerup save a trusted caret while the user is still interacting with
    // the editor. Some native webviews collapse the live DOM selection to offset 0 before
    // delivering editor blur, so reading it here would overwrite that good position.
    // Guard the saved caret until focusin proves this was an in-app move or window blur confirms
    // that the app lost focus. The two blur events may arrive in separate tasks.
    editorBlurPendingWindowOutcome = !restoreSelectionOnNextFocus && !windowBlurred
    persistEditor(editor)
  }

  function handleWindowFocus() {
    windowBlurred = false
    if (restoreSelectionOnNextFocus) scheduleSelectionRestore()
  }

  function handleWindowBlur() {
    if (editor !== document.activeElement && !editorBlurPendingWindowOutcome) return

    windowBlurred = true
    editorBlurPendingWindowOutcome = false
    useLastInteractionSelection()
    restoreSelectionOnNextFocus = true
  }

  function handleDocumentSelectionChange() {
    if (editorBlurPendingWindowOutcome || restoreSelectionOnNextFocus) return
    if (editor === document.activeElement) saveSelection(editor)
  }

  function handleDocumentInteraction() {
    // If the editor was deliberately blurred and the user keeps working inside Balance, it was
    // not an app switch. This also clears pending state when the new target is not focusable.
    if (windowBlurred || restoreSelectionOnNextFocus) return
    editorBlurPendingWindowOutcome = false
    if (document.activeElement !== editor) {
      focusListeners?.abort()
      focusListeners = null
    }
  }

  function handleDocumentVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      windowBlurred = true
      if (editor === document.activeElement || editorBlurPendingWindowOutcome) {
        editorBlurPendingWindowOutcome = false
        useLastInteractionSelection()
        restoreSelectionOnNextFocus = true
      }
      return
    }

    windowBlurred = false
    if (restoreSelectionOnNextFocus) scheduleSelectionRestore()
  }

  function handlePaste(event: ClipboardEvent) {
    const activeEditor = event.currentTarget as HTMLDivElement
    const clipboardText = event.clipboardData?.getData('text/plain') ?? ''
    const clipboardHTML = event.clipboardData?.getData('text/html') ?? ''

    if (!clipboardHTML && !clipboardText) return
    event.preventDefault()
    insertClipboardContents(activeEditor, clipboardText, clipboardHTML)
  }

  function handleProgrammaticPaste(event: CustomEvent<{ plainText: string | null; html: string | null }>) {
    if (!editor) return
    insertClipboardContents(editor, event.detail.plainText ?? '', event.detail.html ?? '')
  }

  function handleProgrammaticFormat(event: CustomEvent<{ command: InlineFormatCommand }>) {
    if (!editor || !['bold', 'italic', 'underline', 'strikeThrough'].includes(event.detail.command)) return
    toggleInlineFormat(editor, event.detail.command)
  }

  function toggleInlineFormat(activeEditor: HTMLDivElement, command: InlineFormatCommand) {
    document.execCommand(command)
    persistEditor(activeEditor, false)
  }

  function insertClipboardContents(activeEditor: HTMLDivElement, clipboardText: string, clipboardHTML: string) {
    clipboardHTML ||= copiedCodeHTML(clipboardText) ?? ''
    if (clipboardText && (isURL(clipboardText) || itemLinkFromURL(clipboardText)) && hasNonCollapsedSelectionInside(activeEditor)) {
      pendingPasteInput = true
      document.execCommand('createLink', false, clipboardText.trim())
      persistPasteIfInputDidNotFire(activeEditor)
      return
    }

    const linkHTML = hasNonCollapsedSelectionInside(activeEditor) ? null : pastedBalanceLinkHTML(clipboardText, get(plannerStore))
    if (linkHTML) {
      pendingPasteInput = true
      document.execCommand('insertHTML', false, linkHTML)
      persistPasteIfInputDidNotFire(activeEditor)
      return
    }

    if (clipboardHTML || clipboardText) {
      // Lists and paragraphs (a bulleted list copied from Notes, say) keep
      // their markers and line breaks instead of collapsing into one run.
      const flattened = clipboardHTML ? flattenClipboardHTML(clipboardHTML) : null
      let pastedHTML = linkifyExternalURLs(
        flattened ?? (clipboardHTML ? clipboardHTML : escapeHTML(clipboardText).replace(/\r?\n/g, '<br>')),
      )
      if (singleLine) pastedHTML = pastedHTML.replace(/<br>/g, ' ')
      pendingPasteInput = true
      document.execCommand('insertHTML', false, pastedHTML)
      persistPasteIfInputDidNotFire(activeEditor)
    }
  }

  async function handleClick(event: MouseEvent) {
    const target = event.target instanceof Node ? event.target : null
    const anchor =
      target instanceof Element
        ? target.closest<HTMLAnchorElement>('a[href]')
        : target?.parentElement?.closest<HTMLAnchorElement>('a[href]') ?? null
    if (!anchor || !editor?.contains(anchor)) return

    const internalLink = itemLinkFromAnchor(anchor)
    if (internalLink && onInternalLinkClick) {
      event.preventDefault()
      event.stopPropagation()
      await onInternalLinkClick(internalLink, event)
      return
    }

    const href = anchor.href
    if (!isURL(href)) return

    event.preventDefault()
    event.stopPropagation()

    await openExternalURL(href)
  }

  function persistPasteIfInputDidNotFire(activeEditor: HTMLDivElement) {
    if (!pendingPasteInput) return

    pendingPasteInput = false
    persistEditor(activeEditor, false, { mergeHistory: false })
    lastInteractionSelection = saveSelection(activeEditor)
  }

  function persistEditor(activeEditor: HTMLDivElement, syncRenderedHTML = true, options: TextChangeOptions = {}) {
    const sanitizedHTML = sanitizeInlineHTMLWithoutCaretPlaceholder(activeEditor)
    const nextHTML = sanitizedHTML.trim() === '' ? '' : sanitizedHTML
    if (activeEditor.innerHTML !== nextHTML && (syncRenderedHTML || nextHTML === '')) {
      activeEditor.innerHTML = nextHTML
      if (activeEditor === document.activeElement) focusTextInput(activeEditor)
    }
    const nextText = htmlToPlainText(nextHTML)
    if (syncRenderedHTML) {
      renderedHTML = renderEditorHTML(nextHTML, nextText, internalLinkSegments)
      if (activeEditor.innerHTML !== renderedHTML) activeEditor.innerHTML = renderedHTML
    }
    onChange(nextHTML, nextText, options, activeEditor)
  }

  function renderEditorHTML(sourceHTML: string, sourceText: string, segments: ItemTextSegment[]) {
    const displayHTML = renderItemDisplayHTML(sourceHTML, sourceText, segments)
    if (!displayHTML.includes('<br>') || !endsWithLineBreak(displayHTML)) return displayHTML

    // A final semantic <br> needs one additional contenteditable-only <br> so
    // the browser gives its empty line height and a caret position. This extra
    // break is removed again before persistence.
    return `${displayHTML}<br>`
  }

  function sanitizeInlineHTMLWithoutCaretPlaceholder(activeEditor: HTMLDivElement) {
    if (!edgeRenderedNodeIsLineBreak(activeEditor, 'last')) return sanitizeInlineHTML(activeEditor.innerHTML)
    const clone = activeEditor.cloneNode(true) as HTMLDivElement
    if ((clone.textContent ?? '').trim() !== '') edgeRenderedNodeIsLineBreak(clone, 'last', true)
    return sanitizeInlineHTML(clone.innerHTML)
  }

  function endsWithLineBreak(value: string) {
    const template = document.createElement('template')
    template.innerHTML = value
    return edgeRenderedNodeIsLineBreak(template.content, 'last')
  }

  function internalLinkKey(segments: ItemTextSegment[]) {
    return segments
      .map((segment) => `${segment.text}:${segment.link ? `${segment.link.kind}:${internalLinkId(segment.link)}:${segment.link.label}` : ''}`)
      .join('|')
  }


  function hasNonCollapsedSelectionInside(activeEditor: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false

    const range = selection.getRangeAt(0)
    return activeEditor.contains(range.commonAncestorContainer)
  }

  function splitEditorAtSelection(activeEditor: HTMLDivElement) {
    // When there is no usable selection inside the editor (which can happen on a freshly created
    // item whose caret was momentarily dropped), fall back to splitting at the end of the content
    // so Enter still creates a new sibling instead of inserting a newline.
    const selection = document.getSelection()
    const liveRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    const range = liveRange && rangeIsInside(activeEditor, liveRange) ? liveRange : selectionRangeAtEnd(activeEditor)

    if (!range.collapsed) {
      range.deleteContents()
      range.collapse(true)
    }

    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(activeEditor)
    beforeRange.setEnd(range.startContainer, range.startOffset)

    const afterRange = document.createRange()
    afterRange.selectNodeContents(activeEditor)
    afterRange.setStart(range.startContainer, range.startOffset)

    const beforeHTML = sanitizeFragment(beforeRange.cloneContents())
    const afterHTML = sanitizeFragment(afterRange.cloneContents())

    return {
      before: { html: beforeHTML, text: htmlToPlainText(beforeHTML) },
      after: { html: afterHTML, text: htmlToPlainText(afterHTML) },
    }
  }

  function caretFollowsLineBreak(activeEditor: HTMLDivElement) {
    const selection = document.getSelection()
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    if (!range || !range.collapsed || !rangeIsInside(activeEditor, range)) return false

    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(activeEditor)
    beforeRange.setEnd(range.startContainer, range.startOffset)
    const before = document.createElement('div')
    before.append(beforeRange.cloneContents())
    return edgeRenderedNodeIsLineBreak(before, 'last')
  }

  function edgeRenderedNodeIsLineBreak(parent: ParentNode, edge: 'first' | 'last', remove = false): boolean {
    const step = (node: ChildNode) => edge === 'first' ? node.nextSibling : node.previousSibling
    for (let node = edge === 'first' ? parent.firstChild : parent.lastChild; node; node = step(node)) {
      if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '') === '') continue
      if (node.nodeName === 'BR') {
        if (remove) node.remove()
        return true
      }
      return node.nodeType === Node.ELEMENT_NODE && edgeRenderedNodeIsLineBreak(node as unknown as ParentNode, edge, remove)
    }
    return false
  }

  function withoutEdgeLineBreaks(value: string, edge: 'first' | 'last') {
    const template = document.createElement('template')
    template.innerHTML = value
    while (edgeRenderedNodeIsLineBreak(template.content, edge, true)) {}
    const html = sanitizeFragment(template.content)
    return { html, text: htmlToPlainText(html) }
  }

  function selectionRangeAtEnd(activeEditor: HTMLDivElement) {
    const range = document.createRange()
    range.selectNodeContents(activeEditor)
    range.collapse(false)
    return range
  }

  function sanitizeFragment(fragment: DocumentFragment) {
    const container = document.createElement('div')
    container.append(fragment)
    return sanitizeInlineHTML(container.innerHTML)
  }

  function rangeIsInside(activeEditor: HTMLDivElement, range: Range) {
    return activeEditor.contains(range.startContainer) && activeEditor.contains(range.endContainer)
  }

  function saveSelection(activeEditor: HTMLDivElement): SavedSelection | null {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return null

    const range = selection.getRangeAt(0)
    if (!rangeIsInside(activeEditor, range)) return null

    const start = selectionOffsetForRangeBoundary(activeEditor, range.startContainer, range.startOffset)
    const nextSelection = {
      start,
      end: range.collapsed ? start : selectionOffsetForRangeBoundary(activeEditor, range.endContainer, range.endOffset),
    }
    savedSelection = nextSelection
    return nextSelection
  }

  function useLastInteractionSelection() {
    if (!lastInteractionSelection) return
    savedSelection = { ...lastInteractionSelection }
  }

  function restoreSelection(activeEditor: HTMLDivElement) {
    if (!savedSelection) return

    const length = selectionLength(activeEditor)
    const range = document.createRange()
    const start = domPositionForSelectionOffset(activeEditor, Math.min(savedSelection.start, length))
    const end = domPositionForSelectionOffset(activeEditor, Math.min(savedSelection.end, length))
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function scheduleSelectionRestore() {
    const request = ++restoreRequest
    restoreSelectionOnNextFocus = true

    requestAnimationFrame(() => restoreSelectionForRequest(request, false))
    window.setTimeout(() => restoreSelectionForRequest(request, false), 0)
    window.setTimeout(() => restoreSelectionForRequest(request, true), 75)
  }

  function restoreSelectionForRequest(request: number, finalAttempt: boolean) {
    if (request !== restoreRequest) return

    if (editor !== document.activeElement) return

    restoreSelection(editor)
    if (finalAttempt) restoreSelectionOnNextFocus = false
  }

  function selectionOffsetForRangeBoundary(activeEditor: HTMLDivElement, boundaryNode: Node, boundaryOffset: number) {
    const range = document.createRange()
    range.selectNodeContents(activeEditor)
    range.setEnd(boundaryNode, boundaryOffset)
    return selectionLength(range.cloneContents())
  }

  function selectionLength(parent: Node & ParentNode): number {
    let length = 0
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) length += node.textContent?.length ?? 0
      else if (node.nodeName === 'BR' || node.nodeName === 'IMG') length += 1
      else if (node.nodeType === Node.ELEMENT_NODE) length += selectionLength(node as Element)
    }
    return length
  }

  function domPositionForSelectionOffset(activeEditor: HTMLDivElement, offset: number) {
    let remaining = Math.max(0, offset)

    function findPosition(parent: Node & ParentNode): { node: Node; offset: number } | null {
      for (let index = 0; index < parent.childNodes.length; index += 1) {
        const node = parent.childNodes[index]
        if (node.nodeType === Node.TEXT_NODE) {
          const length = node.textContent?.length ?? 0
          if (remaining <= length) return { node, offset: remaining }
          remaining -= length
          continue
        }

        if (node.nodeName === 'BR' || node.nodeName === 'IMG') {
          if (remaining === 0) return { node: parent, offset: index }
          remaining -= 1
          if (remaining === 0) return { node: parent, offset: index + 1 }
          continue
        }

        if (node.nodeType !== Node.ELEMENT_NODE) continue
        const length = selectionLength(node as Element)
        if (remaining <= length) {
          const position = findPosition(node as Element)
          if (position) return position
        }
        remaining -= length
      }

      return null
    }

    return findPosition(activeEditor) ?? { node: activeEditor, offset: activeEditor.childNodes.length }
  }

  function focusTextInput(input: HTMLDivElement) {
    input.focus()
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(false)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
</script>

<div
  bind:this={editor}
  class={className}
  class:done
  data-rich-text-input
  use:imageEditing={() => persistEditor(editor, false, { mergeHistory: false, imageEdit: true })}
  data-rich-text-kind={kind}
  data-rich-text-input-id={inputId}
  data-plan-text-input={kind === 'plan' ? '' : undefined}
  data-plan-text-input-id={kind === 'plan' ? inputId : undefined}
  data-plan-text-focus-target={kind === 'plan' ? '' : undefined}
  data-plan-text-focus-target-id={kind === 'plan' ? inputId : undefined}
  data-template-option-text-input={kind === 'template-option' ? '' : undefined}
  data-template-option-text-input-id={kind === 'template-option' ? inputId : undefined}
  data-list-template-text-input={kind === 'list-template-item' ? '' : undefined}
  data-list-template-text-input-id={kind === 'list-template-item' ? inputId : undefined}
  data-metric-question-text-input={kind === 'metric-question' ? '' : undefined}
  data-metric-question-text-input-id={kind === 'metric-question' ? inputId : undefined}
  data-note-text-input={kind === 'note' ? '' : undefined}
  data-note-text-input-id={kind === 'note' ? inputId : undefined}
  contenteditable="true"
  role="textbox"
  tabindex="0"
  aria-label={ariaLabel}
  data-placeholder={placeholder}
  on:blur={handleBlur}
  on:focus={handleFocus}
  on:beforeinput={handleBeforeInput}
  on:keydown={handleKeydown}
  on:keyup={handleKeyup}
  on:click={handleClick}
  on:input={handleInput}
  on:paste={handlePaste}
  on:pointerup={handlePointerup}
></div>
