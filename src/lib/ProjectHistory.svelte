<script lang="ts">
  import { getProjectSortLayouts } from './legacyProjectSort'
  import { sortHistoryPreviews } from './sortHistoryPreviews'
  import type { Id, NoteItem, Project } from './types'
  import type { ItemLink } from './planner'
  import { plannerStore } from './store'
  import ProjectHistoryNoteEditor from './ProjectHistoryNoteEditor.svelte'
  import {
    formatProjectTimestamp, historyDayHeading, PROJECT_BACKSTORY_NOTE_ID, projectHistoryNoteDay,
    projectHistoryNoteId, projectHistoryPeriods,
  } from './projects'
  export let projects: Project[] = []
  export let onOpenLink: (link: ItemLink) => void = () => {}
  export let onOpenProject: (projectId: Id) => void = () => {}

  $: notedDays = $plannerStore.projectHistoryNotes.flatMap((note) => {
    const day = projectHistoryNoteDay(note.id)
    return day && hasContent(note.items) ? [day] : []
  })
  $: periods = projectHistoryPeriods(projects, notedDays)
  function hasContent(items: NoteItem[]): boolean {
    return items.some((item) => item.text.trim() || item.kind !== 'paragraph' || item.children.length)
  }
</script>

<div class="project-history" use:sortHistoryPreviews={getProjectSortLayouts($plannerStore)}>
  {#each periods as period (period.day)}
    <section class="history-period" aria-label={historyDayHeading(period.day)}>
      <h3 class="note-static-heading">{historyDayHeading(period.day)}</h3>
      {#if period.entries.length}
        <ul>
          {#each period.entries as entry (entry.period.id)}
            <li style:--project-color={entry.project.color}>
              <button class="history-row" type="button" on:click={() => onOpenProject(entry.project.id)}>
                <span class="project-dot" aria-hidden="true"></span>
                <span class="history-name">{entry.project.name}</span>
                {#if entry.period.end}
                  <span class="history-time">
                    <span>Started {formatProjectTimestamp(entry.period.start)}</span>
                    <span>{entry.period.outcome === 'completed' ? 'Completed' : entry.period.outcome === 'archived' ? 'Archived' : entry.period.outcome === 'stopped' ? 'Stopped' : 'Ended'} {formatProjectTimestamp(entry.period.end)}</span>
                  </span>
                {:else}
                  <span class="history-time">Started {formatProjectTimestamp(entry.period.start)} · Active</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      <ProjectHistoryNoteEditor noteId={projectHistoryNoteId(period.day)} {onOpenLink} />
    </section>
  {/each}
  <section class="history-period" aria-label="backstory">
    <h3 class="note-static-heading">backstory</h3>
    <ProjectHistoryNoteEditor noteId={PROJECT_BACKSTORY_NOTE_ID} {onOpenLink} />
  </section>
</div>

<style>
  .project-history :global(.history-sort-link)::after {
    content: ''; display: block; width: 132px; height: 84px; margin: 5px 0 4px;
    background: var(--sort-history-image) left center / contain no-repeat;
  }
  .project-history { display: grid; gap: 28px; }
  .history-period { display: grid; gap: 10px; min-width: 0; }
  ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
  .history-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; width: 100%; text-align: left; font-size: 14px; padding: 9px 12px; }
  .history-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .history-time { grid-column: 2; display: flex; flex-wrap: wrap; gap: 3px 12px; color: var(--muted); font-size: 13px; }
  .project-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--project-color); }
</style>
