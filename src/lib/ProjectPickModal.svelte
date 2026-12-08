<script lang="ts">
  import type { Id, Project } from './types'
  import type { ItemLink } from './planner'
  import OverlayModal from './OverlayModal.svelte'
  import ProjectHistoryNoteEditor from './ProjectHistoryNoteEditor.svelte'
  import { endedProjectsOn, filterProjectsByPhrase, historyDayHeading, isProjectOpen, outgoingHistoryDay, PROJECT_ACTIVE_DAY_COUNTS, projectHistoryNoteId } from './projects'

  // Asked while generating a day that would start with no active project:
  // settle the projects whose stretch ended, then pick the next ones.
  export let projects: Project[]
  export let date: string
  export let active = true
  export let onAdd: (name: string) => Id | null
  export let onAddToDay: (() => void) | undefined = undefined
  export let onSort: (() => void) | undefined = undefined
  export let onDone: (endings: Record<Id, 'completed' | 'archived' | 'open'>, activeIds: Id[], days: number) => void
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void = () => {}

  let endings: Record<Id, 'completed' | 'archived'> = {}
  let selected = new Set<Id>()
  let name = ''
  let search = ''

  // Ended projects lead and keep their place while being settled.
  const endedIds = new Set(endedProjectsOn(projects, date).map(({ id }) => id))
  // Writing about the outgoing session, then the upcoming one.
  const noteDays = [...new Set([outgoingHistoryDay(projects, date) ?? date, date])]
  $: open = projects.filter(isProjectOpen)
  $: rows = [...open.filter(({ id }) => endedIds.has(id)), ...open.filter(({ id }) => !endedIds.has(id))]
  $: pickable = rows.filter(({ id }) => !endings[id])
  // Picked and ended projects stay listed while filtering.
  $: matching = new Set(filterProjectsByPhrase(rows, search).map(({ id }) => id))
  $: shown = rows.filter(({ id }) => matching.has(id) || selected.has(id) || endedIds.has(id))

  function toggle(id: Id) {
    selected = new Set(selected.has(id) ? [...selected].filter((other) => other !== id) : [...selected, id])
  }
  function settle(id: Id, ending: 'completed' | 'archived') {
    const { [id]: previous, ...rest } = endings
    endings = previous === ending ? rest : { ...rest, [id]: ending }
    if (selected.has(id)) toggle(id)
  }
  function add() {
    const id = onAdd(name)
    if (!id) return
    name = ''
    selected = new Set([...selected, id])
  }
  function finish(days: number) {
    const all = Object.fromEntries([...endedIds].map((id) => [id, endings[id] ?? 'open'] as const))
    onDone(all, [...selected].filter((id) => !endings[id]), days)
  }
</script>

<OverlayModal title="Pick projects" z={68} maxWidth={480} {active} {onClose}>
  <div class="project-pick">
    <p class="muted">Define an achievable ‘definition of done’ for the period.</p>
    {#if onAddToDay || onSort}
      <div class="tools">
        {#if onAddToDay}
          <button type="button" on:click={onAddToDay}>Add to day</button>
        {/if}
        {#if onSort}
          <button type="button" on:click={onSort}>Sort</button>
        {/if}
      </div>
    {/if}
    {#each noteDays as day (day)}
      <section class="session" aria-label={historyDayHeading(day)}>
        <h3 class="note-static-heading">{historyDayHeading(day)}</h3>
        <ProjectHistoryNoteEditor noteId={projectHistoryNoteId(day)} {onOpenLink} />
      </section>
    {/each}
    {#if rows.length > 1}
      <input class="search" type="search" bind:value={search} placeholder="Search projects…" aria-label="Search projects" />
    {/if}
    <form on:submit|preventDefault={add}>
      <input bind:value={name} placeholder="New project" aria-label="New project name" />
      <button type="submit" disabled={!name.trim()}>Add</button>
    </form>
    <ul>
      {#each shown as project (project.id)}
        <li class:settled={endings[project.id]}>
          <button
            class="pick"
            type="button"
            aria-pressed={selected.has(project.id)}
            disabled={Boolean(endings[project.id])}
            on:click={() => toggle(project.id)}
          >{project.name}{#if endedIds.has(project.id)}<small>ended</small>{/if}</button>
          {#if endedIds.has(project.id)}
            <button type="button" aria-pressed={endings[project.id] === 'completed'} on:click={() => settle(project.id, 'completed')}>Complete</button>
            <button type="button" aria-pressed={endings[project.id] === 'archived'} on:click={() => settle(project.id, 'archived')}>Archive</button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if pickable.length > 0}
      <div class="days" role="group" aria-label="Days active">
        <span>Days</span>
        {#each PROJECT_ACTIVE_DAY_COUNTS as days}
          <button
            class="primary"
            type="button"
            disabled={selected.size === 0}
            aria-label={`${days} ${days === 1 ? 'day' : 'days'}`}
            on:click={() => finish(days)}
          >{days}</button>
        {/each}
      </div>
    {:else}
      <button class="primary" type="button" on:click={() => finish(1)}>Continue</button>
    {/if}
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
  .settled .pick { text-decoration: line-through; opacity: .55; }
  .search { min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper-strong); color: var(--ink); font: inherit; font-size: 14px; }
  form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
  form input { min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper-strong); color: var(--ink); font: inherit; font-size: 14px; }
  form button { font-size: 13px; padding: 7px 12px; }
  .days { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .days span { color: var(--muted); font-size: 13px; margin-right: 4px; }
  .days button { min-width: 40px; padding: 8px 0; font-size: 15px; font-variant-numeric: tabular-nums; }
  .days button:disabled { opacity: .45; cursor: default; }
</style>
