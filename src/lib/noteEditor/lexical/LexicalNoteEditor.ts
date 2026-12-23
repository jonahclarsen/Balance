// The Notes body editor built on Lexical (headless, no React).
//
// One contenteditable holds the whole note. The Lexical tree mirrors
// NoteItem.children exactly (see nodes.ts); structural keys (Enter,
// Backspace/Delete at edges, Tab, Alt+Arrow, range replacement, paste) are
// implemented here to the Notes contract, and everything else — typing,
// caret movement, IME, inline formatting — is Lexical's.
//
// The view never touches the store: it reports changes through
// `callbacks.onDocumentChanged` and serializes blocks on `readBlocks()`.
// Lexical's history is not registered; the app owns undo.

import { get } from 'svelte/store'
import { collapsedNoteItemIds, setNoteItemCollapsed } from '../../collapsedNoteItems'
import { findRevealedIds, forgetFindReveal } from '../../documentFind'
import { isQuoteKey } from '../../quoteSelection'
import { inlineCodeOpening, isBacktickKey } from '../../inlineCode'
import {
  $createRangeSelectionFromDom,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  COPY_COMMAND,
  createEditor,
  CUT_COMMAND,
  DELETE_CHARACTER_COMMAND,
  DELETE_LINE_COMMAND,
  DELETE_WORD_COMMAND,
  FORMAT_TEXT_COMMAND,
  INDENT_CONTENT_COMMAND,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  INSERT_TAB_COMMAND,
  KEY_DOWN_COMMAND,
  mergeRegister,
  OUTDENT_CONTENT_COMMAND,
  ParagraphNode,
  PASTE_COMMAND,
  REDO_COMMAND,
  REMOVE_TEXT_COMMAND,
  RootNode,
  SELECT_ALL_COMMAND,
  SELECTION_CHANGE_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  SKIP_SCROLL_INTO_VIEW_TAG,
  UNDO_COMMAND,
  type EditorState,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  type RangeSelection,
  type TextFormatType,
} from 'lexical'
import { registerRichText } from '@lexical/rich-text'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { openExternalURL } from '../../externalLinks'
import { copiedCodeHTML, rememberCopiedCode } from '../../copiedCode'
import { imageEditing } from '../../imageEditing'
import { imageClipboardHTML } from '../../imageService'
import { parseTaskClipboardAsNoteBlocks } from '../../taskClipboard'
import { pastedBalanceLinkHTML } from '../../linkTitles'
import { plannerStore } from '../../store'
import {
  escapeHTML,
  itemLinkFromURL,
  templateReviewFromURL,
  templateReviewLabel,
  isURL,
  linkifyExternalURLs,
  linkifyItemText,
  noteIdFromURL,
  projectIdFromURL,
  sanitizeInlineHTML,
  type ItemLink,
  type ItemTextSegment,
} from '../../planner'
import type { Id, NoteItemKind } from '../../types'
import type { NoteBlock } from '../noteItems'
import type {
  NoteEditorCaret,
  NoteEditorChangeSource,
  NoteEditorMerge,
  NoteEditorContext,
  NoteEditorHostCallbacks,
  NoteEditorMountOptions,
  NoteEditorSelectionState,
  NoteEditorView,
  NoteInlineMark,
} from '../types'
import {
  clipboardHTML,
  clipboardPlainText,
  continueList,
  countPasted,
  parseChecklistClipboard,
  parseClipboardHTML,
  parsePlainTextClipboard,
  type ClipboardBlock,
  type PastedBlock,
} from './clipboard'
import {
  $caretLength,
  $caretText,
  $hasEmbed,
  $inlineLeaves,
  $internalOffset,
  $isContentEmpty,
  $isEmbed,
  $nodesFromInlineHTML,
  $offsetOfPoint,
  $plainText,
  $pointAtOffset,
  $publicOffset,
  $removeLeadingCharacters,
  $serializeInline,
  $textBefore,
  $textWithBreaks,
} from './inline'
import {
  $createNoteBlockNode,
  $createNoteContentNode,
  $createNoteLinkNode,
  $isNoteBlockNode,
  $isNoteChildrenNode,
  $isNoteContentNode,
  $isNoteImageNode,
  ALLOWED_FORMATS,
  FORMAT_CODE,
  isListKind,
  NOTE_NODES,
  NoteBlockNode,
  NoteChildrenNode,
  NoteContentNode,
  NoteTextNode,
  syncCheckbox,
} from './nodes'
import {
  $appendChildBlocks,
  $blockOf,
  $blockPoint,
  $blocksBetween,
  $blocksInOrder,
  $childBlocks,
  $contentOf,
  $createBlock,
  $currentRange,
  $deleteRows,
  $deleteTextRange,
  $depthOf,
  $ensureAtLeastOneBlock,
  $indentBlock,
  $mergeBlocks,
  $moveBlock,
  $outdentBlock,
  $parentBlock,
  $prependChildBlocks,
  $pruneContainer,
  $removeBlock,
  $removeBlockKeepingChildren,
  $removeInlineRange,
  $rootBlocks,
  $selectEnd,
  $selectionEdges,
  $selectOffset,
  $selectPoints,
  type BlockPoint,
} from './structure'
import { SLASH_PATTERN, SlashMenu, type SlashCommand } from './slashMenu'
import { $handleTimePillKey, $toggleTimePill, noteTimeDrags } from './timePills'
import { scrollParent, touchSelectionScroll } from './touchSelectionScroll'
import './lexicalNotes.css'

const SILENT_TAG = 'balance-note-silent'
const INTERNAL_LINK_HIGHLIGHT = 'balance-note-internal-link'

const MARKDOWN_TRIGGERS: Array<{ pattern: RegExp; kind: NoteItemKind }> = [
  { pattern: /^#\s(.*)$/s, kind: 'heading' },
  { pattern: /^>\s(.*)$/s, kind: 'quote' },
  { pattern: /^(?:-|\*)\s(.*)$/s, kind: 'bullet' },
  { pattern: /^[1-9]\d*\.\s(.*)$/s, kind: 'numbered' },
  { pattern: /^\[\s?\]\s(.*)$/s, kind: 'checklist' },
]

type HtmlCacheEntry = { leaves: LexicalNode[]; html: string }

type EdgeInfo = NonNullable<ReturnType<typeof $selectionEdges>>

const EMPTY_SELECTION_STATE: NoteEditorSelectionState = {
  activeKind: null,
  marks: { bold: false, italic: false, underline: false, strikethrough: false },
  multiBlock: false,
}

function $contentDescendants(content: NoteContentNode): LexicalNode[] {
  const out: LexicalNode[] = []
  const walk = (node: LexicalNode) => {
    out.push(node)
    if ($isElementNode(node)) for (const child of node.getChildren()) walk(child)
  }
  for (const child of content.getChildren()) walk(child)
  return out
}

function sameNodes(a: LexicalNode[], b: LexicalNode[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false
  return true
}

function $readContent(block: NoteBlockNode): NoteContentNode | null {
  const first = block.getFirstChild()
  return $isNoteContentNode(first) ? first : null
}

function $numberOf(block: NoteBlockNode, numbers: Map<NodeKey, number>): number | null {
  if (block.getKind() !== 'numbered') return null
  let number = 1
  for (let sibling = block.getPreviousSibling(); $isNoteBlockNode(sibling) && sibling.getKind() === 'numbered'; sibling = sibling.getPreviousSibling()) {
    const previous = numbers.get(sibling.getKey())
    if (previous !== undefined) {
      number += previous
      break
    }
    number += 1
  }
  numbers.set(block.getKey(), number)
  return number
}

function isLinkTarget(value: string): boolean {
  return isURL(value) || itemLinkFromURL(value) !== null
}

function stripAnchors(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  template.content.querySelectorAll('a').forEach((anchor) => anchor.replaceWith(...Array.from(anchor.childNodes)))
  return template.innerHTML
}

// Enter right after a soft line break turns that break into the paragraph
// break instead of leaving a trailing blank line on the block above.
function $removeLineBreakBeforeCaret(selection: RangeSelection): void {
  if (!selection.isCollapsed()) return
  const { key, offset, type } = selection.anchor
  const anchor = $getNodeByKey(key)
  if (!anchor) return
  let previous: LexicalNode | null = null
  if (type === 'text') {
    if (offset === 0) previous = anchor.getPreviousSibling()
  } else if ($isElementNode(anchor)) {
    previous = offset > 0 ? anchor.getChildAtIndex(offset - 1) : null
  }
  if (previous && $isLineBreakNode(previous)) previous.remove()
}

class LexicalNoteEditorView implements NoteEditorView {
  readonly name = 'lexical' as const

  private collapsedIds = get(collapsedNoteItemIds)
  // Collapsed blocks Cmd+F opened to show a match; expanded until find closes.
  private findRevealed = get(findRevealedIds)
  private editor: LexicalEditor | null = null
  private host: HTMLElement | null = null
  private root: HTMLDivElement | null = null
  private callbacks: NoteEditorHostCallbacks | null = null
  private context: NoteEditorContext = { listTemplates: [], metrics: [], notes: [], isMac: false }
  private teardown: Array<() => void> = []
  private slash: SlashMenu | null = null
  private slashDismissed: string | null = null
  // Caret length of the "/query" prefix the open menu replaces.
  private slashPrefixLength = 0
  private slashBlurTimer: ReturnType<typeof setTimeout> | null = null

  private composing = false
  private lastInputType: string | null = null
  private pendingSource: NoteEditorChangeSource | null = null
  private pendingMerge: NoteEditorMerge | null = null

  private htmlCache = new Map<NodeKey, HtmlCacheEntry>()
  private lastRead = new WeakMap<NoteBlock, NodeKey>()
  private adoptedIds = new Map<NodeKey, Id>()

  private selectAllMarker: string | null = null
  private lastBlockKey: NodeKey | null = null
  private selectionState: NoteEditorSelectionState = EMPTY_SELECTION_STATE
  private selectionSignature = ''

  private segmentCache = new Map<NodeKey, { text: string; segments: ItemTextSegment[] }>()
  private internalLinks: Array<{ range: Range; link: ItemLink }> = []
  private hoverFrame = 0
  // Outline placement each block element was last decorated for.
  private decorated = new WeakMap<HTMLElement, string>()
  private pointer: { x: number; y: number } | null = null

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  mount(options: NoteEditorMountOptions): void {
    this.host = options.host
    this.callbacks = options.callbacks
    this.context = options.context

    const root = document.createElement('div')
    root.className = 'lexical-note-editor'
    root.contentEditable = 'true'
    root.spellcheck = true
    root.setAttribute('role', 'textbox')
    root.setAttribute('aria-multiline', 'true')
    root.setAttribute('aria-label', options.ariaLabel ?? 'Note text')
    root.dataset.richTextInput = 'true'
    root.dataset.noteTextInput = 'true'
    root.dataset.placeholder = options.placeholder
    options.host.classList.add('lexical-note-host')
    options.host.append(root)
    this.root = root

    const editor = createEditor({
      namespace: 'balance-notes',
      nodes: NOTE_NODES,
      theme: {},
      onError: (error) => {
        console.error('[notes:lexical]', error)
      },
    })
    this.editor = editor
    editor.setRootElement(root)
    this.slash = new SlashMenu(options.host, (command) => this.applySlashCommand(command))

    this.teardown.push(
      registerRichText(editor),
      this.registerNormalization(editor),
      this.registerCommands(editor),
      editor.registerUpdateListener((payload) => this.handleUpdate(payload)),
    )
    this.teardown.push(collapsedNoteItemIds.subscribe((ids) => {
      this.collapsedIds = ids
      editor.getEditorState().read(() => this.$decorate())
    }), findRevealedIds.subscribe((ids) => {
      if (ids === this.findRevealed) return
      this.findRevealed = ids
      editor.getEditorState().read(() => this.$decorate())
    }))
    this.attachDOMListeners(root)
    this.teardown.push(touchSelectionScroll(root))
    this.teardown.push(noteTimeDrags(root, editor, (merge) => {
      this.pendingSource = 'command'
      this.pendingMerge = merge
    }))
    const images = imageEditing(root, () => this.resyncImages(), {
      insertHTML: (html, range) => {
        this.resyncImages()
        const dom = document.getSelection()
        dom?.removeAllRanges()
        dom?.addRange(range)
        // Import into the model before reconciliation can discard or duplicate
        // unmanaged DOM nodes. The same live range advances for multiple files.
        editor.update(() => {
          this.$syncSelectionFromDOM()
          if (!this.$ensureRange()) return
          this.pendingSource = 'image'
          this.$collapseMultiBlockRange()
          this.$insertInlineHTML(html)
        }, { discrete: true })
        if (dom?.rangeCount) {
          const next = dom.getRangeAt(0)
          range.setStart(next.startContainer, next.startOffset)
          range.setEnd(next.endContainer, next.endOffset)
        }
      },
      deleteSelection: () => {
        editor.update(() => {
          this.$syncSelectionFromDOM()
          this.pendingSource = 'image'
          if (!this.$collapseMultiBlockRange()) $currentRange()?.removeText()
        }, { discrete: true })
      },
    })
    this.teardown.push(() => images.destroy())
  }

  destroy(): void {
    for (const dispose of this.teardown.splice(0)) {
      try {
        dispose()
      } catch {
        // Keep tearing down.
      }
    }
    if (this.slashBlurTimer) clearTimeout(this.slashBlurTimer)
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame)
    this.clearInternalLinkHighlight()
    this.slash?.destroy()
    this.slash = null
    this.editor?.setRootElement(null)
    this.editor = null
    this.root?.remove()
    this.root = null
    this.host?.classList.remove('lexical-note-host')
    this.host = null
    this.callbacks = null
  }

  // -------------------------------------------------------------------------
  // Document in / out
  // -------------------------------------------------------------------------

  load(blocks: NoteBlock[], caret: NoteEditorCaret | null): void {
    const editor = this.editor
    if (!editor) return
    this.slash?.close()
    this.selectAllMarker = null
    const focused = this.hasFocus()
    // A reload that reports back the caret we already have (checkbox
    // cascades, remote edits elsewhere) keeps the live selection, including
    // a multi-block or row selection.
    const live = caret && focused ? this.getCaret() : null
    const keepSelection = Boolean(live && caret && live.itemId === caret.itemId && live.start === caret.start && live.end === caret.end)
    if (caret && !focused) this.root?.focus({ preventScroll: true })
    const loaded = new Map<NodeKey, string>()
    let rebuilt = false
    editor.update(() => {
      const current = $rootBlocks()
      if (this.$sameShape(current, blocks)) this.$updateInPlace(current, blocks, loaded)
      else {
        rebuilt = true
        const root = $getRoot()
        root.clear()
        root.append(...blocks.map((block) => this.$buildBlock(block, loaded)))
      }
      const selectionIntact = keepSelection && !rebuilt && ($getSelection()?.getNodes().every((node) => node.isAttached()) ?? false) &&
        !($currentRange() && [...loaded.keys()].some((key) => $blockOf($currentRange()!.anchor.getNode())?.getFirstChild()?.getKey() === key))
      if (selectionIntact) {
        // Nothing to do: the selection still points at unchanged content.
      } else if (caret) {
        const target = $blocksInOrder().find((block) => block.getItemId() === caret.itemId)
        if (target) $selectOffset(target, $internalOffset($contentOf(target), caret.start), $internalOffset($contentOf(target), caret.end))
        else $setSelection(null)
      } else if (!focused) {
        $setSelection(null)
      } else {
        const selection = $getSelection()
        if (selection && selection.getNodes().some((node) => !node.isAttached())) $setSelection(null)
      }
    }, { discrete: true, tag: caret || focused ? SILENT_TAG : [SILENT_TAG, SKIP_DOM_SELECTION_TAG] })
    if (rebuilt) {
      this.htmlCache.clear()
      this.segmentCache.clear()
      this.adoptedIds.clear()
    }
    editor.getEditorState().read(() => {
      for (const [key, html] of loaded) {
        const content = $getNodeByKey(key)
        if ($isNoteContentNode(content)) this.htmlCache.set(key, { leaves: $contentDescendants(content), html })
      }
    })
  }

  private $sameShape(nodes: NoteBlockNode[], blocks: NoteBlock[]): boolean {
    if (nodes.length !== blocks.length) return false
    for (let index = 0; index < nodes.length; index += 1) {
      const id = nodes[index].getItemId() ?? this.adoptedIds.get(nodes[index].getKey()) ?? null
      if (id === null || id !== blocks[index].id) return false
      if (!this.$sameShape($childBlocks(nodes[index]), blocks[index].children)) return false
    }
    return true
  }

  private $updateInPlace(nodes: NoteBlockNode[], blocks: NoteBlock[], loaded: Map<NodeKey, string>) {
    nodes.forEach((node, index) => {
      const block = blocks[index]
      if (node.getItemId() !== block.id) node.setItemId(block.id)
      if (node.getKind() !== block.kind) node.setKind(block.kind)
      const done = block.kind === 'checklist' && block.done
      if (node.getDone() !== done) node.setDone(done)
      const content = $contentOf(node)
      if (this.$htmlOf(content) !== block.html) {
        content.clear()
        const inline = $nodesFromInlineHTML(block.html)
        if (inline.length > 0) content.append(...inline)
        loaded.set(content.getKey(), block.html)
      }
      this.$updateInPlace($childBlocks(node), block.children, loaded)
    })
  }

  private $buildBlock(block: NoteBlock, loaded: Map<NodeKey, string>): NoteBlockNode {
    const node = $createNoteBlockNode(block.kind, block.done, block.id)
    const content = $createNoteContentNode()
    const inline = $nodesFromInlineHTML(block.html)
    if (inline.length > 0) content.append(...inline)
    node.append(content)
    loaded.set(content.getKey(), block.html)
    if (block.children.length > 0) $appendChildBlocks(node, block.children.map((child) => this.$buildBlock(child, loaded)))
    return node
  }

  // Serialized inline HTML, reusing the loaded source HTML (or the previous
  // serialization) while the content's nodes are untouched. This keeps no-op
  // round trips byte-identical and typing cheap on long notes.
  private $htmlOf(content: NoteContentNode): string {
    const key = content.getKey()
    const leaves = $contentDescendants(content)
    const cached = this.htmlCache.get(key)
    if (cached && sameNodes(cached.leaves, leaves)) return cached.html
    const html = $serializeInline(content)
    this.htmlCache.set(key, { leaves, html })
    return html
  }

  readBlocks(): NoteBlock[] {
    const editor = this.editor
    if (!editor) return []
    const build = (nodes: NoteBlockNode[]): NoteBlock[] => nodes.map((node) => {
      const content = $readContent(node)
      const key = node.getKey()
      const kind = node.getKind()
      const block: NoteBlock = {
        id: node.getItemId() ?? this.adoptedIds.get(key) ?? null,
        kind,
        html: content ? this.$htmlOf(content) : '',
        done: kind === 'checklist' && node.getDone(),
        children: build($childBlocks(node)),
      }
      this.lastRead.set(block, key)
      return block
    })
    return editor.read(() => build($rootBlocks()))
  }

  adoptIds(assignments: Array<{ block: NoteBlock; id: Id }>): void {
    const editor = this.editor
    if (!editor || assignments.length === 0) return
    const resolved: Array<[NodeKey, Id]> = []
    for (const { block, id } of assignments) {
      const key = this.lastRead.get(block)
      if (key) {
        this.adoptedIds.set(key, id)
        resolved.push([key, id])
      }
    }
    editor.update(() => {
      for (const [key, id] of resolved) {
        const node = $getNodeByKey(key)
        if ($isNoteBlockNode(node)) node.setItemId(id)
      }
    }, { discrete: true, tag: [SILENT_TAG, SKIP_DOM_SELECTION_TAG] })
  }

  // -------------------------------------------------------------------------
  // Caret
  // -------------------------------------------------------------------------

  getCaret(): NoteEditorCaret | null {
    const editor = this.editor
    const root = this.root
    if (!editor || !root) return null
    const domSelection = document.getSelection()
    if (!domSelection?.anchorNode || !root.contains(domSelection.anchorNode)) return null
    return editor.read(() => {
      const selection = $currentRange()
      if (!selection) return null
      const anchor = $blockPoint(selection.anchor)
      const focus = $blockPoint(selection.focus)
      if (!anchor) return null
      const itemId = anchor.block.getItemId() ?? this.adoptedIds.get(anchor.block.getKey())
      if (!itemId) return null
      const start = $publicOffset($contentOf(anchor.block), anchor.offset)
      if (focus && focus.block.is(anchor.block)) {
        const end = $publicOffset($contentOf(focus.block), focus.offset)
        return { itemId, start: Math.min(start, end), end: Math.max(start, end) }
      }
      return { itemId, start, end: start }
    })
  }

  setCaret(caret: NoteEditorCaret): void {
    const editor = this.editor
    if (!editor) return
    if (!this.hasFocus()) this.root?.focus({ preventScroll: true })
    editor.update(() => {
      const target = $blocksInOrder().find((block) => (block.getItemId() ?? this.adoptedIds.get(block.getKey())) === caret.itemId)
      if (!target) return
      this.$revealBlock(target)
      const content = $contentOf(target)
      $selectOffset(target, $internalOffset(content, caret.start), $internalOffset(content, caret.end))
    }, { discrete: true, tag: SILENT_TAG })
  }

  focus(): void {
    const editor = this.editor
    const root = this.root
    if (!editor || !root) return
    const hasSelection = editor.getEditorState().read(() => $currentRange() !== null)
    if (!this.hasFocus()) root.focus({ preventScroll: true })
    if (!hasSelection) {
      editor.update(() => {
        const last = this.lastBlockKey ? $getNodeByKey(this.lastBlockKey) : null
        const target = $isNoteBlockNode(last) && last.isAttached() ? last : $blocksInOrder()[0]
        if (target) $selectEnd(target)
      }, { discrete: true, tag: SILENT_TAG })
    }
  }

  blur(): void {
    this.root?.blur()
  }

  hasFocus(): boolean {
    const root = this.root
    return Boolean(root && document.activeElement && root.contains(document.activeElement))
  }

  isComposing(): boolean {
    return this.composing || Boolean(this.editor?.isComposing())
  }

  updateContext(context: NoteEditorContext): void {
    // Typing replaces the open note, and so the notes array, on every key.
    // Links only read ids and names, so only a change to those relinks.
    const changed = !sameLinkTargets(context.listTemplates, this.context.listTemplates, (template) => template.name)
      || !sameLinkTargets(context.metrics, this.context.metrics, (metric) => metric.name)
      || !sameLinkTargets(context.notes, this.context.notes, (note) => note.title)
    this.context = context
    if (changed) {
      this.segmentCache.clear()
      this.refreshInternalLinks()
    }
  }

  // -------------------------------------------------------------------------
  // Host commands
  // -------------------------------------------------------------------------

  private runCommand(fn: () => void) {
    const editor = this.editor
    if (!editor) return
    editor.update(() => {
      this.pendingSource = 'command'
      fn()
    }, { discrete: true })
  }

  private $targetBlock(): NoteBlockNode | null {
    const selection = $currentRange()
    if (selection) {
      const block = $blockOf(selection.anchor.getNode())
      if (block) return block
    }
    const remembered = this.lastBlockKey ? $getNodeByKey(this.lastBlockKey) : null
    if ($isNoteBlockNode(remembered) && remembered.isAttached()) return remembered
    return $blocksInOrder()[0] ?? null
  }

  // A selection spanning several rows changes every row it touches and keeps
  // the selection, so the rows can be switched again.
  setBlockKind(kind: NoteItemKind): void {
    // A row typed as "- text" drops its now-redundant marker when it becomes
    // a bullet (likewise "# ", "> ", "1. " and "[ ] ").
    const convert = (block: NoteBlockNode) => {
      if (block.getKind() === kind) return
      block.setKind(kind)
      const text = $textWithBreaks($contentOf(block))
      const trigger = MARKDOWN_TRIGGERS.find((candidate) => candidate.kind === kind)
      const match = trigger?.pattern.exec(text)
      if (match) $removeLeadingCharacters($contentOf(block), text.length - match[1].length)
    }
    this.runCommand(() => {
      const selection = $currentRange()
      const edges = selection ? $selectionEdges(selection) : null
      if (edges && !edges.start.block.is(edges.end.block)) {
        for (const block of $blocksBetween(edges.start.block, edges.end.block)) convert(block)
        return
      }
      const block = this.$targetBlock() ?? $ensureAtLeastOneBlock()
      convert(block)
      $selectEnd(block)
    })
  }

  toggleMark(mark: NoteInlineMark): void {
    const editor = this.editor
    if (!editor) return
    editor.update(() => {
      const selection = $currentRange()
      if (!selection) return
      this.pendingSource = 'typing'
      selection.formatText(mark)
    }, { discrete: true })
  }

  toggleChecked(): void {
    this.runCommand(() => this.$toggleSelectedChecks())
  }

  // Mod+D / Mod+Enter: toggle every checklist row the selection touches. A
  // mixed selection is checked first, like the Today list.
  toggleTime(): void {
    this.runCommand(() => {
      this.selectAllMarker = null
      $toggleTimePill()
    })
  }

  private $toggleSelectedChecks() {
    const selection = $currentRange()
    const edges = selection ? $selectionEdges(selection) : null
    const target = this.$targetBlock()
    const touched = edges ? $blocksBetween(edges.start.block, edges.end.block) : target ? [target] : []
    const checks = touched.filter((block) => block.getKind() === 'checklist')
    if (checks.length === 0) return
    const done = checks.some((block) => !block.getDone())
    for (const block of checks) if (block.getDone() !== done) block.setDone(done)
  }

  indent(): void {
    this.runCommand(() => this.$indentOrOutdent(false))
  }

  outdent(): void {
    this.runCommand(() => this.$indentOrOutdent(true))
  }

  moveBlock(direction: 'up' | 'down'): void {
    this.runCommand(() => this.$moveCurrent(direction))
  }

  selectAll(): void {
    this.editor?.update(() => {
      this.$selectAll()
    }, { discrete: true })
  }

  getSelectionState(): NoteEditorSelectionState {
    return this.selectionState
  }

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  private registerNormalization(editor: LexicalEditor): () => void {
    return mergeRegister(
      // Lexical creates plain paragraphs in a few edge cases (e.g. typing
      // with the caret on the root); fold them into note blocks.
      editor.registerNodeTransform(ParagraphNode, (paragraph) => {
        const children = paragraph.getChildren()
        if ($isNoteContentNode(paragraph.getParent())) {
          for (const child of children) paragraph.insertBefore(child)
          paragraph.remove()
          return
        }
        const block = $createBlock('paragraph')
        if (children.length > 0) $contentOf(block).append(...children)
        paragraph.replace(block)
      }),
      editor.registerNodeTransform(RootNode, (root) => {
        for (const child of root.getChildren()) {
          if ($isNoteBlockNode(child)) continue
          const block = $createBlock('paragraph')
          child.insertBefore(block)
          if ($isNoteContentNode(child)) {
            $contentOf(block).replace(child)
          } else if ($isElementNode(child) && !child.isInline()) {
            const kids = child.getChildren()
            if (kids.length > 0) $contentOf(block).append(...kids)
            child.remove()
          } else {
            $contentOf(block).append(child)
          }
        }
      }),
      editor.registerNodeTransform(NoteBlockNode, (block) => {
        const children = block.getChildren()
        if (!$isNoteContentNode(children[0])) {
          const content = $createNoteContentNode()
          if (children[0]) children[0].insertBefore(content)
          else block.append(content)
        }
        const content = $contentOf(block)
        for (const child of block.getChildren().slice(1)) {
          if ($isNoteChildrenNode(child)) continue
          if ($isNoteContentNode(child)) {
            const stray = child.getChildren()
            if (stray.length > 0) content.append(...stray)
            child.remove()
          } else if ($isNoteBlockNode(child)) {
            $appendChildBlocks(block, [child])
          } else content.append(child)
        }
        const containers = block.getChildren().filter($isNoteChildrenNode)
        for (const extra of containers.slice(0, -1)) {
          const last = containers[containers.length - 1]
          const first = last.getFirstChild()
          for (const moved of extra.getChildren()) {
            if (first) first.insertBefore(moved)
            else last.append(moved)
          }
          extra.remove()
        }
        const container = containers[containers.length - 1]
        if (container && !container.is(block.getLastChild())) block.append(container)
      }),
      editor.registerNodeTransform(NoteChildrenNode, (container) => {
        const parent = container.getParent()
        if (!$isNoteBlockNode(parent)) {
          for (const child of container.getChildren()) container.insertBefore(child)
          container.remove()
          return
        }
        for (const child of container.getChildren()) {
          if ($isNoteBlockNode(child)) continue
          const block = $createBlock('paragraph')
          child.insertBefore(block)
          if ($isElementNode(child) && !child.isInline()) {
            const kids = child.getChildren()
            if (kids.length > 0) $contentOf(block).append(...kids)
            child.remove()
          } else $contentOf(block).append(child)
        }
        $pruneContainer(container)
      }),
      editor.registerNodeTransform(NoteContentNode, (content) => {
        if ($isNoteBlockNode(content.getParent())) return
        const block = $createNoteBlockNode('paragraph')
        content.insertBefore(block)
        block.append(content)
      }),
      editor.registerNodeTransform(NoteTextNode, (text) => {
        const format = text.getFormat()
        if (format & ~ALLOWED_FORMATS) text.setFormat(format & ALLOWED_FORMATS)
        if (text.getStyle()) text.setStyle('')
      }),
    )
  }

  private registerCommands(editor: LexicalEditor): () => void {
    return mergeRegister(
      editor.registerCommand(KEY_DOWN_COMMAND, (event) => this.handleKeyDown(event), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(INSERT_PARAGRAPH_COMMAND, () => this.$handleEnter(), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(INSERT_LINE_BREAK_COMMAND, () => this.$handleLineBreak(), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(DELETE_CHARACTER_COMMAND, (isBackward) => this.$handleDelete(isBackward, 'character'), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(DELETE_WORD_COMMAND, (isBackward) => this.$handleDelete(isBackward, 'word'), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(DELETE_LINE_COMMAND, (isBackward) => this.$handleDelete(isBackward, 'line'), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(REMOVE_TEXT_COMMAND, () => this.$handleRangeRemoval(), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(CONTROLLED_TEXT_INSERTION_COMMAND, () => {
        // Typing over a cross-block or row selection: replace the range first,
        // then let Lexical insert the text at the collapsed caret.
        this.$collapseMultiBlockRange()
        return false
      }, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(FORMAT_TEXT_COMMAND, (format: TextFormatType) => {
        if (format !== 'bold' && format !== 'italic' && format !== 'underline' && format !== 'strikethrough') return true
        this.pendingSource = 'typing'
        return false
      }, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(PASTE_COMMAND, (event) => this.$handlePaste(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(COPY_COMMAND, (event) => this.$handleCopy(event, false), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(CUT_COMMAND, (event) => this.$handleCopy(event, true), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(SELECT_ALL_COMMAND, () => {
        this.$selectAll()
        return true
      }, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(INSERT_TAB_COMMAND, () => true, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(INDENT_CONTENT_COMMAND, () => true, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(OUTDENT_CONTENT_COMMAND, () => true, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(UNDO_COMMAND, () => {
        this.callbacks?.onUndo()
        return true
      }, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(REDO_COMMAND, () => {
        this.callbacks?.onRedo()
        return true
      }, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(SELECTION_CHANGE_COMMAND, () => {
        this.$normalizeSelection()
        return false
      }, COMMAND_PRIORITY_CRITICAL),
    )
  }

  private attachDOMListeners(root: HTMLDivElement) {
    const listen = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      root.addEventListener(type, listener as EventListener, options)
      this.teardown.push(() => root.removeEventListener(type, listener as EventListener, options))
    }
    listen('beforeinput', (event) => {
      this.lastInputType = event.inputType
    }, { capture: true })
    listen('compositionstart', () => {
      this.composing = true
    })
    listen('compositionend', () => {
      this.composing = false
      setTimeout(() => {
        if (!this.editor || this.composing) return
        if (this.trySpaceIndent(this.editor.getEditorState())) return
        this.callbacks?.onDocumentChanged('typing')
        this.callbacks?.onCompositionEnd()
      }, 0)
    })
    listen('mousedown', (event) => {
      const target = event.target as HTMLElement
      // A checkbox press keeps the caret / row selection where it is.
      if (target.closest('.note-check, .note-collapse')) event.preventDefault()
    }, { capture: true })
    listen('click', (event) => this.handleClick(event), { capture: true })
    listen('mousemove', (event) => {
      this.pointer = { x: event.clientX, y: event.clientY }
      this.trackLinkHover(event)
    })
    listen('mouseleave', () => {
      this.pointer = null
    })
    listen('focus', () => {
      if (this.slashBlurTimer) clearTimeout(this.slashBlurTimer)
      this.callbacks?.onFocus()
    })
    listen('blur', (event) => {
      const next = event.relatedTarget
      if (next instanceof Node && root.contains(next)) return
      if (this.slashBlurTimer) clearTimeout(this.slashBlurTimer)
      this.slashBlurTimer = setTimeout(() => this.slash?.close(), 150)
      this.callbacks?.onBlur()
    })
    listen('keydown', (event) => {
      const check = (event.target as HTMLElement).closest?.('.note-check')
      if (!check) return
      // Space toggles the checkbox natively. Tab belongs to block editing even
      // when focus is inside this noneditable control (especially in WebKit).
      event.stopPropagation()
      if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        this.editor?.update(() => {
          const block = $blockOf($getNearestNodeFromDOMNode(check))
          if (!block) return
          $selectOffset(block, 0)
          this.pendingSource = 'command'
          this.selectAllMarker = null
          this.$indentOrOutdent(event.shiftKey)
        }, { discrete: true })
        root.focus()
      }
    }, { capture: true })
    const balancepaste = (event: Event) => {
      const detail = (event as CustomEvent<{ plainText?: string | null; html?: string | null }>).detail
      if (!detail) return
      const html = detail.html
        ? linkifyExternalURLs(detail.html)
        : detail.plainText ? linkifyExternalURLs(escapeHTML(detail.plainText).replace(/\r?\n/g, '<br>')) : ''
      if (!html) return
      this.editor?.update(() => {
        this.$syncSelectionFromDOM()
        const selection = this.$ensureRange()
        if (!selection) return
        this.pendingSource = 'paste'
        this.$collapseMultiBlockRange()
        this.$insertInlineHTML(html)
      }, { discrete: true })
    }
    root.addEventListener('balancepaste', balancepaste)
    this.teardown.push(() => root.removeEventListener('balancepaste', balancepaste))
    const reposition = () => this.slash?.position()
    window.addEventListener('resize', reposition)
    // Phones scroll the page, not the note, to keep the caret above the keyboard.
    document.addEventListener('scroll', reposition, { passive: true })
    this.teardown.push(() => {
      window.removeEventListener('resize', reposition)
      document.removeEventListener('scroll', reposition)
    })
  }

  // -------------------------------------------------------------------------
  // Update listener: emit changes, decorate derived DOM state
  // -------------------------------------------------------------------------

  private handleUpdate({ editorState, dirtyElements, dirtyLeaves, tags }: {
    editorState: EditorState
    dirtyElements: Map<NodeKey, boolean>
    dirtyLeaves: Set<NodeKey>
    tags: Set<string>
  }) {
    const source = this.pendingSource ?? 'typing'
    this.pendingSource = null
    const merge = this.pendingMerge ?? undefined
    this.pendingMerge = null
    const inputType = this.lastInputType
    this.lastInputType = null
    const silent = tags.has(SILENT_TAG)
    const changed = dirtyElements.size > 0 || dirtyLeaves.size > 0

    editorState.read(() => {
      const selection = $currentRange()
      if (selection) {
        const edges = $selectionEdges(selection)
        if (edges) {
          this.$revealBlock(edges.anchor.block)
          this.$revealBlock(edges.focus.block)
        }
      }
      this.$decorate(changed ? dirtyElements : null)
    })

    if (!silent && changed && !this.isComposing()) {
      if (inputType === 'insertText' || inputType === 'insertCompositionText') {
        if (this.trySpaceIndent(editorState)) return
      }
      if (inputType === 'insertText' && this.tryAutoformat(editorState)) return
      this.callbacks?.onDocumentChanged(source, merge)
    }
    if (changed) this.refreshInternalLinks()
    editorState.read(() => {
      this.$updateSlashMenu()
      this.$emitSelectionState()
    })
    if (!silent && !tags.has(SKIP_SCROLL_INTO_VIEW_TAG)) this.revealCaretBelowToolbar()
  }

  private revealCaretBelowToolbar() {
    const root = this.root
    const selection = document.getSelection()
    if (!root || document.activeElement !== root || !selection?.isCollapsed
      || !selection.rangeCount || !root.contains(selection.focusNode)) return
    const toolbar = root.closest('.note-document')?.querySelector<HTMLElement>('[data-note-editor-toolbar]')
    // The mobile keyboard toolbar is portalled below the editor instead.
    if (!toolbar || getComputedStyle(toolbar).position !== 'sticky') return
    const range = selection.getRangeAt(0)
    const caret = range.getBoundingClientRect()
    if (!caret.height) return
    const visibleTop = toolbar.getBoundingClientRect().bottom + 8
    if (caret.top >= visibleTop) return

    // Lexical already reveals the caret at the scroller's edges. Its top edge
    // excludes the sticky toolbar, so finish that scroll using the live bar
    // height and caret rectangle (including the larger heading typography).
    const scroller = scrollParent(root)
    if (scroller) scroller.scrollTop -= (visibleTop - caret.top) / (scroller.currentCSSZoom || 1)
  }

  // Derived attributes that depend on neighbours (depth, numbering), text
  // (aria-label, placeholder), and the selection (caret row, row selection).
  // With `dirty` (an update's dirty elements), blocks Lexical left untouched
  // whose place in the outline is unchanged keep their decoration, so typing
  // costs one block instead of the whole note.
  private $decorate(dirty: ReadonlyMap<NodeKey, boolean> | null = null) {
    const editor = this.editor
    const root = this.root
    if (!editor || !root) return
    const selection = $currentRange()
    const edges = selection ? $selectionEdges(selection) : null
    const rows = this.$rowSelection(selection, edges)
    const rowKeys = new Set(rows?.map((row) => row.getKey()) ?? [])
    const caretKey = edges && edges.anchor.block.is(edges.focus.block) ? edges.anchor.block.getKey() : null
    const blocks = $rootBlocks()
    const single = blocks.length === 1 && $childBlocks(blocks[0]).length === 0
    root.classList.toggle('note-single-block', single)
    root.classList.toggle('lexical-row-selection', rowKeys.size > 0)
    root.classList.toggle('lexical-cross-block', Boolean(edges && !edges.anchor.block.is(edges.focus.block) && rowKeys.size === 0))

    const visit = (list: NoteBlockNode[], depth: number) => {
      let number = 0
      for (const block of list) {
        const dom = editor.getElementByKey(block.getKey())
        const kind = block.getKind()
        number = kind === 'numbered' ? number + 1 : 0
        const children = $childBlocks(block)
        const key = block.getKey()
        const collapsed = children.length > 0 && this.$isCollapsed(block)
        const placement = `${depth}|${number}|${collapsed}|${key === caretKey}|${rowKeys.has(key)}`
        if (dom && dirty && !dirty.has(key) && this.decorated.get(dom) === placement) {
          visit(children, depth + 1)
          continue
        }
        if (dom) {
          this.decorated.set(dom, placement)
          setData(dom, 'noteItemDepth', String(depth))
          const content = $readContent(block)
          const text = content ? $plainText(content) : ''
          const empty = !content || (text === '' && !$hasEmbed(content) && !content.getChildren().some($isLineBreakNode))
          setAttr(dom, 'aria-label', `Note block: ${text.trim() ? text : 'Empty'}`)
          const blockDom = dom.firstElementChild as HTMLElement | null
          if (kind === 'numbered') {
            setData(dom, 'noteItemNumber', String(number))
            if (blockDom) setData(blockDom, 'noteItemNumber', String(number))
          } else {
            setData(dom, 'noteItemNumber', null)
            if (blockDom) setData(blockDom, 'noteItemNumber', null)
          }
          const textDom = blockDom?.querySelector<HTMLElement>(':scope > .note-text')
          if (textDom) setData(textDom, 'placeholder', empty ? (kind === 'heading' ? 'Heading' : 'Type / for styles') : null)
          const hasChildren = children.length > 0
          dom.classList.toggle('note-collapsed', collapsed)
          const childrenDom = dom.querySelector<HTMLElement>(':scope > .note-children')
          if (childrenDom) setData(childrenDom, 'findCollapsed', collapsed ? this.$collapseId(block) : null)
          const toggle = blockDom?.querySelector<HTMLButtonElement>(':scope > .note-collapse')
          if (toggle) {
            toggle.hidden = !hasChildren
            setAttr(toggle, 'aria-label', collapsed ? 'Show children' : 'Hide children')
            setAttr(toggle, 'aria-expanded', String(!collapsed))
          }
          const check = blockDom?.querySelector<HTMLInputElement>(':scope > input.note-check')
          if (check) syncCheckbox(check, block.getDone())
          dom.classList.toggle('note-empty-block', empty)
          dom.classList.toggle('note-caret-block', key === caretKey)
          dom.classList.toggle('note-multi-selected', rowKeys.has(key))
        }
        visit(children, depth + 1)
      }
    }
    visit(blocks, 0)
  }

  private $collapseId(block: NoteBlockNode): string {
    return block.getItemId() ?? this.adoptedIds.get(block.getKey()) ?? block.getKey()
  }

  private $isCollapsed(block: NoteBlockNode): boolean {
    const id = this.$collapseId(block)
    return this.collapsedIds.has(id) && !this.findRevealed.has(id)
  }

  // Checks the saved state, so moving the caret into a block find revealed
  // keeps it open after find closes.
  private $revealBlock(block: NoteBlockNode) {
    for (const parent of block.getParents()) {
      if ($isNoteBlockNode(parent) && this.collapsedIds.has(this.$collapseId(parent))) {
        setNoteItemCollapsed(this.$collapseId(parent), false)
      }
    }
  }

  private $setCollapsed(block: NoteBlockNode, collapsed: boolean) {
    const selection = $currentRange()
    if (collapsed && selection) {
      const edges = $selectionEdges(selection)
      if (edges && [edges.anchor.block, edges.focus.block].some((edge) =>
        edge.getParents().some((parent) => parent.is(block)))) $selectEnd(block)
    }
    if (collapsed) forgetFindReveal(this.$collapseId(block))
    setNoteItemCollapsed(this.$collapseId(block), collapsed)
  }

  private $toggleChildren() {
    const selection = $currentRange()
    if (!selection) return
    const edges = $selectionEdges(selection)
    if (!edges) return
    const rows = this.$rowSelection(selection, edges)
    if (rows && rows.length > 1) {
      const parents = rows.filter((block) => $childBlocks(block).length > 0)
      const collapse = parents.some((block) => !this.$isCollapsed(block))
      for (const block of parents) this.$setCollapsed(block, collapse)
      return
    }
    const block = edges.focus.block
    const target = $childBlocks(block).length > 0 ? block : $parentBlock(block)
    if (target) this.$setCollapsed(target, !this.$isCollapsed(target))
  }

  private $visibleBlocks(): NoteBlockNode[] {
    return $blocksInOrder().filter((block) => !block.getParents().some((parent) =>
      $isNoteBlockNode(parent) && this.$isCollapsed(parent)))
  }

  // On touch screens, which have no Tab key, spaces typed into an empty list
  // row indent it one level each instead of being written.
  private trySpaceIndent(editorState: EditorState): boolean {
    if (!isTouchScreen()) return false
    const plan = editorState.read(() => {
      const selection = $currentRange()
      if (!selection || !selection.isCollapsed()) return null
      const point = $blockPoint(selection.anchor)
      if (!point || !isListKind(point.block.getKind())) return null
      const content = $readContent(point.block)
      if (!content || $hasEmbed(content)) return null
      const spaces = /^[ \u00a0]+$/.exec($textWithBreaks(content))
      return spaces ? { key: point.block.getKey(), count: spaces[0].length } : null
    })
    if (!plan) return false
    this.editor?.update(() => {
      const block = $getNodeByKey(plan.key)
      if (!$isNoteBlockNode(block)) return
      this.pendingSource = 'command'
      $contentOf(block).clear()
      for (let level = 0; level < plan.count; level++) $indentBlock(block)
      $selectOffset(block, 0)
    })
    return true
  }

  private tryAutoformat(editorState: EditorState): boolean {
    const plan = editorState.read(() => {
      const selection = $currentRange()
      if (!selection || !selection.isCollapsed()) return null
      const point = $blockPoint(selection.anchor)
      if (!point) return null
      const content = $readContent(point.block)
      if (!content || $hasEmbed(content)) return null
      const text = $textWithBreaks(content)
      for (const trigger of MARKDOWN_TRIGGERS) {
        const match = trigger.pattern.exec(text)
        if (!match) continue
        if (trigger.kind === 'numbered' && point.block.getKind() === 'heading') return null
        return { key: point.block.getKey(), kind: trigger.kind, marker: text.length - match[1].length, caret: point.offset }
      }
      return null
    })
    if (!plan) return this.tryInlineCode(editorState)
    this.editor?.update(() => {
      const block = $getNodeByKey(plan.key)
      if (!$isNoteBlockNode(block)) return
      this.pendingSource = 'typing'
      block.setKind(plan.kind)
      if (plan.kind === 'checklist') block.setDone(false)
      $removeLeadingCharacters($contentOf(block), plan.marker)
      $selectOffset(block, Math.max(0, plan.caret - plan.marker))
    })
    return true
  }

  // `text` becomes code when its closing backtick is typed; the caret stays
  // after it with code off, so the next characters are plain again.
  private tryInlineCode(editorState: EditorState): boolean {
    const plan = editorState.read(() => {
      const selection = $currentRange()
      if (!selection || !selection.isCollapsed() || selection.hasFormat('code')) return null
      const point = $blockPoint(selection.anchor)
      if (!point) return null
      const content = $contentOf(point.block)
      const open = inlineCodeOpening($caretText(content).slice(0, point.offset))
      if (open === null) return null
      const opening = $pointAtOffset(content, open + 1)
      const node = $getNodeByKey(opening.key)
      if ($isTextNode(node) && node.hasFormat('code')) return null
      return { key: point.block.getKey(), open, caret: point.offset }
    })
    if (!plan) return false
    this.editor?.update(() => {
      const block = $getNodeByKey(plan.key)
      if (!$isNoteBlockNode(block)) return
      this.pendingSource = 'code'
      $removeInlineRange(block, plan.caret - 1, plan.caret)
      $removeInlineRange(block, plan.open, plan.open + 1)
      const end = plan.caret - 2
      for (const node of $selectOffset(block, plan.open, end).extract()) {
        if ($isTextNode(node)) node.setFormat(node.getFormat() | FORMAT_CODE)
      }
      $selectOffset(block, end).setFormat(0)
    })
    return true
  }

  // Inline code at the start or end of a line has no plain text beside it to
  // type into, so the caret has two states there: an arrow pointing out of
  // the code turns code off without moving, and one pointing back in turns it on.
  private $toggleCodeAtEdge(forward: boolean): boolean {
    const selection = $currentRange()
    if (!selection || !selection.isCollapsed() || selection.anchor.type !== 'text') return false
    const node = selection.anchor.getNode()
    if (!$isTextNode(node) || !node.hasFormat('code')) return false
    const atEnd = selection.anchor.offset === node.getTextContentSize()
    if (!atEnd && selection.anchor.offset !== 0) return false
    const outside = atEnd ? node.getNextSibling() : node.getPreviousSibling()
    if ($isTextNode(outside)) return false
    const inCode = selection.hasFormat('code')
    if (forward === atEnd ? !inCode : inCode) return false
    selection.setFormat(inCode ? node.getFormat() & ~FORMAT_CODE : node.getFormat())
    return true
  }

  private $emitSelectionState() {
    const selection = $currentRange()
    if (!selection || !this.hasFocus()) return
    const edges = $selectionEdges(selection)
    if (!edges) return
    this.lastBlockKey = edges.anchor.block.getKey()
    const marks = { bold: false, italic: false, underline: false, strikethrough: false }
    if (selection.isCollapsed()) {
      marks.bold = selection.hasFormat('bold')
      marks.italic = selection.hasFormat('italic')
      marks.underline = selection.hasFormat('underline')
      marks.strikethrough = selection.hasFormat('strikethrough')
    } else {
      const texts = selection.getNodes().filter((node) => $isTextNode(node) && node.getTextContentSize() > 0) as NoteTextNode[]
      const all = (flag: number) => texts.length > 0 && texts.every((node) => (node.getFormat() & flag) !== 0)
      marks.bold = all(1)
      marks.italic = all(2)
      marks.underline = all(8)
      marks.strikethrough = all(4)
    }
    const state: NoteEditorSelectionState = {
      activeKind: edges.anchor.block.getKind(),
      marks,
      multiBlock: !edges.anchor.block.is(edges.focus.block),
    }
    const signature = `${state.activeKind}|${marks.bold}${marks.italic}${marks.underline}${marks.strikethrough}|${state.multiBlock}|${this.getCaretSignature(edges)}`
    this.selectionState = state
    if (signature === this.selectionSignature) return
    this.selectionSignature = signature
    this.callbacks?.onSelectionChanged(state)
  }

  private getCaretSignature(edges: EdgeInfo): string {
    return `${edges.anchor.block.getKey()}:${edges.anchor.offset}:${edges.focus.block.getKey()}:${edges.focus.offset}`
  }

  // -------------------------------------------------------------------------
  // Selection model
  // -------------------------------------------------------------------------

  private selectionMarker(selection: RangeSelection): string {
    return `${selection.anchor.key}:${selection.anchor.offset}:${selection.focus.key}:${selection.focus.offset}`
  }

  // Row selection (contract section D): a multi-block range where either end
  // is a list row, or the whole document after Mod+A twice.
  private $rowSelection(selection: RangeSelection | null = $currentRange(), edges: EdgeInfo | null = selection ? $selectionEdges(selection) : null): NoteBlockNode[] | null {
    if (!selection || !edges || selection.isCollapsed()) return null
    const selectAll = this.selectAllMarker !== null && this.selectAllMarker === this.selectionMarker(selection)
    if (!selectAll && this.selectAllMarker !== null) this.selectAllMarker = null
    if (edges.anchor.block.is(edges.focus.block)) return null
    if (!selectAll && !isListKind(edges.anchor.block.getKind()) && !isListKind(edges.focus.block.getKind())) return null
    return $blocksBetween(edges.start.block, edges.end.block)
  }

  private $isMultiBlock(selection: RangeSelection | null): boolean {
    if (!selection || selection.isCollapsed()) return false
    const edges = $selectionEdges(selection)
    return Boolean(edges && !edges.anchor.block.is(edges.focus.block))
  }

  // Replace a cross-block / row selection with a collapsed caret at its start
  // (text semantics). Returns true if something was removed.
  private $collapseMultiBlockRange(): boolean {
    const selection = $currentRange()
    if (!selection || selection.isCollapsed()) return false
    const edges = $selectionEdges(selection)
    if (!edges || edges.start.block.is(edges.end.block)) return false
    const rows = this.$rowSelection(selection, edges)
    this.selectAllMarker = null
    if (rows) {
      $deleteTextRange({ block: edges.start.block, offset: 0 }, { block: edges.end.block, offset: $caretLength($contentOf(edges.end.block)) })
    } else {
      $deleteTextRange(edges.start, edges.end)
    }
    return true
  }

  private $selectAll() {
    const selection = $currentRange()
    const blocks = $blocksInOrder()
    if (blocks.length === 0) return
    const edges = selection ? $selectionEdges(selection) : null
    const block = edges?.anchor.block ?? blocks[0]
    const length = $caretLength($contentOf(block))
    const wholeBlock = edges && edges.start.block.is(block) && edges.end.block.is(block) && edges.start.offset === 0 && edges.end.offset === length
    if (blocks.length > 1 && wholeBlock) {
      const last = blocks[blocks.length - 1]
      const first = blocks[0]
      const next = $selectOffset(first, 0)
      const end = $selectOffset(last, $caretLength($contentOf(last)))
      const all = next.clone()
      all.focus.set(end.focus.key, end.focus.offset, end.focus.type)
      $setSelection(all)
      this.selectAllMarker = this.selectionMarker(all)
      return
    }
    this.selectAllMarker = null
    $selectOffset(block, 0, length)
  }

  // Keep the caret inside block content (never on the root or containers).
  private $normalizeSelection() {
    const selection = $currentRange()
    if (!selection) return
    for (const point of [selection.anchor, selection.focus]) {
      const node = point.getNode()
      if ($isNoteContentNode(node) || $isTextNode(node) || (!$isNoteBlockNode(node) && !$isNoteChildrenNode(node) && node.getType() !== 'root')) continue
      let block: NoteBlockNode | null = null
      let atEnd = false
      if ($isNoteBlockNode(node)) {
        block = node
        atEnd = point.offset > 0
        if (atEnd) {
          const descendants = [node, ...$blocksInOrder().filter((candidate) => candidate.getParents().some((parent) => parent.is(node)))]
          block = descendants[descendants.length - 1]
        }
      } else {
        const children = ($isElementNode(node) ? node.getChildren() : []).filter($isNoteBlockNode)
        const index = Math.min(point.offset, children.length - 1)
        block = children[index] ?? null
        atEnd = point.offset >= children.length
      }
      if (!block) continue
      const content = $contentOf(block)
      const offset = atEnd ? $caretLength(content) : 0
      const leaves = $inlineLeaves(content)
      const leaf = leaves.find((candidate) => $isTextNode(candidate.node) && offset >= candidate.start && offset <= candidate.end)
      if (leaf) point.set(leaf.node.getKey(), offset - leaf.start, 'text')
      else point.set(content.getKey(), atEnd ? content.getChildrenSize() : 0, 'element')
    }
  }

  // Lexical applies DOM selection changes asynchronously; commands that act on
  // the selection (copy right after Shift+Arrow, etc.) sync it first.
  private $syncSelectionFromDOM() {
    const editor = this.editor
    const root = this.root
    const dom = document.getSelection()
    if (!editor || !root || !dom || dom.rangeCount === 0 || !dom.anchorNode || !dom.focusNode) return
    if (!root.contains(dom.anchorNode) || !root.contains(dom.focusNode)) return
    const next = $createRangeSelectionFromDom(dom, editor)
    if (!next) return
    const current = $currentRange()
    if (current && current.anchor.is(next.anchor) && current.focus.is(next.focus)) return
    $setSelection(next)
  }

  private $ensureRange(): RangeSelection | null {
    const selection = $currentRange()
    if (selection) return selection
    const target = this.$targetBlock()
    return target ? $selectEnd(target) : null
  }

  // -------------------------------------------------------------------------
  // Keyboard
  // -------------------------------------------------------------------------

  private handleKeyDown(event: KeyboardEvent): boolean {
    // The app consumed it (undo/redo, search, find, navigation…).
    if (event.defaultPrevented) return true
    if ((event.target as HTMLElement | null)?.closest?.('.note-check')) return true
    const editor = this.editor
    if (!editor) return false
    const mod = event.metaKey || event.ctrlKey
    const plain = !mod && !event.altKey && !event.shiftKey
    if (!event.isComposing && !this.isComposing()) this.$syncSelectionFromDOM()

    if (mod && !event.altKey && event.shiftKey && event.code === 'KeyS') {
      event.preventDefault()
      this.toggleMark('strikethrough')
      return true
    }

    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r') {
      event.preventDefault()
      if (!event.repeat) this.$toggleChildren()
      return true
    }

    if (isQuoteKey(event)) {
      const selection = $currentRange()
      const edges = selection && !selection.isCollapsed() ? $selectionEdges(selection) : null
      if (edges) {
        event.preventDefault()
        this.pendingSource = 'quote'
        const backward = selection!.isBackward()
        $selectOffset(edges.end.block, edges.end.offset).insertText(event.key)
        $selectOffset(edges.start.block, edges.start.offset).insertText(event.key)
        const start = $selectOffset(edges.start.block, edges.start.offset + 1).clone()
        const endOffset = edges.end.offset + (edges.start.block.is(edges.end.block) ? 1 : 0)
        const end = $selectOffset(edges.end.block, endOffset)
        const next = backward ? end.clone() : start
        const focus = backward ? start.anchor : end.anchor
        next.focus.set(focus.key, focus.offset, focus.type)
        $setSelection(next)
        return true
      }
    }

    if (isBacktickKey(event)) {
      const selection = $currentRange()
      if (selection && !selection.isCollapsed()) {
        event.preventDefault()
        this.pendingSource = 'code'
        selection.formatText('code')
        return true
      }
    }

    if (this.slash?.isOpen) {
      if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        this.slash.move(event.key === 'ArrowDown' ? 1 : -1)
        return true
      }
      if (plain && event.key === 'Enter' && !event.isComposing) {
        event.preventDefault()
        this.slash.apply()
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        // Closes only this menu, not a modal around the editor.
        event.stopPropagation()
        this.dismissSlash()
        return true
      }
    }

    // Alt+G opens the link at the caret, else the one under the pointer.
    if (event.altKey && !mod && !event.shiftKey && event.code === 'KeyG' && this.openLinkAtCursor()) {
      event.preventDefault()
      return true
    }

    if ($handleTimePillKey(event, (merge) => {
      this.pendingSource = 'command'
      this.pendingMerge = merge
      this.selectAllMarker = null
    })) return true

    if (event.key === 'Tab' && !mod && !event.altKey) {
      event.preventDefault()
      if (event.shiftKey && editor.getEditorState().read(() => this.$isAtTopWithNothingToOutdent())) {
        this.callbacks?.onExitToTitle()
        return true
      }
      editor.update(() => {
        this.pendingSource = 'command'
        this.selectAllMarker = null
        this.$indentOrOutdent(event.shiftKey)
      })
      return true
    }

    if (mod && !event.altKey && !event.shiftKey && (event.key.toLowerCase() === 'd' || event.key === 'Enter') && !event.isComposing) {
      event.preventDefault()
      editor.update(() => {
        this.pendingSource = 'command'
        this.$toggleSelectedChecks()
      })
      return true
    }

    // Alt+Up/Down, or Cmd+Ctrl+Up/Down as in many text editors, moves the line.
    const moveLine = !event.shiftKey && (event.altKey ? !mod : event.metaKey && event.ctrlKey)
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && moveLine) {
      event.preventDefault()
      editor.update(() => {
        this.pendingSource = 'command'
        this.selectAllMarker = null
        this.$moveCurrent(event.key === 'ArrowUp' ? 'up' : 'down')
      })
      return true
    }

    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      // Meta+Up/Down jump to the adjacent block (P-28).
      event.preventDefault()
      editor.update(() => {
        const selection = $currentRange()
        if (!selection) return
        const point = $blockPoint(selection.focus)
        if (!point) return
        const order = this.$visibleBlocks()
        const index = order.findIndex((block) => block.is(point.block))
        const target = order[index + (event.key === 'ArrowUp' ? -1 : 1)]
        if (target) $selectOffset(target, Math.min(point.offset, $caretLength($contentOf(target))))
      })
      return true
    }

    if (event.key === 'Escape') {
      const handled = editor.getEditorState().read(() => {
        const selection = $currentRange()
        return Boolean(selection && this.$isMultiBlock(selection))
      })
      if (handled) {
        event.preventDefault()
        editor.update(() => {
          const selection = $currentRange()
          if (!selection) return
          const edges = $selectionEdges(selection)
          this.selectAllMarker = null
          if (edges) $selectOffset(edges.end.block, edges.end.offset)
        })
      }
      // Never let rich-text blur the editor on Escape.
      return true
    }

    if (plain && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && this.$toggleCodeAtEdge(event.key === 'ArrowRight')) {
      event.preventDefault()
      return true
    }

    // Keep a physical Shift+Enter as a soft break when the device also has
    // a touch keyboard that uses beforeinput line breaks for plain Enter.
    if (event.key === 'Enter' && event.shiftKey && !mod && !event.altKey
      && !event.isComposing && !this.isComposing() && isTouchScreen()) {
      event.preventDefault()
      return editor.dispatchCommand(INSERT_LINE_BREAK_COMMAND, false)
    }

    // Plain arrows clear a row selection first; the caret then moves natively.
    if (plain && event.key.startsWith('Arrow') && this.selectAllMarker) this.selectAllMarker = null
    return false
  }

  // Shift+Tab in the first root block (not a list, so outdent is a no-op)
  // moves focus up into the title.
  private $isAtTopWithNothingToOutdent(): boolean {
    const selection = $currentRange()
    if (!selection || this.$isMultiBlock(selection)) return false
    const point = $blockPoint(selection.focus)
    if (!point) return false
    const { block } = point
    if ($parentBlock(block) || isListKind(block.getKind())) return false
    const first = $blocksInOrder()[0]
    return first != null && first.is(block)
  }

  // Every row the selection touches moves together. Descendants travel with a
  // selected ancestor, so only the topmost selected rows move; a row whose
  // previous sibling is a selected row that could not indent stays put, which
  // keeps the rows' relative depths.
  private $indentOrOutdent(outdent: boolean) {
    const selection = $currentRange()
    if (!selection) return
    const edges = $selectionEdges(selection)
    if (!edges) return
    const rows = $blocksBetween(edges.start.block, edges.end.block)
    const selected = new Set(rows.map((row) => row.getKey()))
    const tops = rows.filter((row) => !selected.has($parentBlock(row)?.getKey() ?? ''))
    let changed = false
    if (outdent) {
      const nested = tops.filter((row) => $parentBlock(row))
      if (nested.length > 0) {
        for (const row of nested) changed = $outdentBlock(row) || changed
      } else {
        for (const row of tops) {
          if (!isListKind(row.getKind())) continue
          row.setKind('paragraph')
          changed = true
        }
      }
    } else {
      for (const row of tops) {
        const previous = row.getPreviousSibling()
        if ($isNoteBlockNode(previous) && !selected.has(previous.getKey())) changed = $indentBlock(row) || changed
      }
    }
    if (changed) $selectPoints(edges.anchor, edges.focus)
  }

  // Every row the selection touches moves together, past the neighbouring
  // sibling of the group. Rows at mixed depths move as their ancestors at the
  // shallowest selected depth. A selection ending at the start of a row
  // leaves that row out.
  private $moveCurrent(direction: 'up' | 'down') {
    const selection = $currentRange()
    if (!selection) return
    const edges = $selectionEdges(selection)
    if (!edges) return
    if (edges.start.block.is(edges.end.block)) {
      $moveBlock(edges.focus.block, direction)
      if (selection.isCollapsed()) $selectEnd(edges.focus.block)
      else $selectPoints(edges.anchor, edges.focus)
      return
    }
    let rows = $blocksBetween(edges.start.block, edges.end.block)
    if (edges.end.offset === 0) rows = rows.slice(0, -1)
    const depth = Math.min(...rows.map($depthOf))
    const group: NoteBlockNode[] = []
    for (const row of rows) {
      let top = row
      while ($depthOf(top) > depth) top = $parentBlock(top)!
      if (!group.some((block) => block.is(top))) group.push(top)
    }
    const first = group[0]
    const last = group[group.length - 1]
    if (direction === 'up') {
      const previous = first.getPreviousSibling()
      if (!$isNoteBlockNode(previous)) return
      last.insertAfter(previous)
    } else {
      const next = last.getNextSibling()
      if (!$isNoteBlockNode(next)) return
      first.insertBefore(next)
    }
    $selectPoints(edges.anchor, edges.focus)
  }

  // Enter (P-21). Also reached from beforeinput insertParagraph (Safari/iOS).
  private $handleEnter(): boolean {
    const selection = $currentRange()
    if (!selection) return false
    this.pendingSource = 'command'
    if (!selection.isCollapsed() && !this.$collapseMultiBlockRange()) selection.removeText()
    const current = $currentRange()
    if (!current) return true
    const point = $blockPoint(current.anchor)
    if (!point) return false
    const { block, offset } = point
    const content = $contentOf(block)
    if ($isContentEmpty(content)) {
      if (block.getKind() !== 'paragraph') {
        if (!this.$outdentTouchListItem(block)) block.setKind('paragraph')
        $selectOffset(block, 0)
      } else {
        const next = $createBlock('paragraph')
        block.insertAfter(next)
        $selectOffset(next, 0)
      }
      return true
    }
    if (offset === 0) {
      // At the very start: a new empty block of the same kind goes above and
      // the caret stays with the text (contract R-09, decided: conventional).
      const above = $createBlock(block.getKind())
      block.insertBefore(above)
      $selectOffset(block, 0)
      return true
    }
    $removeLineBreakBeforeCaret(current)
    current.insertParagraph()
    return true
  }

  private $handleLineBreak(): boolean {
    const selection = $currentRange()
    if (!selection) return false
    // Phone keyboards can report Enter as insertLineBreak or a newline in
    // insertText. In lists that still needs to split or exit the item.
    if ((this.lastInputType === 'insertLineBreak' || this.lastInputType === 'insertText') && isTouchScreen()) {
      const point = $blockPoint(selection.anchor)
      if (point && isListKind(point.block.getKind())) return this.$handleEnter()
    }
    this.pendingSource = 'typing'
    if (this.$collapseMultiBlockRange()) {
      $currentRange()?.insertLineBreak()
      return true
    }
    return false
  }

  private $handleRangeRemoval(): boolean {
    const selection = $currentRange()
    if (!selection || selection.isCollapsed()) return false
    const rows = this.$rowSelection(selection)
    if (rows) {
      this.pendingSource = 'command'
      this.selectAllMarker = null
      $deleteRows(rows)
      return true
    }
    if (this.$isMultiBlock(selection)) {
      this.pendingSource = 'command'
      return this.$collapseMultiBlockRange()
    }
    return false
  }

  // Backspace / Delete and their word / line variants (P-23..P-25, P-39).
  private $handleDelete(isBackward: boolean, unit: 'character' | 'word' | 'line'): boolean {
    const selection = $currentRange()
    if (!selection) return false
    if (!selection.isCollapsed()) return this.$handleRangeRemoval()
    const point = $blockPoint(selection.anchor)
    if (!point) return false
    const { block, offset } = point
    const content = $contentOf(block)

    if (unit === 'line' && isBackward && $plainText(content) === '' && !$hasEmbed(content) && !content.getChildren().some($isLineBreakNode)) {
      // Meta+Backspace on an empty block removes it (P-24).
      this.pendingSource = 'command'
      const order = $blocksInOrder()
      const index = order.findIndex((candidate) => candidate.is(block))
      if (order.length === 1) {
        if (block.getKind() !== 'paragraph') block.setKind('paragraph')
        $selectOffset(block, 0)
        return true
      }
      const previous = order[index - 1]
      $removeBlockKeepingChildren(block)
      const target = previous && previous.isAttached() ? previous : $blocksInOrder()[0]
      if (target) $selectEnd(target)
      return true
    }

    const leaves = $inlineLeaves(content)
    if (isBackward) {
      const atStart = offset === 0
      if (!atStart) return false
      if (unit === 'line' && !$isContentEmpty(content)) return true
      return this.$backspaceAtStart(block)
    }
    const length = $caretLength(content)
    const tail = offset >= length ? '' : this.$tailText(block, offset)
    const trailingImage = leaves.some((leaf) => $isEmbed(leaf.node) && leaf.start >= offset && offset < length)
    if (tail.trim() !== '' || trailingImage) return false
    if (unit === 'line' && offset < length) return false
    return this.$deleteAtEnd(block)
  }

  private $tailText(block: NoteBlockNode, offset: number): string {
    let text = ''
    for (const leaf of $inlineLeaves($contentOf(block))) {
      if (leaf.end <= offset) continue
      if ($isTextNode(leaf.node)) text += leaf.node.getTextContent().slice(Math.max(0, offset - leaf.start))
    }
    return text
  }

  private $backspaceAtStart(block: NoteBlockNode): boolean {
    this.pendingSource = 'command'
    if ($isContentEmpty($contentOf(block)) && this.$outdentTouchListItem(block)) {
      $selectOffset(block, 0)
      return true
    }
    if (block.getKind() !== 'paragraph') {
      block.setKind('paragraph')
      $selectOffset(block, 0)
      return true
    }
    const order = $blocksInOrder()
    const index = order.findIndex((candidate) => candidate.is(block))
    const content = $contentOf(block)
    if (index > 0) {
      const previous = order[index - 1]
      if ($isContentEmpty($contentOf(previous)) && $childBlocks(previous).length === 0) {
        $removeBlock(previous)
        $selectOffset(block, 0)
      } else {
        $mergeBlocks(previous, block)
      }
      return true
    }
    if (!$isContentEmpty(content)) return true
    if (order.length === 1) {
      content.clear()
      $selectOffset(block, 0)
      return true
    }
    $removeBlockKeepingChildren(block)
    const first = $blocksInOrder()[0]
    if (first) $selectEnd(first)
    return true
  }

  // Enter and Backspace step out of empty list levels on touch screens.
  private $outdentTouchListItem(block: NoteBlockNode): boolean {
    return isListKind(block.getKind()) && isTouchScreen() && $outdentBlock(block)
  }

  private $deleteAtEnd(block: NoteBlockNode): boolean {
    this.pendingSource = 'command'
    const order = $blocksInOrder()
    const index = order.findIndex((candidate) => candidate.is(block))
    const next = order[index + 1]
    if (!next) return true
    if ($isContentEmpty($contentOf(block)) && $childBlocks(block).length === 0) {
      $removeBlock(block)
      $selectOffset(next, 0)
    } else {
      $mergeBlocks(block, next)
    }
    return true
  }

  // -------------------------------------------------------------------------
  // Slash menu
  // -------------------------------------------------------------------------

  private $updateSlashMenu() {
    const slash = this.slash
    const editor = this.editor
    if (!slash || !editor) return
    const selection = $currentRange()
    if (!selection || !selection.isCollapsed() || !this.hasFocus()) {
      if (!this.hasFocus()) return
      slash.close()
      return
    }
    // The query runs from the start of the block to the caret, so "/h1" can
    // restyle a block that already has text after it.
    const point = $blockPoint(selection.anchor)
    const content = point ? $readContent(point.block) : null
    const match = point && content ? SLASH_PATTERN.exec($textBefore(content, point.offset)) : null
    if (!point || !content || !match) {
      slash.close()
      this.slashDismissed = null
      return
    }
    const key = point.block.getKey()
    const text = $textWithBreaks(content)
    if (this.slashDismissed === `${key}:${text}`) return
    this.slashDismissed = null
    this.slashPrefixLength = match[0].length
    const dom = editor.getElementByKey(key)
    const blockDom = dom?.firstElementChild as HTMLElement | null
    if (!blockDom) return
    slash.open(blockDom, key, match[1].toLowerCase())
  }

  private dismissSlash() {
    const slash = this.slash
    if (!slash) return
    const key = slash.blockKey
    slash.close()
    const text = key ? this.editor?.getEditorState().read(() => {
      const block = $getNodeByKey(key)
      return $isNoteBlockNode(block) ? $textWithBreaks($contentOf(block)) : ''
    }) : ''
    this.slashDismissed = key ? `${key}:${text}` : null
  }

  private applySlashCommand(command: SlashCommand) {
    const slash = this.slash
    const key = slash?.blockKey
    const prefixLength = this.slashPrefixLength
    slash?.close()
    if (!key) return
    this.runCommand(() => {
      const block = $getNodeByKey(key)
      if (!$isNoteBlockNode(block)) return
      if (block.getKind() !== command.kind) block.setKind(command.kind)
      if (command.kind === 'checklist') block.setDone(false)
      $removeLeadingCharacters($contentOf(block), prefixLength)
      $selectOffset(block, 0)
    })
    if (!this.hasFocus()) this.root?.focus({ preventScroll: true })
  }

  // -------------------------------------------------------------------------
  // Mouse: checkboxes and links
  // -------------------------------------------------------------------------

  private handleClick(event: MouseEvent) {
    const target = event.target as HTMLElement
    const editor = this.editor
    if (!editor) return
    const toggle = target.closest<HTMLButtonElement>('.note-collapse')
    if (toggle) {
      event.preventDefault()
      event.stopPropagation()
      editor.update(() => {
        const block = $blockOf($getNearestNodeFromDOMNode(toggle))
        if (block) this.$setCollapsed(block, !this.$isCollapsed(block))
      }, { discrete: true, tag: SILENT_TAG })
      return
    }
    const check = target.closest<HTMLInputElement>('input.note-check')
    if (check) {
      event.stopPropagation()
      const checked = check.checked
      editor.update(() => {
        const block = $blockOf($getNearestNodeFromDOMNode(check))
        if (!block) return
        this.pendingSource = 'command'
        const rows = this.$rowSelection()
        const targets = rows && rows.some((row) => row.is(block)) ? rows : [block]
        for (const row of targets) {
          if (row.getKind() === 'checklist' && row.getDone() !== checked) row.setDone(checked)
        }
      }, { discrete: true, tag: SKIP_DOM_SELECTION_TAG })
      return
    }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = target.closest<HTMLAnchorElement>('a[href]')
    if (anchor && this.root?.contains(anchor)) {
      event.preventDefault()
      this.openAnchor(anchor)
      return
    }
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed) return
    const hit = this.internalLinkAt(event.clientX, event.clientY)
    if (hit) {
      event.preventDefault()
      this.callbacks?.onOpenLink(hit)
    }
  }

  private openAnchor(anchor: HTMLAnchorElement) {
    const href = anchor.getAttribute('href') ?? ''
    const link = this.internalLinkFor(href, anchor.textContent ?? '')
    if (link) this.callbacks?.onOpenLink(link)
    else if (isURL(href)) void openExternalURL(href)
  }

  private openLinkAtCursor(): boolean {
    const root = this.root
    if (!root) return false
    const selection = document.getSelection()
    const node = selection?.focusNode
    if (node && root.contains(node)) {
      const element = node instanceof Element ? node : node.parentElement
      const anchor = element?.closest<HTMLAnchorElement>('a[href]')
      if (anchor && root.contains(anchor)) {
        this.openAnchor(anchor)
        return true
      }
      const hit = this.internalLinks.find(({ range }) => range.isPointInRange(node, selection.focusOffset))
      if (hit) {
        this.callbacks?.onOpenLink(hit.link)
        return true
      }
    }
    if (!this.pointer) return false
    const { x, y } = this.pointer
    const anchor = document.elementFromPoint(x, y)?.closest<HTMLAnchorElement>('a[href]')
    if (anchor && root.contains(anchor)) {
      this.openAnchor(anchor)
      return true
    }
    const hit = this.internalLinkAt(x, y)
    if (hit) this.callbacks?.onOpenLink(hit)
    return hit !== null
  }

  private internalLinkFor(href: string, label: string): ItemLink | null {
    const noteId = noteIdFromURL(href)
    if (noteId) {
      const note = this.context.notes.find((candidate) => candidate.id === noteId)
      if (note?.deletedAt) return null
      return { kind: 'note', noteId, label: note?.title.trim() || label || 'Untitled note' }
    }
    const projectId = projectIdFromURL(href)
    if (projectId !== null) return { kind: 'projects', projectId, label: 'Project vibes' }
    const review = templateReviewFromURL(href)
    if (review) return { kind: 'templateReview', templateKind: review.kind, templateId: review.templateId, label: templateReviewLabel(review.kind) }
    return itemLinkFromURL(href, this.context.notes)
  }

  private internalLinkAt(x: number, y: number): ItemLink | null {
    for (const { range, link } of this.internalLinks) {
      for (const rect of Array.from(range.getClientRects())) {
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return link
      }
    }
    return null
  }

  private trackLinkHover(event: MouseEvent) {
    if (this.internalLinks.length === 0 || this.hoverFrame) return
    const { clientX, clientY } = event
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0
      this.root?.classList.toggle('note-link-hover', this.internalLinkAt(clientX, clientY) !== null)
    })
  }

  // Display-only internal links (P-18): painted with a CSS highlight over the
  // real text, never inserted into the document or persisted.
  private refreshInternalLinks() {
    const editor = this.editor
    const highlights = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!editor || !highlights || !HighlightCtor) return
    const { listTemplates, metrics, notes } = this.context
    const hasNames = listTemplates.length > 0 || metrics.length > 0
    const links: Array<{ range: Range; link: ItemLink }> = []
    editor.getEditorState().read(() => {
      for (const block of $blocksInOrder()) {
        const content = $readContent(block)
        if (!content) continue
        const key = block.getKey()
        const text = $plainText(content)
        if (!hasNames && !text.includes('balance://')) continue
        let cached = this.segmentCache.get(key)
        if (!cached || cached.text !== text) {
          cached = { text, segments: linkifyItemText(text, listTemplates, metrics, notes) }
          this.segmentCache.set(key, cached)
        }
        if (!cached.segments.some((segment) => segment.link)) continue
        const dom = editor.getElementByKey(content.getKey())?.querySelector(':scope > .note-text')
        if (!dom) continue
        // Skip text already inside a stored anchor.
        const nodes: Text[] = []
        const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
        let offset = 0
        for (const segment of cached.segments) {
          const start = offset
          offset += segment.text.length
          if (!segment.link) continue
          const range = rangeForOffsets(nodes, start, offset)
          if (range && !range.commonAncestorContainer.parentElement?.closest('a')) links.push({ range, link: segment.link })
        }
      }
    })
    this.internalLinks = links
    if (links.length === 0) highlights.delete(INTERNAL_LINK_HIGHLIGHT)
    else highlights.set(INTERNAL_LINK_HIGHLIGHT, new HighlightCtor(...links.map((entry) => entry.range)))
  }

  private clearInternalLinkHighlight() {
    const highlights = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights
    highlights?.delete(INTERNAL_LINK_HIGHLIGHT)
    this.internalLinks = []
  }

  // -------------------------------------------------------------------------
  // Clipboard
  // -------------------------------------------------------------------------

  private $handleCopy(event: ClipboardEvent | KeyboardEvent | null, cut: boolean): boolean {
    if (!(event instanceof ClipboardEvent) || !event.clipboardData) return false
    this.$syncSelectionFromDOM()
    const selection = $currentRange()
    if (!selection || selection.isCollapsed()) return true
    const edges = $selectionEdges(selection)
    if (!edges) return true
    const rows = this.$rowSelection(selection, edges)
    const blocks: ClipboardBlock[] = []
    // Copy visits blocks in order, even when the selection starts mid-list.
    const numbers = new Map<NodeKey, number>()
    const describe = (block: NoteBlockNode, html: string) => ({
      kind: block.getKind(),
      depth: $depthOf(block),
      html,
      done: block.getKind() === 'checklist' && block.getDone(),
      number: $numberOf(block, numbers),
    })
    if (rows && rows.length >= 2) {
      for (const row of rows) blocks.push(describe(row, $serializeInline($contentOf(row))))
    } else {
      const range = $blocksBetween(edges.start.block, edges.end.block)
      for (const block of range) {
        const content = $contentOf(block)
        const from = block.is(edges.start.block) ? edges.start.offset : 0
        const to = block.is(edges.end.block) ? edges.end.offset : Number.POSITIVE_INFINITY
        blocks.push(describe(block, $serializeInline(content, from, to)))
      }
      const [only] = blocks
      if (blocks.length === 1 && only.kind !== 'quote' && !only.html.includes('<br>') && !only.html.includes('<code>')) return true
    }
    event.preventDefault()
    const plainText = clipboardPlainText(blocks)
    const html = imageClipboardHTML(clipboardHTML(blocks))
    if (blocks.some((block) => block.html.includes('<code>'))) rememberCopiedCode(plainText)
    event.clipboardData.setData('text/plain', plainText)
    event.clipboardData.setData('text/html', html)
    if (isTauri()) {
      setTimeout(() => {
        void invoke('write_note_clipboard', { plainText, html: `<meta charset='utf-8'>${html}` }).catch(() => {})
      }, 0)
    }
    if (cut) {
      this.pendingSource = 'command'
      if (rows && rows.length >= 2) {
        this.selectAllMarker = null
        $deleteRows(rows)
      } else if (!this.$collapseMultiBlockRange()) selection.removeText()
    }
    return true
  }

  private $handlePaste(event: ClipboardEvent | InputEvent | KeyboardEvent): boolean {
    const data = event instanceof ClipboardEvent ? event.clipboardData : event instanceof InputEvent ? event.dataTransfer : null
    if (!data) return false
    event.preventDefault()
    const plain = data.getData('text/plain')
    const html = data.getData('text/html')
    this.$syncSelectionFromDOM()
    const selection = this.$ensureRange()
    if (!selection) return true
    this.pendingSource = 'paste'

    const linkHTML = selection.isCollapsed() ? pastedBalanceLinkHTML(plain, get(plannerStore)) : null
    if (linkHTML) {
      this.$insertInlineHTML(linkHTML)
      return true
    }

    let items: PastedBlock[] = parseTaskClipboardAsNoteBlocks(plain) ?? parseChecklistClipboard(plain, html)
    if (items.length === 0 && !html) items = parsePlainTextClipboard(plain)
    if (items.length === 0 && html) items = parseClipboardHTML(html)

    if (items.length === 0 || (countPasted(items) === 1 && items[0].kind === 'paragraph')) {
      if (this.$collapseMultiBlockRange()) {
        this.$insertInlineHTML(linkifyExternalURLs(html || copiedCodeHTML(plain) || escapeHTML(plain).replace(/\r?\n/g, '<br>')))
        return true
      }
      const trimmed = plain.trim()
      if (!selection.isCollapsed() && trimmed && isLinkTarget(trimmed)) {
        this.$wrapSelectionInLink(trimmed)
        return true
      }
      this.$insertInlineHTML(linkifyExternalURLs(html || copiedCodeHTML(plain) || escapeHTML(plain).replace(/\r?\n/g, '<br>')))
      return true
    }

    if (!selection.isCollapsed() && !this.$collapseMultiBlockRange()) selection.removeText()
    this.$pasteBlocks(items)
    return true
  }

  private $insertInlineHTML(html: string) {
    const cleaned = html.replace(/(?:<br>)+$/, '')
    const nodes = $nodesFromInlineHTML(cleaned)
    const selection = $currentRange()
    if (!selection || nodes.length === 0) return
    selection.insertNodes(nodes)
  }

  private $wrapSelectionInLink(url: string) {
    const selection = $currentRange()
    if (!selection) return
    const edges = $selectionEdges(selection)
    if (!edges || !edges.start.block.is(edges.end.block)) return
    const { block } = edges.start
    const inner = stripAnchors($serializeInline($contentOf(block), edges.start.offset, edges.end.offset))
    $removeInlineRange(block, edges.start.offset, edges.end.offset)
    const link = $createNoteLinkNode(url)
    const nodes = $nodesFromInlineHTML(inner)
    if (nodes.length === 0) return
    link.append(...nodes)
    $selectOffset(block, edges.start.offset)
    $currentRange()?.insertNodes([link])
  }

  // Multi-block paste (P-43 step 8).
  private $pasteBlocks(pasted: PastedBlock[]) {
    const selection = $currentRange()
    if (!selection) return
    const point = $blockPoint(selection.anchor)
    if (!point) return
    const { block, offset } = point
    const items = isListKind(block.getKind()) ? continueList(pasted, block.getKind(), block.getDone()) : pasted
    if (items.length === 0) return
    const content = $contentOf(block)
    const afterHTML = $serializeInline(content, offset)
    $removeInlineRange(block, offset, $caretLength(content))
    const build = (item: PastedBlock): NoteBlockNode => {
      const node = $createBlock(item.kind, item.done)
      const inline = $nodesFromInlineHTML(item.html)
      if (inline.length > 0) $contentOf(node).append(...inline)
      $appendChildBlocks(node, item.children.map(build))
      return node
    }
    const [first, ...rest] = items
    block.setKind(first.kind)
    block.setDone(first.kind === 'checklist' && first.done)
    const firstInline = $nodesFromInlineHTML(first.html)
    if (firstInline.length > 0) content.append(...firstInline)
    const pastedChildren = first.children.map(build)
    $prependChildBlocks(block, pastedChildren)
    let previous = block
    const following: NoteBlockNode[] = []
    for (const item of rest) {
      const node = build(item)
      previous.insertAfter(node)
      previous = node
      following.push(node)
    }
    const deepestLast = (node: NoteBlockNode): NoteBlockNode => {
      const children = $childBlocks(node)
      return children.length > 0 ? deepestLast(children[children.length - 1]) : node
    }
    const last = following.length > 0
      ? deepestLast(following[following.length - 1])
      : pastedChildren.length > 0 ? deepestLast(pastedChildren[pastedChildren.length - 1]) : block
    const lastContent = $contentOf(last)
    const caret = $caretLength(lastContent)
    const afterInline = $nodesFromInlineHTML(afterHTML)
    if (afterInline.length > 0) lastContent.append(...afterInline)
    $selectOffset(last, caret)
  }

  // -------------------------------------------------------------------------
  // Shared resize, layout and removal controls mutate image DOM. Update only
  // those image nodes, preserving text nodes and the selection around them.
  // -------------------------------------------------------------------------

  private resyncImages() {
    const editor = this.editor
    if (!editor) return
    const changed: Array<{ key: NodeKey; image: HTMLImageElement | null }> = []
    editor.getEditorState().read(() => {
      for (const block of $blocksInOrder()) {
        const content = $readContent(block)
        if (!content) continue
        for (const leaf of $inlineLeaves(content)) {
          if (!$isNoteImageNode(leaf.node)) continue
          const node = leaf.node
          const dom = editor.getElementByKey(node.getKey())
          const image = dom instanceof HTMLImageElement && this.root?.contains(dom) ? dom : null
          if (image && Number(image.getAttribute('width')) === node.__width &&
            Number(image.getAttribute('height')) === node.__height &&
            image.getAttribute('data-image-layout') === node.__layout) continue
          changed.push({ key: node.getKey(), image })
        }
      }
    })
    if (changed.length === 0) return
    editor.update(() => {
      this.pendingSource = 'image'
      for (const { key, image } of changed) {
        const node = $getNodeByKey(key)
        if (!$isNoteImageNode(node)) continue
        if (!image) node.remove()
        else node.setDimensionsAndLayout(Number(image.getAttribute('width')), Number(image.getAttribute('height')), image.getAttribute('data-image-layout'))
      }
      this.$syncSelectionFromDOM()
    }, { discrete: true })
  }
}

function rangeForOffsets(nodes: Text[], start: number, end: number): Range | null {
  let offset = 0
  let startPoint: [Text, number] | null = null
  let endPoint: [Text, number] | null = null
  for (const node of nodes) {
    const length = node.length
    if (!startPoint && start <= offset + length) startPoint = [node, start - offset]
    if (!endPoint && end <= offset + length) {
      endPoint = [node, end - offset]
      break
    }
    offset += length
  }
  if (!startPoint || !endPoint) return null
  const range = document.createRange()
  range.setStart(startPoint[0], startPoint[1])
  range.setEnd(endPoint[0], endPoint[1])
  return range
}

function setData(element: HTMLElement, key: string, value: string | null) {
  if (value === null) {
    if (key in element.dataset) delete element.dataset[key]
  } else if (element.dataset[key] !== value) element.dataset[key] = value
}

function setAttr(element: HTMLElement, name: string, value: string) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}

function sameLinkTargets<T extends { id: string }>(next: T[], previous: T[], name: (target: T) => string) {
  if (next === previous) return true
  if (next.length !== previous.length) return false
  return next.every((target, index) => target === previous[index] || (target.id === previous[index].id && name(target) === name(previous[index])))
}

export function createLexicalNoteEditor(): NoteEditorView {
  return new LexicalNoteEditorView()
}

function isTouchScreen(): boolean {
  return window.matchMedia('(pointer: coarse)').matches
}
