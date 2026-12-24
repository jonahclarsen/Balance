<script lang="ts">
  // Owns the Lexical Notes body, toolbar, and persistence adapter. The Notes
  // panel owns the sidebar, title, Bin, and page chrome.
  import { onDestroy, onMount, tick } from 'svelte'
  import { mobileNoteToolbar } from '../mobileNoteToolbar'
  import type { ItemLink } from '../planner'
  import type { Id, ListTemplate, Metric, Note, NoteItemKind, NoteViewState } from '../types'
  import { noteWasLeftAtBottom, rememberNoteLeftAtBottom } from '../notesLeftAtBottom'
  import { NoteEditorAdapter, type NoteEditorStore } from './NoteEditorAdapter'
  import type { NoteEditorSelectionState, NoteEditorView, NoteInlineMark } from './types'

  export let note: Pick<Note, 'id' | 'items'>
  export let historyRevision = 0
  export let store: NoteEditorStore
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  export let onOpenLink: (link: ItemLink) => void = () => {}
  // Appends an empty root item (used by the "Start writing…" surface).
  export let onAddItem: (noteId: Id, kind?: NoteItemKind) => Id = () => ''
  export let onUndo: () => void = () => {}
  export let onRedo: () => void = () => {}
  // Shift+Tab at the top of the note hands focus back to the title.
  export let onFocusTitle: () => void = () => {}
  // Resolves the element whose scrollTop the view state records (the note
  // document, the workspace, or the page depending on layout).
  export let scrollContainer: () => HTMLElement | null = () => null
  export let ariaLabel = 'Note text'
  // Puts the caret in the first row once the editor loads.
  export let autoFocus = false
  export let viewStatesByNote: ReadonlyMap<Id, NoteViewState> = new Map()
  export let onViewStateChange: (noteId: Id, state: NoteViewState) => void = () => {}

  const isMac = /Mac|iPhone|iPad|iPod/.test(
    (typeof navigator !== 'undefined' && (navigator.platform || navigator.userAgent)) || '',
  )
  const modifierLabel = isMac ? '⌘' : 'Ctrl+'
  const altLabel = isMac ? '⌥' : 'Alt+'

  let host: HTMLElement
  let view: NoteEditorView | null = null
  let adapter: NoteEditorAdapter | null = null
  let destroyed = false
  let ready = false
  let departing = false
  let selection: NoteEditorSelectionState = {
    activeKind: null,
    marks: { bold: false, italic: false, underline: false, strikethrough: false },
    multiBlock: false,
  }
  let openedNoteId: Id | null = null
  let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null

  async function createView(): Promise<NoteEditorView> {
    const module = await import('./lexical/LexicalNoteEditor')
    return module.createLexicalNoteEditor()
  }

  // Keep the last known caret when focus leaves the editor.
  function rememberViewState() {
    if (departing || !adapter || !openedNoteId) return
    const previous = viewStatesByNote.get(openedNoteId)
    // Svelte can detach the host before teardown runs. Keep the last mounted
    // scroll position instead of replacing it with the detached pane's zero.
    const scroller = host?.isConnected ? scrollContainer() : null
    const scrollTop = scroller?.isConnected ? scroller.scrollTop : previous?.scrollTop ?? 0
    if (scroller?.isConnected) {
      // Mostly at the bottom counts: within a quarter screen, or the last 5%
      // of a long note (up to one screen).
      const nearBottom = Math.max(scroller.clientHeight / 4, Math.min(scroller.clientHeight, scroller.scrollHeight * 0.05))
      rememberNoteLeftAtBottom(openedNoteId, scroller.scrollHeight - scroller.clientHeight - scrollTop <= nearBottom)
    }
    const state = adapter.viewState(scrollTop)
    onViewStateChange(openedNoteId, { scrollTop: state.scrollTop, caret: state.caret ?? previous?.caret ?? null })
  }

  export function rememberBeforeLeaving() {
    rememberViewState()
    departing = true
  }

  export function noteScrolled() {
    if (openedNoteId) scheduleViewStateSave()
  }

  function handleSelectionChange() {
    if (!host || !openedNoteId) return
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0 || !host.contains(selection.anchorNode)) return
    scheduleViewStateSave()
  }

  // Reading the scroller forces layout, so caret moves while typing save once
  // things settle. Blur, note switches and teardown still save immediately.
  function scheduleViewStateSave() {
    if (scrollSaveTimer) clearTimeout(scrollSaveTimer)
    scrollSaveTimer = setTimeout(() => {
      scrollSaveTimer = null
      rememberViewState()
    }, 150)
  }

  async function mountEditor() {
    const nextView = await createView()
    if (destroyed || !host) {
      nextView.destroy()
      return
    }
    teardown()
    view = nextView
    adapter = new NoteEditorAdapter({ view: nextView, store })
    nextView.mount({
      host,
      placeholder: 'Start writing…',
      ariaLabel,
      context: { listTemplates, metrics, notes, isMac },
      callbacks: {
        onDocumentChanged: (source, merge) => adapter?.handleDocumentChanged(source, merge),
        onCompositionEnd: () => adapter?.compositionEnded(),
        onSelectionChanged: (state) => {
          selection = state
          scheduleViewStateSave()
        },
        onOpenLink,
        onUndo,
        onRedo,
        onExitToTitle: () => onFocusTitle(),
        onBlur: () => {
          adapter?.flush()
          rememberViewState()
        },
        onFocus: () => {},
      },
    })
    ready = true
    openedNoteId = null
    syncNote()
    if (autoFocus && note.items[0]) focusItem(note.items[0].id)
  }

  function teardown() {
    if (adapter) {
      rememberViewState()
      adapter.close()
    }
    view?.destroy()
    view = null
    adapter = null
    ready = false
  }

  // Note switch: open with the remembered caret and scroll. Same note: let the
  // adapter decide whether the store's items differ from what the view shows.
  function syncNote() {
    if (!adapter || !view) return
    if (openedNoteId !== note.id) {
      if (openedNoteId) rememberViewState()
      openedNoteId = note.id
      const remembered = viewStatesByNote.get(note.id) ?? null
      const openedId = note.id
      const atBottom = noteWasLeftAtBottom(openedId)
      // Restoring the caret focuses the editor, which would raise a phone's
      // keyboard over a note opened to read.
      const restoresCaret = !window.matchMedia('(pointer: coarse)').matches
      adapter.open(note.id, note.items, historyRevision, restoresCaret ? remembered?.caret ?? null : null)
      void tick().then(() => {
        const scroller = scrollContainer()
        if (!scroller?.isConnected || openedNoteId !== openedId || destroyed) return
        scroller.scrollTop = atBottom ? scroller.scrollHeight : remembered?.scrollTop ?? 0
        // The bottom writing space can settle a frame later.
        if (atBottom) {
          const restoredTop = scroller.scrollTop
          window.requestAnimationFrame(() => {
            if (!destroyed && openedNoteId === openedId && scroller.isConnected && scroller.scrollTop === restoredTop) {
              scroller.scrollTop = scroller.scrollHeight
            }
          })
        }
      })
      return
    }
    adapter.receive(note.id, note.items, historyRevision)
  }

  $: if (ready) {
    // Re-run whenever the note object, its items, or history revision change.
    void note.items
    void historyRevision
    syncNote()
  }

  $: view?.updateContext?.({ listTemplates, metrics, notes, isMac })

  export function focus() {
    view?.focus()
  }

  export function flush() {
    adapter?.flush()
  }

  export function focusItem(itemId: Id, offset = 0) {
    view?.setCaret({ itemId, start: offset, end: offset })
    view?.focus()
  }

  async function startEmptyNote() {
    const itemId = onAddItem(note.id)
    await tick()
    if (itemId) focusItem(itemId, 0)
  }

  // Title handoff: Tab lands at the start of the first block, Enter at the end
  // of the last block (contract P-06). An empty note first gets a paragraph.
  export async function focusEdge(edge: 'start' | 'end') {
    if (note.items.length === 0) {
      await startEmptyNote()
      return
    }
    if (edge === 'start') {
      focusItem(note.items[0].id, 0)
      return
    }
    let last = note.items[note.items.length - 1]
    while (last.children.length > 0) last = last.children[last.children.length - 1]
    focusItem(last.id, Number.MAX_SAFE_INTEGER)
  }

  function applyKind(kind: NoteItemKind) {
    view?.setBlockKind(kind)
    view?.focus()
  }

  function moveLevel(direction: 'indent' | 'outdent') {
    view?.[direction]()
    view?.focus()
  }

  function toggleTime() {
    view?.toggleTime()
    view?.focus()
  }

  function applyMark(mark: NoteInlineMark) {
    view?.toggleMark(mark)
    view?.focus()
  }

  function handleVisibility() {
    if (document.visibilityState === 'hidden') adapter?.flush()
  }

  onMount(() => {
    void mountEditor()
    document.addEventListener('visibilitychange', handleVisibility)
    document.addEventListener('selectionchange', handleSelectionChange)
    window.addEventListener('pagehide', flush)
    // Scroll may happen on the note document, the workspace, or the page.
    document.addEventListener('scroll', scheduleViewStateSave, { passive: true, capture: true })
  })

  onDestroy(() => {
    destroyed = true
    document.removeEventListener('visibilitychange', handleVisibility)
    document.removeEventListener('selectionchange', handleSelectionChange)
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('scroll', scheduleViewStateSave, { capture: true })
    if (scrollSaveTimer) clearTimeout(scrollSaveTimer)
    teardown()
  })
</script>

<div use:mobileNoteToolbar class="note-editor-toolbar note-format-toolbar" role="toolbar" aria-label="Note formatting" data-note-editor-toolbar>
  <div class="note-format-group" aria-label="Text style">
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'paragraph'} aria-label="Text" title="Text" on:mousedown|preventDefault on:click={() => applyKind('paragraph')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 18 5-12 5 12M5 14h6M21 11v7m0-5a3.5 3.5 0 1 0 0 3" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'heading'} aria-label="Heading" title="Heading (# then Space)" on:mousedown|preventDefault on:click={() => applyKind('heading')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6v12M12 6v12M4 12h8m5-4 2-2v12m-2 0h4" /></svg></button>
  </div>
  <div class="note-format-group" aria-label="Quotes">
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'quote'} aria-label="Quote" title="Quote (> then Space)" on:mousedown|preventDefault on:click={() => applyKind('quote')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 11H5V6h5v7a5 5 0 0 1-5 5M20 11h-5V6h5v7a5 5 0 0 1-5 5" /></svg></button>
  </div>
  <div class="note-format-group" aria-label="Lists">
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'bullet'} aria-label="Bulleted list" title="Bulleted list (- then Space)" on:mousedown|preventDefault on:click={() => applyKind('bullet')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'numbered'} aria-label="Numbered list" title="Numbered list (1. then Space)" on:mousedown|preventDefault on:click={() => applyKind('numbered')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 9 3-3v12m-3 0h6" /><circle cx="18" cy="18" r="1" fill="currentColor" stroke="none" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.activeKind === 'checklist'} aria-label="Checklist" title="Checklist ([] then Space)" on:mousedown|preventDefault on:click={() => applyKind('checklist')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg></button>
  </div>
  <!-- Touch keyboards have no Tab key; hidden elsewhere. -->
  <div class="note-format-group note-format-levels" aria-label="Indentation">
    <button type="button" disabled={!ready} aria-label="Outdent" title="Outdent" on:mousedown|preventDefault on:click={() => moveLevel('outdent')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16M11 12h9M4 19h16M7 9l-3 3 3 3" /></svg></button>
    <button type="button" disabled={!ready} aria-label="Indent" title="Indent" on:mousedown|preventDefault on:click={() => moveLevel('indent')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16M11 12h9M4 19h16M4 9l3 3-3 3" /></svg></button>
  </div>
  <div class="note-format-group" aria-label="Inline formatting">
    <button type="button" disabled={!ready} class:active={selection.marks.bold} aria-label="Bold" aria-pressed={selection.marks.bold ? 'true' : 'false'} title={`Bold (${modifierLabel}B)`} on:mousedown|preventDefault on:click={() => applyMark('bold')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 12h6a3 3 0 0 0 0-6H7v12h7a3 3 0 0 0 0-6" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.marks.italic} aria-label="Italic" aria-pressed={selection.marks.italic ? 'true' : 'false'} title={`Italic (${modifierLabel}I)`} on:mousedown|preventDefault on:click={() => applyMark('italic')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6h8M6 18h8M14 6l-4 12" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.marks.underline} aria-label="Underline" aria-pressed={selection.marks.underline ? 'true' : 'false'} title={`Underline (${modifierLabel}U)`} on:mousedown|preventDefault on:click={() => applyMark('underline')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v7a6 6 0 0 0 12 0V5M5 21h14" /></svg></button>
    <button type="button" disabled={!ready} class:active={selection.marks.strikethrough} aria-label="Strikethrough" aria-pressed={selection.marks.strikethrough ? 'true' : 'false'} title={`Strikethrough (${modifierLabel}⇧S)`} on:mousedown|preventDefault on:click={() => applyMark('strikethrough')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 6.5C15.2 5.3 13.8 4.8 12 4.8c-2.5 0-4.2 1.3-4.2 3.1 0 1.2.7 2 1.9 2.6M4 12h16M8 17.5c.8 1.2 2.2 1.7 4 1.7 2.5 0 4.2-1.3 4.2-3.2 0-.8-.3-1.5-.8-2" /></svg></button>
  </div>
  <div class="note-format-group" aria-label="Insert">
    <button type="button" disabled={!ready} aria-label="Time" title={`Time (${altLabel}⇧T)`} on:mousedown|preventDefault on:click={toggleTime}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 4.2 3.8 6.1m14-1.9 2.4 1.9M12 7.5v5l3 1.8M7 20.5l1.2-1.8m8.8 1.8-1.2-1.8M20 12.5a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z" /></svg></button>
  </div>
  <span class="note-format-hint">Type <kbd><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" role="img" aria-label="Slash"><path d="M8 2 4 10" /></svg></kbd> for more</span>
</div>

{#if note.items.length === 0}
  <button class="note-empty-editor" type="button" disabled={!ready} on:click={startEmptyNote}>Start writing…</button>
{/if}
<div class="note-editor-host" data-note-editor="lexical" bind:this={host} hidden={note.items.length === 0}></div>
