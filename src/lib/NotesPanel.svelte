<script lang="ts">
  import { externalNotePaste } from './externalNotePaste'
  import { onDestroy, onMount, tick } from 'svelte'
  import ReadOnlyNoteItem from './ReadOnlyNoteItem.svelte'
  import NoteCard from './NoteCard.svelte'
  import NoteEditorHost from './noteEditor/NoteEditorHost.svelte'
  import { textWithLineBreaks, type ItemLink } from './planner'
  import { foldSearchText } from './searchText'
  import { NOTE_TRASH_RETENTION_DAYS, noteTrashDaysRemaining } from './noteTrash'
  import { latestVersionUpdate, noteVersionGroupId, noteVersionLabel, noteVersionsOf } from './noteVersions'
  import { NOTE_RESURFACE_CHOICES, resurfaceLabel } from './noteResurfacing'
  import ResurfaceIcon from './ResurfaceIcon.svelte'
  import { autoGrow } from './autoGrow'
  import { NOTE_DRAG_TYPE } from './noteSplit'
  import type { Id, ListTemplate, Metric, Note, NoteItem, NoteItemKind, NoteResurfacing, NoteViewState } from './types'

  const NOTE_SCROLL_SPACE_PERCENT_KEY = 'balance:noteScrollSpacePercent'
  const DEFAULT_NOTE_SCROLL_SPACE_PERCENT = 60
  const MIN_NOTE_SCROLL_SPACE_SHARE = 6
  // The slider scales against the actual note viewport.
  const DEFAULT_NOTE_SCROLL_SPACE_SHARE = 31.2
  // At its maximum, scrolling to the bottom leaves this many lines in view.
  const MAX_NOTE_SCROLL_SPACE_VISIBLE_LINES = 2
  const MAX_NOTE_SCROLL_SPACE_TOLERANCE_PX = 4
  const isMac = /Mac|iPhone|iPad|iPod/.test(
    (typeof navigator !== 'undefined' && (navigator.platform || navigator.userAgent)) || '',
  )
  const newNoteShortcutLabel = `${isMac ? '⌘' : 'Ctrl+'}N`
  const filterShortcutLabel = `${isMac ? '⌘⇧' : 'Ctrl+Shift+'}F`
  const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

  export let notes: Note[]
  export let selectedNoteId: Id
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let historyRevision = 0
  export let onSelect: (noteId: Id) => void
  export let onCreate: () => Id
  export let onTrash: (noteId: Id) => boolean | Promise<boolean>
  export let onAddVersion: (sourceNoteId: Id) => Id
  export let onRenameVersion: (noteId: Id, versionName: string) => void
  export let onTrashVersion: (noteId: Id) => void
  export let onRestore: (noteId: Id) => void
  export let onPermanentlyDelete: (noteId: Id) => boolean | Promise<boolean>
  export let onEmptyTrash: () => boolean | Promise<boolean>
  export let onRename: (noteId: Id, title: string) => void
  export let resurfacing: NoteResurfacing[] = []
  export let onSetResurfacing: (noteId: Id, days: number | null) => void = () => {}
  export let onSetResurfacingReason: (noteId: Id, reason: string) => void = () => {}
  export let onAddItem: (noteId: Id, kind?: NoteItemKind) => Id
  export let patchItem: typeof import('./store').plannerStore.patchNoteItem
  export let patchItemsDone: typeof import('./store').plannerStore.patchNoteItemsDone
  export let replaceItems: typeof import('./store').plannerStore.replaceNoteItems
  export let onOpenLink: (link: ItemLink) => void
  export let trashOpen = false
  export let viewStatesByNote: ReadonlyMap<Id, NoteViewState> = new Map()
  export let onViewStateChange: (noteId: Id, state: NoteViewState) => void = () => {}
  // Called with the note this pane stops showing, also on close and page hide.
  export let onLeave: (noteId: Id) => void = () => {}
  // Split view: a second pane passes its own id suffix and a close action.
  export let paneId = ''
  export let onClosePane: (() => void) | null = null
  export let onNoteDragStart: ((noteId: Id) => void) | null = null
  export let onNoteDragEnd: () => void = () => {}

  let titleElement: HTMLTextAreaElement | null = null
  let documentElement: HTMLElement | null = null
  let noteTopElement: HTMLElement | null = null

  let editableNoteId: Id | null = null
  function showEditableNote(noteId: Id | null) {
    if (noteId === editableNoteId) return
    const left = editableNoteId
    editableNoteId = noteId
    if (left) onLeave(left)
  }

  function leaveOnPageHide() {
    if (editableNoteId) onLeave(editableNoteId)
  }

  // Phones put the list, its button and the note's actions in one bar that
  // stays under the app header, and open the list over the page.
  const phoneMedia = window.matchMedia('(max-width: 760px)')
  let phone = phoneMedia.matches
  // mobileKeyboardScroll.ts keeps the caret in view on touch screens. Following
  // the bottom there too would scroll the note away as the keyboard opens.
  const touchMedia = window.matchMedia('(pointer: coarse)')
  function updatePhone() {
    phone = phoneMedia.matches
  }

  let filter = ''
  let resurfacingOnly = false

  // The notes list hides behind the menu button. Hovering opens it until the
  // pointer leaves; taps and the keyboard toggle it instead.
  let drawerElement: HTMLElement | null = null
  let drawerToggle: HTMLButtonElement | null = null
  let drawerHovered = false
  let drawerPinned = false
  $: drawerOpen = drawerHovered || drawerPinned

  function enterDrawer(event: PointerEvent) {
    if (event.pointerType !== 'touch' && !phone) drawerHovered = true
  }

  function leaveDrawer(event: PointerEvent) {
    // A pressed button may be starting a note drag; dragging closes the list.
    if (event.pointerType === 'touch' || event.buttons !== 0 || phone) return
    drawerHovered = false
    drawerPinned = false
    const focused = document.activeElement
    if (focused instanceof HTMLElement && drawerElement?.contains(focused)) focused.blur()
  }

  function closeDrawerOnFocusOut(event: FocusEvent) {
    if (phone) return
    if (!(event.relatedTarget instanceof Node && drawerElement?.contains(event.relatedTarget))) drawerPinned = false
  }

  // On phones the list covers the page, so Escape (Android's back button)
  // closes it wherever the focus is.
  function closeDrawerOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !drawerPinned) return
    if (!phone && !(event.target instanceof Node && drawerElement?.contains(event.target))) return
    event.preventDefault()
    event.stopPropagation()
    drawerPinned = false
    drawerToggle?.focus()
  }

  let filterElement: HTMLInputElement | null = null

  export async function focusFilter() {
    drawerPinned = true
    await tick()
    filterElement?.focus()
    filterElement?.select()
  }

  function startNoteDrag(event: DragEvent, noteId: Id) {
    if (!event.dataTransfer || !onNoteDragStart) return
    event.dataTransfer.setData(NOTE_DRAG_TYPE, noteId)
    event.dataTransfer.effectAllowed = 'move'
    onNoteDragStart(noteId)
    // Close the list once the drag has its image, so the drop zones show.
    requestAnimationFrame(() => {
      drawerHovered = false
      drawerPinned = false
    })
  }

  function selectFromDrawer(noteId: Id) {
    drawerPinned = false
    onSelect(noteId)
  }
  let lastActiveNoteId: Id | null = null
  let lastTrashNoteId: Id | null = null
  let noteEditorHostElement: HTMLDivElement | null = null
  let noteEditorHost: NoteEditorHost | null = null
  let bottomFollowFrame: number | null = null
  let bottomFollowRequest = 0
  // Whether the reader left the note scrolled to its bottom. Read from scroll
  // events only, so an edit that grows the note cannot clear it first.
  let noteRestsAtBottom = false
  let noteRestTop = 0
  let noteScrollSpacePercent = DEFAULT_NOTE_SCROLL_SPACE_PERCENT
  let noteScrollViewportHeight = 0
  let noteScrollSpaceControlVisible = false
  let noteScrollSpaceAdjustmentActive = false
  let refocusEditorAfterNoteScrollSpaceAdjustment = false
  let noteScrollSpaceMaxShare = DEFAULT_NOTE_SCROLL_SPACE_SHARE
  $: noteScrollSpaceShare = noteScrollSpaceShareForPercent(noteScrollSpacePercent, noteScrollSpaceMaxShare)
  $: noteScrollSpaceHeight = noteScrollViewportHeight * noteScrollSpaceShare / 100
  $: activeNotes = notes.filter((note) => !note.deletedAt)
  $: trashedNotes = notes
    .filter((note) => note.deletedAt)
    .sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''))
  $: visibleNotes = trashOpen ? trashedNotes : activeNotes
  $: selectedNote = visibleNotes.find((note) => note.id === selectedNoteId) ?? visibleNotes[0] ?? null
  $: wordCount = selectedNote ? countWords(selectedNote.items) : 0
  $: resurfaceRecord = resurfacing.find(({ id }) => id === selectedNote?.id)
  $: resurfaceDays = resurfaceRecord?.days ?? null
  $: resurfaceDaysById = new Map(resurfacing.map(({ id, days }) => [id, days]))
  let resurfacePickerOpen = false
  $: if (selectedNote?.id || trashOpen) resurfacePickerOpen = false

  function chooseResurfacing(days: number | null) {
    if (selectedNote && days !== resurfaceDays) onSetResurfacing(selectedNote.id, days)
  }
  $: if (!trashOpen && selectedNote) lastActiveNoteId = selectedNote.id
  $: if (trashOpen && selectedNote) lastTrashNoteId = selectedNote.id
  $: selectedVersions = selectedNote && !trashOpen ? noteVersionsOf(activeNotes, noteVersionGroupId(selectedNote)) : []
  $: if (selectedNote && !trashOpen) lastVersionByGroup.set(noteVersionGroupId(selectedNote), selectedNote.id)
  $: showEditableNote(trashOpen ? null : selectedNote?.id ?? null)
  // The Bin lists each binned version on its own; Notes lists one card per note.
  $: noteCards = trashOpen ? trashedNotes.map(loneCard) : groupVersions(activeNotes)
  $: filterQuery = foldSearchText(filter).trim()
  $: showResurfacingOnly = resurfacingOnly && !trashOpen
  $: filteredCards = noteCards
    .filter((versions) => !showResurfacingOnly || versions.some(({ id }) => resurfaceDaysById.has(id)))
    .filter((versions) => !filterQuery || versions.some((note) => searchText(note).includes(filterQuery)))
    .slice()
    .sort((a, b) => trashOpen
      ? (b[0].deletedAt ?? '').localeCompare(a[0].deletedAt ?? '')
      : latestVersionUpdate(b).localeCompare(latestVersionUpdate(a)))

  const lastVersionByGroup = new Map<Id, Id>()
  let renamingVersionId: Id | null = null
  let versionNameDraft = ''

  // The same array for as long as the note stays the same, for NoteCard.
  const loneCards = new WeakMap<Note, Note[]>()
  function loneCard(note: Note): Note[] {
    let versions = loneCards.get(note)
    if (!versions) loneCards.set(note, versions = [note])
    return versions
  }

  function groupVersions(notes: Note[]): Note[][] {
    const groups = new Map<Id, Note[]>()
    for (const note of notes) {
      const groupId = noteVersionGroupId(note)
      const versions = groups.get(groupId)
      if (versions) versions.push(note)
      else groups.set(groupId, [note])
    }
    return [...groups].map(([groupId, versions]) => versions.length > 1 ? noteVersionsOf(versions, groupId) : loneCard(versions[0]))
  }

  function cardNote(versions: Note[], selectedNoteId: Id | null): Note {
    const selected = versions.find((note) => note.id === selectedNoteId)
    if (selected) return selected
    const remembered = lastVersionByGroup.get(noteVersionGroupId(versions[0]))
    return versions.find((note) => note.id === remembered)
      ?? versions.reduce((latest, note) => note.updatedAt > latest.updatedAt ? note : latest)
  }

  function binnedVersionLabel(note: Note) {
    if (!note.versionOf && !notes.some((other) => other.versionOf === note.id)) return ''
    return noteVersionLabel(note, noteVersionsOf(notes, noteVersionGroupId(note)))
  }

  function addVersion() {
    if (!selectedNote) return
    const id = onAddVersion(selectedNote.id)
    if (id) onSelect(id)
  }

  function startRenamingVersion(note: Note) {
    renamingVersionId = note.id
    versionNameDraft = noteVersionLabel(note, selectedVersions)
  }

  function finishRenamingVersion(commit: boolean) {
    const noteId = renamingVersionId
    renamingVersionId = null
    if (!commit || !noteId) return
    const note = selectedVersions.find((version) => version.id === noteId)
    if (!note) return
    const name = versionNameDraft.trim()
    const defaultLabel = noteVersionLabel({ ...note, versionName: '' }, selectedVersions)
    onRenameVersion(noteId, name === defaultLabel ? '' : name)
  }

  function handleVersionNameKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault()
      finishRenamingVersion(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finishRenamingVersion(false)
    }
  }

  function trashVersion(noteId: Id) {
    const index = selectedVersions.findIndex((note) => note.id === noteId)
    const nextNoteId = selectedVersions[index + 1]?.id ?? selectedVersions[index - 1]?.id ?? ''
    onTrashVersion(noteId)
    if (noteId === selectedNote?.id && nextNoteId) onSelect(nextNoteId)
  }

  function handleVersionTabKeydown(event: KeyboardEvent, index: number) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next = selectedVersions[(index + (event.key === 'ArrowRight' ? 1 : -1) + selectedVersions.length) % selectedVersions.length]
    onSelect(next.id)
    void tick().then(() => documentElement?.querySelector<HTMLButtonElement>(`[data-note-version-tab="${next.id}"]`)?.focus())
  }

  function selectVersionInput(node: HTMLInputElement) {
    node.focus()
    node.select()
  }

  // Typing replaces only the edited item and its ancestors, so per-object
  // caches keep each keystroke from rescanning every note.
  const wordCounts = new WeakMap<NoteItem, number>()
  function countWords(items: NoteItem[]): number {
    let total = 0
    for (const item of items) {
      let count = wordCounts.get(item)
      if (count === undefined) {
        count = 0
        for (const segment of wordSegmenter.segment(textWithLineBreaks(item))) if (segment.isWordLike) count += 1
        count += countWords(item.children)
        wordCounts.set(item, count)
      }
      total += count
    }
    return total
  }

  const searchTexts = new WeakMap<Note, string>()
  function searchText(note: Note): string {
    let text = searchTexts.get(note)
    if (text === undefined) {
      const visit = (items: NoteItem[]): string => items.map((item) => `${textWithLineBreaks(item)} ${visit(item.children)}`).join(' ')
      text = foldSearchText(`${note.title} ${visit(note.items)}`)
      searchTexts.set(note, text)
    }
    return text
  }

  export function createNote() {
    trashOpen = false
    if (phone) drawerPinned = false
    const id = onCreate()
    onSelect(id)
    void tick().then(() => titleElement?.select())
  }

  export function showNotes() {
    trashOpen = false
    filter = ''
    const noteId = activeNotes.find((note) => note.id === lastActiveNoteId)?.id ?? activeNotes[0]?.id
    if (noteId) onSelect(noteId)
  }

  export function openTrash() {
    trashOpen = true
    filter = ''
    const noteId = trashedNotes.find((note) => note.id === lastTrashNoteId)?.id ?? trashedNotes[0]?.id
    if (noteId) onSelect(noteId)
  }

  async function moveToTrash(noteId: Id) {
    const groups = groupVersions(activeNotes).sort((a, b) => latestVersionUpdate(b).localeCompare(latestVersionUpdate(a)))
    const index = groups.findIndex((versions) => versions.some((note) => note.id === noteId))
    const nextGroup = groups[index + 1] ?? groups[index - 1]
    const nextNoteId = nextGroup ? cardNote(nextGroup, null).id : ''
    if (await onTrash(noteId)) onSelect(nextNoteId)
  }

  async function restoreFromTrash(noteId: Id) {
    onRestore(noteId)
    lastActiveNoteId = noteId
    trashOpen = false
    filter = ''
    onSelect(noteId)
    await tick()
    titleElement?.focus()
  }

  async function permanentlyDelete(noteId: Id) {
    const index = trashedNotes.findIndex((note) => note.id === noteId)
    const nextNoteId = trashedNotes[index + 1]?.id ?? trashedNotes[index - 1]?.id ?? ''
    if (await onPermanentlyDelete(noteId)) onSelect(nextNoteId)
  }

  async function emptyTrash() {
    if (await onEmptyTrash()) onSelect('')
  }

  const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const shortDateWithYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  function readableDate(value: string) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return (date.getFullYear() === new Date().getFullYear() ? shortDate : shortDateWithYear).format(date)
  }

  function deletionCountdown(note: Note) {
    const days = noteTrashDaysRemaining(note)
    if (days <= 1) return 'Permanently deleted within 1 day'
    return `Permanently deleted in ${days} days`
  }

  function autoSizeTitle(node: HTMLTextAreaElement, _title: string) {
    function resize() {
      if (!node.isConnected) return
      node.style.height = '0px'
      const style = getComputedStyle(node)
      // Leave a pixel for WebKit's fractional rounding under the Notes zoom.
      node.style.height = `${Math.ceil(node.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)) + 1}px`
    }

    let width = -1
    let resizeFrame = 0
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(resize)
    })
    observer.observe(node)
    void tick().then(resize)

    return {
      update(_title: string) { void tick().then(resize) },
      destroy() {
        observer.disconnect()
        cancelAnimationFrame(resizeFrame)
      },
    }
  }

  // Enter moves into the end of the note, Tab into its start (P-06).
  async function handleTitleKeydown(event: KeyboardEvent) {
    if (
      (event.key !== 'Enter' && event.key !== 'Tab') ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      !selectedNote
    ) return

    event.preventDefault()
    const edge = event.key === 'Tab' ? 'start' : 'end'
    void noteEditorHost?.focusEdge(edge)
  }

  function focusTitle() {
    const title = titleElement
    if (!title) return
    title.focus()
    title.setSelectionRange(title.value.length, title.value.length)
  }

  function noteScrollContainer(blocksElement = noteEditorHostElement) {
    const noteDocument = blocksElement?.closest<HTMLElement>('.note-document') ?? null
    if (noteDocument && ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)) {
      return noteDocument
    }

    if (window.matchMedia('(max-width: 760px)').matches) {
      return document.scrollingElement as HTMLElement | null
    }

    const workspace = blocksElement?.closest<HTMLElement>('.workspace') ?? null
    if (!workspace) return null

    const documentScroller = document.scrollingElement as HTMLElement | null
    const workspaceCanScroll = workspace.scrollHeight - workspace.clientHeight > 4
    const documentCanScroll = documentScroller && documentScroller.scrollHeight - documentScroller.clientHeight > 4
    return !workspaceCanScroll && documentCanScroll ? documentScroller : workspace
  }

  function isAtNoteBottom(scroller: HTMLElement) {
    return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4
  }

  function trackNoteScrollSpace(node: HTMLDivElement) {
    const initialScroller = noteScrollContainer(node)
    if (!initialScroller) return {}
    let scroller: HTMLElement = initialScroller
    noteScrollViewportHeight = scroller.clientHeight

    let frame: number | null = null
    let remeasure = true
    let measured = false
    let scrollEventTarget: HTMLElement | Document = scroller === document.scrollingElement ? document : scroller
    const updateVisibility = () => {
      frame = null
      // Crossing the narrow-layout breakpoint moves scrolling between the note
      // pane and the page. The old pane then grows with its content; measuring
      // it as a viewport would grow the writing space on every edit.
      const nextScroller = noteScrollContainer(node)
      if (nextScroller && nextScroller !== scroller) {
        cancelNoteBottomFollow()
        scrollEventTarget.removeEventListener('scroll', handleScroll)
        resizeObserver.unobserve(scroller)
        scroller = nextScroller
        scrollEventTarget = scroller === document.scrollingElement ? document : scroller
        scrollEventTarget.addEventListener('scroll', handleScroll, { passive: true })
        resizeObserver.observe(scroller)
        noteRestsAtBottom = isAtNoteBottom(scroller)
        noteRestTop = scroller.scrollTop
        remeasure = true
        measured = false
      }
      noteScrollViewportHeight = scroller.clientHeight
      // Hold the maximum steady while dragging; it follows the drag's own layout.
      if (remeasure && !noteScrollSpaceAdjustmentActive) {
        remeasure = false
        const maxShare = measureMaxNoteScrollSpaceShare(scroller, node)
        // Resizing the space shifts its subpixel rounding, which moves the
        // measurement slightly; following that would resize the space forever.
        const changedPx = Math.abs(maxShare - noteScrollSpaceMaxShare) * scroller.clientHeight / 100
        if (!measured || changedPx > MAX_NOTE_SCROLL_SPACE_TOLERANCE_PX) {
          const followBottom = measured && !touchMedia.matches && isAtNoteBottom(scroller)
          measured = true
          noteScrollSpaceMaxShare = maxShare
          if (followBottom) void scrollNoteToBottomAfterLayout(scroller)
        }
      }
      noteScrollSpaceControlVisible = noteScrollSpaceAdjustmentActive || isAtNoteBottom(scroller)
    }
    const scheduleVisibilityUpdate = () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(updateVisibility)
    }
    const handleScroll = () => {
      // WebKit also fires scroll when a new line grows the note under a reader
      // who stayed put; only moving up leaves the bottom.
      if (scroller.scrollTop < noteRestTop - 1) cancelNoteBottomFollow()
      noteRestsAtBottom = isAtNoteBottom(scroller) || (noteRestsAtBottom && scroller.scrollTop >= noteRestTop - 1)
      noteRestTop = scroller.scrollTop
      noteEditorHost?.noteScrolled()
      scheduleVisibilityUpdate()
    }
    noteRestsAtBottom = isAtNoteBottom(scroller)
    noteRestTop = scroller.scrollTop
    const resizeObserver = new ResizeObserver(() => {
      remeasure = true
      scheduleVisibilityUpdate()
    })

    scrollEventTarget.addEventListener('scroll', handleScroll, { passive: true })
    const handleResize = () => {
      remeasure = true
      scheduleVisibilityUpdate()
    }
    window.addEventListener('resize', handleResize)
    resizeObserver.observe(scroller)
    resizeObserver.observe(node)
    if (noteEditorHostElement) resizeObserver.observe(noteEditorHostElement)
    if (noteTopElement) resizeObserver.observe(noteTopElement)
    scheduleVisibilityUpdate()

    return {
      destroy() {
        scrollEventTarget.removeEventListener('scroll', handleScroll)
        resizeObserver.disconnect()
        window.removeEventListener('resize', handleResize)
        if (frame !== null) window.cancelAnimationFrame(frame)
        noteScrollSpaceControlVisible = false
      },
    }
  }

  function cancelNoteBottomFollow() {
    bottomFollowRequest += 1
    if (bottomFollowFrame !== null) window.cancelAnimationFrame(bottomFollowFrame)
    bottomFollowFrame = null
  }

  async function scrollNoteToBottomAfterLayout(scroller: HTMLElement) {
    const request = ++bottomFollowRequest
    const initialTop = scroller.scrollTop
    await tick()
    if (request !== bottomFollowRequest || !scroller.isConnected) return

    if (bottomFollowFrame !== null) window.cancelAnimationFrame(bottomFollowFrame)
    bottomFollowFrame = window.requestAnimationFrame(() => {
      if (request !== bottomFollowRequest || !scroller.isConnected) return
      bottomFollowFrame = null
      if (scroller.scrollTop < initialTop - 1) return
      scroller.scrollTop = scroller.scrollHeight
    })
  }

  // Writing on the last line keeps the bottom in view, but only when the note
  // was already scrolled there; a reader who scrolled up stays put.
  function handleNoteSelectionChange() {
    if (!noteRestsAtBottom || touchMedia.matches) {
      cancelNoteBottomFollow()
      return
    }
    const selection = document.getSelection()
    const inputs = noteEditorHostElement?.querySelectorAll<HTMLDivElement>('.note-text')
    const lastInput = inputs?.[inputs.length - 1]
    if (!selection?.isCollapsed || !selection.focusNode || !lastInput?.contains(selection.focusNode)
      || !caretIsOnLastVisualLine(lastInput, selection.getRangeAt(0))) {
      cancelNoteBottomFollow()
      return
    }
    const scroller = noteScrollContainer()
    if (scroller && !isAtNoteBottom(scroller)) void scrollNoteToBottomAfterLayout(scroller)
  }

  function caretIsOnLastVisualLine(input: HTMLDivElement, caret: Range) {
    const content = document.createRange()
    content.selectNodeContents(input)
    const lineRects = Array.from(content.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
    if (lineRects.length === 0) return true

    const caretRect = caret.getBoundingClientRect()
    const lastLineTop = Math.max(...lineRects.map((rect) => rect.top))
    const lineHeight = (Number.parseFloat(getComputedStyle(input).lineHeight) || 20) * (input.currentCSSZoom || 1)
    return caretRect.bottom > lastLineTop && caretRect.top < lastLineTop + lineHeight
  }

  function normalizeNoteScrollSpacePercent(value: number) {
    return Number.isFinite(value)
      ? Math.max(0, Math.min(100, Math.round(value)))
      : DEFAULT_NOTE_SCROLL_SPACE_PERCENT
  }

  function noteScrollSpaceShareForPercent(percent: number, maxShare: number) {
    if (percent <= DEFAULT_NOTE_SCROLL_SPACE_PERCENT) {
      return MIN_NOTE_SCROLL_SPACE_SHARE
        + (DEFAULT_NOTE_SCROLL_SPACE_SHARE - MIN_NOTE_SCROLL_SPACE_SHARE) * percent / DEFAULT_NOTE_SCROLL_SPACE_PERCENT
    }

    return DEFAULT_NOTE_SCROLL_SPACE_SHARE
      + (maxShare - DEFAULT_NOTE_SCROLL_SPACE_SHARE)
        * (percent - DEFAULT_NOTE_SCROLL_SPACE_PERCENT) / (100 - DEFAULT_NOTE_SCROLL_SPACE_PERCENT)
  }

  // The largest space that still leaves the last lines readable below the
  // sticky toolbar once scrolled to the bottom. Measured from the live layout,
  // so it holds across window sizes, IMAX, and the Notes zoom.
  function measureMaxNoteScrollSpaceShare(scroller: HTMLElement, space: HTMLElement) {
    const texts = noteEditorHostElement?.querySelectorAll<HTMLElement>('.note-text')
    const lastText = texts?.[texts.length - 1]
    const scrollerRect = scroller.getBoundingClientRect()
    if (!scroller.clientHeight || !scroller.offsetHeight || !lastText) return noteScrollSpaceMaxShare

    // Work in screen pixels: the Notes zoom scales rects but not scroll metrics.
    const zoom = scrollerRect.height / scroller.offsetHeight
    const viewport = scroller.clientHeight * zoom
    const lineHeight = (Number.parseFloat(getComputedStyle(lastText).lineHeight) || 26) * zoom
    const spaceRect = space.getBoundingClientRect()
    const contentBottom = scrollerRect.top + (scroller.clientTop + scroller.scrollHeight - scroller.scrollTop) * zoom
    // Row padding below the last line and the page padding below the space
    // stay in view at the bottom alongside the space itself.
    const lastLine = document.createRange()
    lastLine.selectNodeContents(lastText)
    const lineBottoms = Array.from(lastLine.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => rect.bottom)
    const lastLineBottom = lineBottoms.length > 0 ? Math.max(...lineBottoms) : lastText.getBoundingClientRect().bottom
    const surrounding = (spaceRect.top - lastLineBottom) + (contentBottom - spaceRect.bottom)
    const toolbar = scroller.querySelector<HTMLElement>('[data-note-editor-toolbar], .note-format-toolbar')
    const toolbarReach = toolbar && getComputedStyle(toolbar).position === 'sticky'
      ? toolbar.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(toolbar).top) || 0)
      : 0
    const maxSpace = viewport - toolbarReach - MAX_NOTE_SCROLL_SPACE_VISIBLE_LINES * lineHeight - surrounding
    // Rounded so subpixel layout changes cannot keep resizing the space.
    return Math.round(Math.max(DEFAULT_NOTE_SCROLL_SPACE_SHARE, Math.min(95, maxSpace / viewport * 100)) * 10) / 10
  }

  function updateNoteScrollSpace(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const scroller = noteScrollContainer()
    const keepFollowingBottom = Boolean(scroller && isAtNoteBottom(scroller))
    noteScrollSpacePercent = normalizeNoteScrollSpacePercent(input.valueAsNumber)
    localStorage.setItem(NOTE_SCROLL_SPACE_PERCENT_KEY, String(noteScrollSpacePercent))

    if (scroller && keepFollowingBottom) void scrollNoteToBottomAfterLayout(scroller)
  }

  function beginNoteScrollSpaceAdjustment(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    noteScrollSpaceAdjustmentActive = true
    noteScrollSpaceControlVisible = true
    // Dragging the slider takes focus from the editor while its caret stays
    // painted, so typing still lands but its arrow-key handling stops.
    const active = document.activeElement
    refocusEditorAfterNoteScrollSpaceAdjustment = Boolean(active && noteEditorHostElement?.contains(active))
  }

  async function finishNoteScrollSpaceAdjustment() {
    if (!noteScrollSpaceAdjustmentActive) return
    if (refocusEditorAfterNoteScrollSpaceAdjustment) {
      refocusEditorAfterNoteScrollSpaceAdjustment = false
      noteEditorHost?.focus()
    }

    const scroller = noteScrollContainer()
    if (scroller) await scrollNoteToBottomAfterLayout(scroller)
    await tick()
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        noteScrollSpaceAdjustmentActive = false
        noteScrollSpaceControlVisible = Boolean(scroller && isAtNoteBottom(scroller))
      })
    })
  }

  // Split panes and narrow windows: wrap the header rows and trim side padding
  // so every control and the full text width stay visible.
  const NARROW_PANE_WIDTH = 560
  let narrowPane = false
  function trackPaneWidth(node: HTMLElement) {
    const observer = new ResizeObserver(([entry]) => { narrowPane = entry.contentRect.width < NARROW_PANE_WIDTH })
    observer.observe(node)
    return { destroy: () => observer.disconnect() }
  }

  // Outside IMAX the title rows stay above the scrolling text, with the toolbar
  // right below them. Rows that would fill the pane (a very long title) scroll away.
  const MAX_PINNED_TOP_SHARE = 0.4
  let noteTopHeight = 0
  let noteTopPinned = false
  function trackNoteTop(node: HTMLElement) {
    const observer = new ResizeObserver(() => {
      noteTopHeight = node.offsetHeight
      noteTopPinned = noteTopHeight > 0 && noteTopHeight <= (documentElement?.clientHeight ?? 0) * MAX_PINNED_TOP_SHARE
    })
    observer.observe(node)
    if (documentElement) observer.observe(documentElement)
    return { destroy: () => observer.disconnect() }
  }

  // A tap in the empty space under a note continues writing at its end.
  function writeAtEnd(event: MouseEvent) {
    if ((event as PointerEvent).pointerType !== 'touch' || trashOpen || !(event.target instanceof Element)
      || event.target.closest('.note-document-head, [data-note-text-input], a, button, input, textarea, label')) return
    if (event.clientY > (noteEditorHostElement?.getBoundingClientRect().top ?? Infinity)) void noteEditorHost?.focusEdge('end')
  }

  onMount(() => {
    phoneMedia.addEventListener('change', updatePhone)
    const storedPercent = localStorage.getItem(NOTE_SCROLL_SPACE_PERCENT_KEY)
    noteScrollSpacePercent = storedPercent === null
      ? DEFAULT_NOTE_SCROLL_SPACE_PERCENT
      : normalizeNoteScrollSpacePercent(Number(storedPercent))
  })

  export function rememberBeforeLeaving() {
    noteEditorHost?.rememberBeforeLeaving()
  }

  onDestroy(() => {
    phoneMedia.removeEventListener('change', updatePhone)
    if (editableNoteId) onLeave(editableNoteId)
    editableNoteId = null
    cancelNoteBottomFollow()
    noteScrollSpaceAdjustmentActive = false
  })
</script>

<svelte:document on:selectionchange={handleNoteSelectionChange} />
<svelte:window
  on:keydown|capture={closeDrawerOnEscape}
  on:pointerup={finishNoteScrollSpaceAdjustment}
  on:pointercancel={finishNoteScrollSpaceAdjustment}
  on:pagehide={leaveOnPageHide}
/>

{#snippet noteActions(note: Note)}
  <div class="note-actions">
    {#if trashOpen}
      <button class="primary" type="button" on:click={() => restoreFromTrash(note.id)}>Restore</button>
      <button class="ghost danger" type="button" on:click={() => permanentlyDelete(note.id)}>Delete now</button>
    {:else}
      <button
        type="button"
        class="note-resurface-toggle"
        class:active={resurfaceDays !== null}
        aria-expanded={resurfacePickerOpen}
        aria-label={resurfaceDays === null ? 'Resurface' : `Resurface ${resurfaceLabel(resurfaceDays)}`}
        title="Resurface: show while generating a day, every so often"
        on:click={() => (resurfacePickerOpen = !resurfacePickerOpen)}
      >{#if !phone}<span aria-hidden="true">Resurface</span>{/if}<ResurfaceIcon size={phone ? 20 : 16} /></button>
      <button type="button" aria-label="New version" title="Start another version from a copy of this one" on:click={addVersion}>
        {#if phone}<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2M14 11.5v5M11.5 14h5" /></svg>{:else}New version{/if}
      </button>
      <button class="ghost danger" type="button" aria-label="Bin it" title={selectedVersions.length > 1 ? 'Move every version of this note to the Bin' : undefined} on:click={() => moveToTrash(note.id)}>
        {#if phone}<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" /></svg>{:else}Bin it{/if}
      </button>
    {/if}
    {#if onClosePane}
      <button class="ghost note-pane-close" type="button" aria-label="Close pane" title="Close pane" on:click={onClosePane}>×</button>
    {/if}
  </div>
{/snippet}

{#snippet noteWordCount()}
  <span class="note-word-count" title="Words in the note body">{wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}</span>
{/snippet}

<div class="notes-workspace" class:narrow-pane={narrowPane} use:trackPaneWidth>
    <div
      class="notes-drawer"
      class:open={drawerOpen}
      role="presentation"
      bind:this={drawerElement}
      on:pointerenter={enterDrawer}
      on:pointerleave={leaveDrawer}
      on:focusout={closeDrawerOnFocusOut}
    >
      <button
        bind:this={drawerToggle}
        class="notes-drawer-toggle"
        type="button"
        aria-label={trashOpen ? 'Binned notes' : 'Note list'}
        aria-expanded={drawerOpen}
        aria-controls={`notes-sidebar${paneId}`}
        on:click={() => { drawerPinned = !drawerPinned }}
      ><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d={phone ? 'M4 6h16M4 12h16M4 18h10' : 'M4 7h16M4 12h16M4 17h16'} /></svg>{#if phone && !trashOpen}<span aria-hidden="true">All notes</span>{/if}</button>
      {#if phone}
        {#if trashOpen}{#if !drawerOpen}<button class="notes-back-link" type="button" aria-label="Back to Notes" on:click={showNotes}><span aria-hidden="true">←</span> Notes</button>{/if}
        {:else if selectedNote}{@render noteWordCount()}{/if}
        {#if selectedNote}{@render noteActions(selectedNote)}{/if}
        <button class="notes-drawer-backdrop" type="button" tabindex="-1" aria-label="Close note list" on:click={() => (drawerPinned = false)}></button>
      {/if}
      <aside id={`notes-sidebar${paneId}`} class="notes-sidebar" class:notes-trash-open={trashOpen} aria-label="Notes">
        {#if trashOpen}
          <div class="notes-sidebar-head">
            <h3>Bin</h3>
            {#if trashedNotes.length > 0}<button class="ghost danger note-empty-trash" type="button" aria-label="Empty Bin" on:click={emptyTrash}>Empty</button>{/if}
          </div>
        {/if}
        <div class="notes-filter-row">
          {#if !trashOpen}
            <button
              class="note-new"
              type="button"
              title={`New note (${newNoteShortcutLabel})`}
              aria-keyshortcuts="Control+N Meta+N"
              on:click={createNote}
            >
              <span>New</span><kbd class="note-new-shortcut" aria-hidden="true">{newNoteShortcutLabel}</kbd>
            </button>
          {/if}
          <label class="notes-filter-field">
            <input
              bind:this={filterElement}
              class="notes-filter"
              type="search"
              bind:value={filter}
              placeholder={trashOpen ? 'Filter Bin' : 'Filter'}
              aria-label={trashOpen ? 'Filter Bin' : 'Filter notes'}
              aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
            />
            {#if !filter}<kbd class="note-new-shortcut notes-filter-shortcut" aria-hidden="true">{filterShortcutLabel}</kbd>{/if}
          </label>
          {#if !trashOpen}
            <button
              type="button"
              class="notes-resurface-filter"
              class:active={resurfacingOnly}
              aria-pressed={resurfacingOnly}
              aria-label="Only notes that resurface"
              title="Only notes that resurface"
              on:click={() => (resurfacingOnly = !resurfacingOnly)}
            ><ResurfaceIcon /></button>
          {/if}
        </div>
        <div class="notes-list">
          {#each filteredCards as versions (noteVersionGroupId(versions[0]) + (trashOpen ? `:${versions[0].id}` : ''))}
            <NoteCard
              {versions}
              {cardNote}
              selectedNoteId={selectedNote?.id ?? null}
              {trashOpen}
              versionLabel={trashOpen ? binnedVersionLabel(versions[0]) : ''}
              {resurfacing}
              {readableDate}
              draggable={!trashOpen && !phone && onNoteDragStart !== null}
              onSelect={selectFromDrawer}
              onDragStart={startNoteDrag}
              onDragEnd={onNoteDragEnd}
            />
          {/each}
          {#if visibleNotes.length > 0 && filteredCards.length === 0}<p class="notes-no-match">No matching notes.</p>{/if}
        </div>
        {#if trashOpen}<button class="notes-back-link" type="button" on:click={showNotes}><span aria-hidden="true">←</span> Back to Notes</button>{/if}
        {#if !trashOpen && phone}<button class="notes-back-link" type="button" on:click={openTrash}>View Bin</button>{/if}
      </aside>
    </div>

  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
  <section on:click={writeAtEnd} data-balance-link={selectedNote ? `balance://note/${selectedNote.id}` : undefined} bind:this={documentElement} class="note-document" class:top-pinned={noteTopPinned} style:--note-top-height={`${noteTopHeight}px`} aria-label="Note" use:externalNotePaste={`${selectedNoteId}:${trashOpen}`}>
    {#if selectedNote}
      <div class="note-document-top" bind:this={noteTopElement} use:trackNoteTop>
        <header class="note-document-head">
          {#if trashOpen}
            <h1 class="note-title note-trashed-title">{selectedNote.title.trim() || 'Untitled note'}</h1>
          {:else}
            <textarea bind:this={titleElement} id={`note-title${paneId}`} class="note-title" rows="1" value={selectedNote.title} use:autoSizeTitle={selectedNote.title} placeholder="Untitled note" aria-label="Note title" on:input={(event) => onRename(selectedNote!.id, event.currentTarget.value)} on:keydown={handleTitleKeydown}></textarea>
          {/if}
          {#if !phone}{@render noteActions(selectedNote)}{/if}
          {#if resurfacePickerOpen && !trashOpen}
            <div class="note-resurface-picker">
              <div class="note-resurface-choices" role="group" aria-labelledby={`note-resurface-every${paneId}`}>
                <span id={`note-resurface-every${paneId}`} class="note-resurface-every">Resurface every</span>
                {#each [null, ...NOTE_RESURFACE_CHOICES] as days (days ?? 'off')}
                  <button type="button" class:primary={days === resurfaceDays} aria-pressed={days === resurfaceDays} on:click={() => chooseResurfacing(days)}>{days === null ? 'Off' : resurfaceLabel(days)}</button>
                {/each}
              </div>
              {#if resurfaceDays !== null}
                <textarea
                  class="note-resurface-reason"
                  rows="1"
                  placeholder="Why resurface it?"
                  aria-label="Resurface reason"
                  value={resurfaceRecord?.reason ?? ''}
                  use:autoGrow={resurfaceRecord?.reason ?? ''}
                  on:input={(event) => onSetResurfacingReason(selectedNote!.id, event.currentTarget.value)}
                ></textarea>
              {/if}
            </div>
          {/if}
          {#if !phone}{@render noteWordCount()}{/if}
        </header>

        {#if !trashOpen && selectedVersions.length > 1}
          <div class="note-version-tabs" role="tablist" aria-label="Versions">
            {#each selectedVersions as version, index (version.id)}
              {@const label = noteVersionLabel(version, selectedVersions)}
              <div class="note-version-tab" class:active={version.id === selectedNote.id}>
                {#if renamingVersionId === version.id}
                  <input
                    class="note-version-name"
                    bind:value={versionNameDraft}
                    aria-label="Version name"
                    use:selectVersionInput
                    on:keydown={handleVersionNameKeydown}
                    on:blur={() => finishRenamingVersion(true)}
                  />
                {:else}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={version.id === selectedNote.id}
                    tabindex={version.id === selectedNote.id ? 0 : -1}
                    title="Double-click to rename"
                    data-note-version-tab={version.id}
                    data-balance-link={`balance://note/${version.id}`}
                    on:click={() => onSelect(version.id)}
                    on:dblclick={() => startRenamingVersion(version)}
                    on:keydown={(event) => handleVersionTabKeydown(event, index)}
                  >{label}</button>
                  <button
                    class="note-version-close"
                    type="button"
                    aria-label={`Bin ${label}`}
                    title={`Move ${label} to the Bin`}
                    on:click={() => trashVersion(version.id)}
                  >×</button>
                {/if}
              </div>
            {/each}
            <button class="note-version-add" type="button" aria-label="New version" title="Start another version from a copy of this one" on:click={addVersion}>+</button>
          </div>
        {/if}
      </div>

      {#if trashOpen}
        <div class="note-trash-notice" role="status">
          <span aria-hidden="true">⌛</span>
          <div>
            <strong>{deletionCountdown(selectedNote)}</strong>
            <small>Notes stay in Bin for {NOTE_TRASH_RETENTION_DAYS} days. Restore this note to edit it again.</small>
          </div>
        </div>
        <div class="note-blocks note-readonly-blocks">
          {#if selectedNote.items.length === 0}
            <p class="note-readonly-empty">This note is empty.</p>
          {:else}
            {#each selectedNote.items as item (item.id)}
              <ReadOnlyNoteItem {item} siblings={selectedNote.items} />
            {/each}
          {/if}
        </div>
      {:else}
          <div class="note-blocks note-editor-blocks" bind:this={noteEditorHostElement}>
            <NoteEditorHost
              bind:this={noteEditorHost}
              note={selectedNote}
              {historyRevision}
              store={{ patchNoteItem: patchItem, patchNoteItemsDone: patchItemsDone, replaceNoteItems: replaceItems }}
              {listTemplates}
              {metrics}
              notes={activeNotes}
              {onOpenLink}
              {onAddItem}
              onFocusTitle={focusTitle}
              scrollContainer={noteScrollContainer}
              {viewStatesByNote}
              {onViewStateChange}
            />
          </div>
      {/if}

    {:else}
      <div class="empty-state note-empty">
        {#if trashOpen}
          <div class="note-empty-trash-icon" aria-hidden="true">✓</div>
          <h3>Bin is empty</h3>
          <p>Binned notes stay here for {NOTE_TRASH_RETENTION_DAYS} days before they are permanently deleted.</p>
        {:else}
          <h3>{activeNotes.length === 0 ? 'Your notes live here' : 'Choose a note'}</h3>
          <p>Keep reference material, lists, and ideas separate from any particular day.</p>
          <button
            class="primary note-empty-new"
            type="button"
            title={`New note (${newNoteShortcutLabel})`}
            aria-keyshortcuts="Control+N Meta+N"
            on:click={createNote}
          >
            <span>+ New note</span><kbd class="note-new-shortcut" aria-hidden="true">{newNoteShortcutLabel}</kbd>
          </button>
        {/if}
      </div>
    {/if}
    {#if selectedNote && !trashOpen}
      <div
        class="note-scroll-space"
        style={`--note-scroll-space-height: ${noteScrollSpaceHeight}px; --note-scroll-space-progress: ${noteScrollSpacePercent}%`}
        use:trackNoteScrollSpace
      >
        <label class="note-scroll-space-control" class:visible={noteScrollSpaceControlVisible}>
          <span class="note-scroll-space-slider">
            <input
              class="note-scroll-space-native-slider"
              type="range"
              min="0"
              max="100"
              step="1"
              value={noteScrollSpacePercent}
              aria-label="Bottom writing space"
              aria-valuetext={`${noteScrollSpaceShare.toFixed(1)}% of note area`}
              on:input={updateNoteScrollSpace}
              on:pointerdown={beginNoteScrollSpaceAdjustment}
            />
            <span class="note-scroll-space-track" aria-hidden="true"></span>
            <span class="note-scroll-space-fill" aria-hidden="true"></span>
            <span class="note-scroll-space-thumb" aria-hidden="true"></span>
          </span>
        </label>
      </div>
    {/if}
  </section>
</div>
