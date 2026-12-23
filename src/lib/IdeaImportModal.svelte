<script lang="ts" module>
  import type { NoteItem as DraftItem } from './types'

  // Escape or the close button can be a slip, so the next Import picks the
  // list back up. Importing or Cancel discards it.
  let keptDraft: DraftItem[] | null = null
</script>

<script lang="ts">
  import OverlayModal from './OverlayModal.svelte'
  import { externalNotePaste } from './externalNotePaste'
  import { countIdeas, countIdeaWords, ideaListHTML, ideasFromNoteItems, parseIdeaImport } from './ideas'
  import NoteEditorHost from './noteEditor/NoteEditorHost.svelte'
  import type { NoteEditorStore } from './noteEditor/NoteEditorAdapter'
  import { createNoteItem, patchNoteChecklistItemsDone, reconcileNoteChecklistItems } from './planner'
  import type { ItemLink } from './planner'
  import type { NoteItem, PlanItem } from './types'

  // One checklist to paste into and tidy before importing: each top-level row
  // becomes an idea and nested rows its sub-items. The draft lives only here,
  // in the Notes editor, with its own undo.
  export let onImport: (items: PlanItem[]) => void
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void = () => {}

  const TYPING_MERGE_MS = 1000

  let note: { id: string; items: NoteItem[] } = { id: 'idea-import', items: keptDraft ?? [createNoteItem('', 'checklist')] }
  let historyRevision = 0
  let past: NoteItem[][] = []
  let future: NoteItem[][] = []
  let typing: { key: string; at: number } | null = null

  $: items = ideasFromNoteItems(note.items)
  $: total = countIdeas(items)
  $: words = countIdeaWords(items)

  function commit(next: NoteItem[], typingKey: string | null = null) {
    const now = Date.now()
    if (!typingKey || typing?.key !== typingKey || now - typing.at > TYPING_MERGE_MS) past = [...past, note.items]
    typing = typingKey ? { key: typingKey, at: now } : null
    future = []
    note = { ...note, items: next }
  }

  function travel(from: NoteItem[][], to: NoteItem[][]): [NoteItem[][], NoteItem[][]] {
    const target = from.at(-1)
    if (!target) return [from, to]
    const left = [...to, note.items]
    note = { ...note, items: target }
    historyRevision += 1
    typing = null
    return [from.slice(0, -1), left]
  }

  function patchItem(list: NoteItem[], itemId: string, patch: Partial<NoteItem>): NoteItem[] {
    return list.map((item) => item.id === itemId ? { ...item, ...patch } : { ...item, children: patchItem(item.children, itemId, patch) })
  }

  const store: NoteEditorStore = {
    patchNoteItem: (_noteId, itemId, patch, options) =>
      commit(patchItem(note.items, itemId, patch), options?.mergeHistory === false ? null : options?.mergeKey ?? itemId),
    patchNoteItemsDone: (_noteId, itemIds, done) => commit(patchNoteChecklistItemsDone(note.items, itemIds, done)),
    replaceNoteItems: (_noteId, next) => commit(reconcileNoteChecklistItems(next)),
  }

  // Every paste arrives as ideas do: checklist rows keeping their formatting
  // and nesting. A single line joins the row it is pasted into.
  function convertPaste({ html, text }: { html: string; text: string }) {
    const ideas = parseIdeaImport(html, text)
    const [first] = ideas
    if (!first) return { html: '', text }
    if (ideas.length === 1 && first.children.length === 0) return { html: first.html, text: first.text }
    return { html: ideaListHTML(ideas), text: '' }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) submit()
  }

  function submit() {
    if (items.length === 0) return
    keptDraft = null
    onImport(items)
  }

  function cancel() {
    keptDraft = null
    onClose()
  }

  function dismiss() {
    keptDraft = items.length > 0 ? note.items : null
    onClose()
  }
</script>

<OverlayModal title="Import to Backlog" z={70} maxWidth={720} fill phoneFill closeOnBackdrop={items.length === 0} onClose={dismiss}>
  <!-- Only adds Cmd/Ctrl+Enter to submit. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <form class="idea-import" data-native-undo on:submit|preventDefault={submit} on:keydown|capture={handleKeydown}>
    <div class="idea-import-list" use:externalNotePaste={{ context: note.id, convert: convertPaste }}>
      <NoteEditorHost
        {note}
        {historyRevision}
        {store}
        ariaLabel="Ideas to import"
        autoFocus
        {onOpenLink}
        onUndo={() => { [past, future] = travel(past, future) }}
        onRedo={() => { [future, past] = travel(future, past) }}
      />
    </div>
    <div class="modal-actions">
      {#if items.length > 0}
        <span class="idea-import-count" role="status">{items.length} {items.length === 1 ? 'idea' : 'ideas'}{total > items.length ? ` (${total} with sub-items)` : ''} · {words.toLocaleString()} {words === 1 ? 'word' : 'words'}</span>
      {/if}
      <button type="button" on:click={cancel}>Cancel</button>
      <button class="primary" type="submit" disabled={items.length === 0}>Import</button>
    </div>
  </form>
</OverlayModal>

<style>
  .idea-import { display: flex; flex-direction: column; gap: 12px; }
  .idea-import-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .idea-import .modal-actions { flex: none; align-items: center; }
  .idea-import-count { flex: 1 1 0; min-width: 0; color: var(--muted); font-size: 13px; }
  /* Formatting comes from shortcuts and the slash menu; on phones the toolbar
     still docks above the keyboard, which moves it out of this wrapper. */
  .idea-import :global(.note-format-toolbar) { display: none; }
  .idea-import :global(.note-single-block .note-text[data-placeholder]::before) { content: 'Paste or type a list'; }
</style>
