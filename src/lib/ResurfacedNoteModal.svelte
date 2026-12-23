<script lang="ts">
  import OverlayModal from './OverlayModal.svelte'
  import ReadOnlyNoteItem from './ReadOnlyNoteItem.svelte'
  import { navigationURL } from './navigationLinks'
  import { openClickedLink, openRenderedLinkFromShortcut } from './externalLinks'
  import type { ItemLink } from './planner'
  import type { Note, NoteResurfacing } from './types'

  export let active = true
  export let note: Note
  export let record: NoteResurfacing
  // Either way it comes back at the same interval; changing that takes
  // opening the note, so pushing it back isn't one click away.
  export let onDone: () => void
  export let onOpen: () => void
  export let onCopy: () => void
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void
  // Search, Add idea or the shortcuts list is open on top and owns the keyboard.
  export let suspended = false

  let noteBlocks: HTMLElement

  function handleKeydown(event: KeyboardEvent) {
    if (!active || suspended || event.metaKey || event.ctrlKey || event.repeat) return
    if (event.altKey) {
      if (!event.shiftKey && event.code === 'KeyG' && openRenderedLinkFromShortcut(noteBlocks.innerHTML, onOpenLink)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea, [contenteditable="true"]')) return
    const key = event.key.toLowerCase()
    if (event.key === 'Enter') onDone()
    else if (key === 'o') onOpen()
    else if (key === 'c') onCopy()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
</script>

<svelte:window on:keydown={handleKeydown} />

<OverlayModal title={note.title.trim() || 'Untitled note'} linkURL={navigationURL('note', note.id)} z={70} {active} {onClose} fill>
  <div class="resurfaced-note">
    <div class="resurfaced-note-body">
      {#if record.reason?.trim()}
        <p class="resurfaced-note-reason">{record.reason}</p>
      {/if}
      <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
      <div class="note-blocks" bind:this={noteBlocks} on:click={(event) => openClickedLink(event, onOpenLink)}>
        {#each note.items as item (item.id)}
          <ReadOnlyNoteItem {item} siblings={note.items} />
        {/each}
      </div>
    </div>
    <div class="resurfaced-note-next">
      <button class="primary shortcut-button" type="button" aria-keyshortcuts="Enter" on:click={onDone}><span>Done</span><kbd class="nav-shortcut" aria-hidden="true">↩</kbd></button>
      <button class="shortcut-button" type="button" aria-keyshortcuts="O" on:click={onOpen}><span>Open note</span><kbd class="nav-shortcut" aria-hidden="true">O</kbd></button>
      <button class="shortcut-button" type="button" aria-keyshortcuts="C" on:click={onCopy}><span>Copy to new note</span><kbd class="nav-shortcut" aria-hidden="true">C</kbd></button>
    </div>
  </div>
</OverlayModal>

<style>
  .resurfaced-note {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: min(420px, 70vw);
  }

  .resurfaced-note-body {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .resurfaced-note-next {
    display: flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }

  .resurfaced-note-reason {
    margin: 0 0 16px;
    padding: 10px 14px;
    border-left: 3px solid var(--accent);
    border-radius: 0 6px 6px 0;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    font-size: 15px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
