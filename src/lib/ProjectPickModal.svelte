<script lang="ts">
  import type { Id, Project } from './types'
  import type { ItemLink } from './planner'
  import OverlayModal from './OverlayModal.svelte'
  import ProjectQuote from './ProjectQuote.svelte'
  import ProjectHistoryNoteEditor from './ProjectHistoryNoteEditor.svelte'
  import { filterProjectsByPhrase, historyDayHeading, isProjectActive, isProjectOpen, outgoingHistoryDay, projectHistoryNoteId } from './projects'

  export let projects: Project[]
  export let date: string
  export let active = true
  export let onAdd: (name: string) => Id | null
  export let onAddToDay: (() => void) | undefined = undefined
  export let onSort: (() => void) | undefined = undefined
  export let onDone: (activeIds: Id[]) => void
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void = () => {}

  let selected = new Set<Id>()
  let name = ''
  let search = ''

  const noteDays = [...new Set([outgoingHistoryDay(projects, date) ?? date, date])]
  $: open = projects.filter(isProjectOpen)
  $: picked = new Set(open.filter((project) => isProjectActive(project)).map(({ id }) => id))
  $: matching = new Set(filterProjectsByPhrase(open, search).map(({ id }) => id))
  $: shown = open.filter(({ id }) => matching.has(id) || selected.has(id) || picked.has(id))
  $: selection = open.filter(({ id }) => selected.has(id) && !picked.has(id)).map(({ id }) => id)

  function toggle(id: Id) {
    selected = new Set(selected.has(id) ? [...selected].filter((other) => other !== id) : [...selected, id])
  }
  function add() {
    const id = onAdd(name)
    if (!id) return
    name = ''
    selected = new Set([...selected, id])
  }
</script>

<OverlayModal title="Pick projects" z={68} maxWidth={480} {active} {onClose}>
  <svelte:fragment slot="header-actions">
    {#if onSort}<button type="button" on:click={onSort}>Sort</button>{/if}
  </svelte:fragment>
  <div class="project-pick">
    <ProjectQuote />
    {#if onAddToDay}
      <div class="tools">
        <button type="button" on:click={onAddToDay}>Add to day</button>
      </div>
    {/if}
    {#each noteDays as day (day)}
      <section class="session" aria-label={historyDayHeading(day)}>
        <h3 class="note-static-heading">{historyDayHeading(day)}</h3>
        <ProjectHistoryNoteEditor noteId={projectHistoryNoteId(day)} {onOpenLink} />
      </section>
    {/each}
    {#if open.length > 1}
      <input class="search" type="search" bind:value={search} placeholder="Search projects…" aria-label="Search projects" />
    {/if}
    <form on:submit|preventDefault={add}>
      <input bind:value={name} placeholder="New project" aria-label="New project name" />
      <button type="submit" disabled={!name.trim()}>Add</button>
    </form>
    <ul>
      {#each shown as project (project.id)}
        <li>
          <button
            class="pick"
            type="button"
            aria-pressed={selected.has(project.id) || picked.has(project.id)}
            disabled={picked.has(project.id)}
            on:click={() => toggle(project.id)}
          >{project.name}{#if picked.has(project.id)}<small>Active</small>{/if}</button>
        </li>
      {/each}
    </ul>
    <button class="primary" type="button" disabled={!selection.length && open.length > picked.size} on:click={() => onDone(selection)}>
      {open.length > picked.size ? 'Pick' : 'Done'}
    </button>
  </div>
</OverlayModal>

<style>
  .project-pick { display: grid; gap: 14px; }
  .tools { display: flex; flex-wrap: wrap; gap: 6px; }
  .session { display: grid; gap: 10px; min-width: 0; }
  ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
  li { display: flex; align-items: center; gap: 6px; min-width: 0; }
  li button { font-size: 13px; padding: 7px 10px; }
  li button[aria-pressed='true'] { background: var(--accent); border-color: var(--accent); color: var(--paper); }
  .pick { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; text-align: left; font-size: 14px; overflow-wrap: anywhere; }
  .pick small { flex-shrink: 0; white-space: nowrap; margin-left: auto; color: var(--muted); font-size: 12px; }
  .pick[aria-pressed='true'] small { color: inherit; }
  .search { min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper-strong); color: var(--ink); font: inherit; font-size: 14px; }
  form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
  form input { min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper-strong); color: var(--ink); font: inherit; font-size: 14px; }
  form button { font-size: 13px; padding: 7px 12px; }
</style>
