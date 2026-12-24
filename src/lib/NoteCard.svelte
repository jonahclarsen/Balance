<svelte:options immutable />

<script module lang="ts">
  import { textWithLineBreaks } from './planner'
  import type { Note } from './types'

  // Kept between visits to Notes, which mounts every card again.
  const previewTexts = new WeakMap<Note, string>()
  function previewText(note: Note): string {
    let preview = previewTexts.get(note)
    if (preview === undefined) previewTexts.set(note, preview = buildPreviewText(note))
    return preview
  }

  // Lines read as two spaces apart; the no-break space keeps HTML from collapsing them.
  function buildPreviewText(note: Note): string {
    let preview = ''
    function visit(items: Note['items']) {
      for (const item of items) {
        for (const line of textWithLineBreaks(item).split('\n')) {
          const text = line.trim().replace(/\s+/g, ' ')
          if (!text) continue
          preview += (preview ? '\u00a0 ' : '') + text
          if (preview.length >= 90) return
        }
        visit(item.children)
        if (preview.length >= 90) return
      }
    }
    visit(note.items)
    return preview.slice(0, 90)
  }
</script>

<script lang="ts">
  import ResurfaceIcon from './ResurfaceIcon.svelte'
  import { resurfaceLabel } from './noteResurfacing'
  import { latestVersionUpdate } from './noteVersions'
  import type { Id, NoteResurfacing } from './types'

  // Pass the same array while none of the versions changes: the card then stays
  // as it is while another note is being written.
  export let versions: Note[]
  // Which version the card shows.
  export let cardNote: (versions: Note[], selectedNoteId: Id | null) => Note
  export let selectedNoteId: Id | null
  export let trashOpen: boolean
  export let versionLabel: string
  export let resurfacing: NoteResurfacing[]
  export let readableDate: (value: string) => string
  export let draggable: boolean
  export let onSelect: (noteId: Id) => void
  export let onDragStart: (event: DragEvent, noteId: Id) => void
  export let onDragEnd: () => void

  $: note = trashOpen ? versions[0] : cardNote(versions, selectedNoteId)
  $: resurfaceDays = trashOpen ? undefined : versions.map((version) => resurfacing.find(({ id }) => id === version.id)?.days).find((days) => days !== undefined)
  $: updatedAt = trashOpen ? note.deletedAt ?? note.updatedAt : latestVersionUpdate(versions)
</script>

<div class="note-card-row" data-balance-link={`balance://note/${note.id}`}>
  <button
    type="button"
    class="note-card"
    class:active={note.id === selectedNoteId}
    {draggable}
    on:dragstart={(event) => onDragStart(event, note.id)}
    on:dragend={onDragEnd}
    on:click={() => onSelect(note.id)}
  >
    <strong>{note.title.trim() || 'Untitled note'}{#if versionLabel}<small class="note-card-version"> · {versionLabel}</small>{/if}</strong>
    <span>{previewText(note) || 'Empty note'}</span>
    {#if versions.length > 1}<small class="note-card-versions">{versions.length} versions</small>{/if}
    {#if resurfaceDays !== undefined}<small class="note-card-resurface" title="Resurfaces">{resurfaceLabel(resurfaceDays)}<ResurfaceIcon size={13} /></small>{/if}
    <time datetime={updatedAt}>{readableDate(updatedAt)}</time>
  </button>
</div>
