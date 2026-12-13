<svelte:options immutable />

<script lang="ts">
  import { isTauri } from '@tauri-apps/api/core'
  import { confirm as confirmDialog } from '@tauri-apps/plugin-dialog'
  import { onDestroy, tick } from 'svelte'
  import type { Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note, Project } from './types'
  import { plannerStore } from './store'
  import ProjectCard from './ProjectCard.svelte'
  import ProjectHistory from './ProjectHistory.svelte'
  import OverlayModal from './OverlayModal.svelte'
  import { mountInContentShell } from './contentShellOverlay'
  import RichTextEditor from './RichTextEditor.svelte'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import { showCaretOnResize } from './showCaretOnResize'
  import { projectRootTask } from './projectTasks'
  import { buildItemTimeWarnings, type ItemLink } from './planner'
  import { filterProjectsByPhrase, isProjectActive, isProjectOpen, PROJECT_ACTIVE_DAY_COUNTS } from './projects'
  export let projects: Project[] = []
  export let linkedProjectId = ''
  // Refreshed by the app each minute so active projects lapse on time.
  export let now = Date.now()
  export let onOpenLink: (link: ItemLink) => void = () => {}
  // History is its own page, so the app remembers it like List History.
  export let showingHistory = false
  export let onShowHistory: () => void = () => {}
  export let onHideHistory: () => void = () => {}
  export let onSort: () => void = () => {}
  export let onPick: () => void = () => {}
  export let searchShortcutLabel = ''
  let name = ''
  let nameHtml = ''
  // Bumped after adding so the still-focused name editor clears its DOM.
  let formResets = 0
  // The project whose tasks are open; the app edits them like Today's.
  export let openProjectId = ''
  export let selection: {
    ids: Set<Id>
    dragging: boolean
    onPointerDown: (itemId: Id, event: PointerEvent) => void
    onPointerMove: (event: PointerEvent) => void
    onPointerEnter: (itemId: Id) => void
    onMobileStart: (itemId: Id) => void
    onMobileToggle: (itemId: Id) => void
    onShiftArrow: (itemId: Id, direction: MoveDirection) => void
    toggleDone: (projectId: Id) => boolean | null
  }
  export let moveItem: (projectId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) => void
  export let moveItemWithinLevel: (projectId: Id, itemId: Id, direction: MoveDirection) => boolean | void
  export let onCopyItem: (projectId: Id, itemId: Id) => void
  export let onPasteItem: (projectId: Id, itemId: Id) => void | Promise<void>
  export let onCutItem: (projectId: Id, itemId: Id) => void
  export let mobile = false
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  const tasks = plannerStore.projectTasks
  let pickingDays = false
  let highlightedId = ''
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  let search = ''
  let searchInput: HTMLInputElement | undefined
  export function focusSearch() {
    searchInput?.focus()
    searchInput?.select()
  }
  $: searching = Boolean(search.trim())
  $: shown = filterProjectsByPhrase(projects, search)
  // Open projects lead with the most recently edited.
  $: open = shown.filter(isProjectOpen).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  $: active = open.filter((project) => isProjectActive(project, now))
  $: inactive = open.filter((project) => !active.includes(project))
  $: completed = shown.filter((project) => !project.archived && project.completedAt).sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))
  $: archived = shown.filter((project) => project.archived).sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''))
  $: details = projects.find((project) => project.id === openProjectId)
  $: detailsActive = details ? active.includes(details) : false
  $: if (openProjectId && !details) closeDetails()

  function shortDate(iso: string) {
    const date = new Date(iso)
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
  }
  function weekday(iso: string) {
    return new Date(iso).toLocaleDateString(undefined, { weekday: 'short' })
  }
  function activeEnd(iso: string) {
    return new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  }

  $: if (linkedProjectId) void reveal(linkedProjectId)
  async function reveal(id: string) {
    // A search could be hiding the linked project.
    search = ''
    await tick()
    document.getElementById(`project-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    await highlight(id)
    if (projects.some((project) => project.id === id)) openProject(id)
  }
  async function highlight(id: string) {
    highlightedId = ''
    await tick()
    highlightedId = id
    clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => highlightedId = '', 1700)
  }
  onDestroy(() => clearTimeout(highlightTimer))

  function openDetailsLink(link: ItemLink) {
    closeDetails()
    onOpenLink(link)
  }

  function openProject(id: string) {
    openProjectId = id
    pickingDays = false
  }
  function closeDetails() {
    openProjectId = ''
    pickingDays = false
  }
  async function add() {
    const id = plannerStore.addProject(name, nameHtml)
    if (id) {
      name = ''
      nameHtml = ''
      formResets += 1
      void highlight(id)
    }
    // Stay in the field (an Add click moves focus to the button) to add the next one.
    await tick()
    focusAtEnd(document.querySelector<HTMLElement>('[data-rich-text-input-id="new-project-name"]'))
  }
  function focusAtEnd(field: HTMLElement | null) {
    if (!field) return
    field.focus({ preventScroll: true })
    const range = document.createRange()
    range.selectNodeContents(field)
    range.collapse(false)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
  function focusNameAtEnd(node: HTMLElement) {
    void tick().then(() => {
      // Leave focus alone if a click already landed in a task.
      if (!node.contains(document.activeElement)) focusAtEnd(node.querySelector<HTMLElement>('[contenteditable]'))
    })
  }
  async function addTask(projectId: Id) {
    const itemId = tasks.addRootPlanItem(projectId)
    await tick()
    document.querySelector<HTMLElement>(`.project-tasks [data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`)?.focus()
  }
  function activate(project: Project, days: number) {
    plannerStore.setProjectActiveDays(project.id, days)
    closeDetails()
  }
  function setStatus(project: Project, status: 'open' | 'completed' | 'archived') {
    plannerStore.setProjectStatus(project.id, status)
    closeDetails()
  }
  async function deleteForever(project: Project) {
    const prompt = `Delete “${project.name}” forever? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(prompt, { title: 'Delete project?', kind: 'warning' })
      : window.confirm(prompt)
    if (confirmed) plannerStore.permanentlyDeleteArchivedProject(project.id)
  }
</script>

<section class="projects-panel" aria-label="Projects">
  {#if showingHistory}
  <header class="page-header projects-header history-header">
    <button class="ghost projects-back" type="button" on:click={onHideHistory}><span aria-hidden="true">‹</span>Back</button>
    <h2>History</h2>
  </header>
  <ProjectHistory {projects} {onOpenLink} />
  {:else}
  <header class="page-header projects-header">
    <h2>Projects</h2>
    <div class="page-actions projects-header-actions">
      <input class="projects-search" type="search" aria-label="Search projects" placeholder={`Search projects…${searchShortcutLabel ? ` (${searchShortcutLabel})` : ''}`} bind:this={searchInput} bind:value={search} />
      <button class="page-action" type="button" on:click={onPick}>Pick</button>
      <button class="page-action" type="button" on:click={onSort}>Sort</button>
      <button class="page-action" type="button" on:click={onShowHistory}>History</button>
    </div>
  </header>
  {#if linkedProjectId && !projects.some((project) => project.id === linkedProjectId)}<p class="muted">Project unavailable.</p>{/if}
  <form class="project-add" aria-label="Add a new project" on:submit|preventDefault={add}>
    <RichTextEditor
      className="rich-text-field"
      kind="project-name"
      inputId="new-project-name"
      placeholder="New project"
      html={nameHtml}
      text={name}
      ariaLabel="New project name"
      revision={$plannerStore.historyRevision + formResets}
      singleLine
      onKeyDown={(_editor, event) => {
        if (event.key !== 'Enter' || event.isComposing) return
        event.preventDefault()
        void add()
      }}
      onChange={(html, text) => {
        nameHtml = html
        name = text
      }}
    />
    <button class="primary" type="submit" disabled={!name.trim()}>Add</button>
  </form>
  {#if active.length}
    <section class="project-section" aria-labelledby="active-projects-title">
      <h3 id="active-projects-title">Active <span class="count">{active.length}</span></h3>
      <div class="project-list">{#each active as project (project.id)}<ProjectCard {project} {search} active note={`until ${weekday(project.activeUntil!)}`} highlighted={highlightedId === project.id} onOpen={openProject} />{/each}</div>
    </section>
  {/if}
  {#if inactive.length || (!active.length && !searching)}
    <section class="project-section" aria-labelledby="open-projects-title">
      <h3 id="open-projects-title">Open <span class="count">{inactive.length}</span></h3>
      <div class="project-list">{#each inactive as project (project.id)}<ProjectCard {project} {search} highlighted={highlightedId === project.id} onOpen={openProject} />{/each}</div>
      {#if !open.length}<p class="muted">None.</p>{/if}
    </section>
  {/if}
  {#if searching && !shown.length}
    <div class="projects-no-match">
      <p class="muted">No projects match “{search.trim()}”.</p>
      <button class="ghost" type="button" on:click={() => search = ''}>Clear search</button>
    </div>
  {/if}
  {#if completed.length}
    <section class="project-section" aria-labelledby="completed-projects-title">
      <h3 id="completed-projects-title">Completed <span class="count">{completed.length}</span></h3>
      <div class="project-list">{#each completed as project (project.id)}<ProjectCard {project} {search} note={shortDate(project.completedAt!)} highlighted={highlightedId === project.id} onOpen={openProject} />{/each}</div>
    </section>
  {/if}
  {#if archived.length}
    <section class="project-section" aria-labelledby="archived-projects-title">
      <h3 id="archived-projects-title">Archived <span class="count">{archived.length}</span></h3>
      <div class="project-list">{#each archived as project (project.id)}<ProjectCard {project} {search} note={project.archivedAt ? shortDate(project.archivedAt) : ''} highlighted={highlightedId === project.id} onOpen={openProject} />{/each}</div>
    </section>
  {/if}
  {/if}
  {#if details}
    {@const project = details}
    {@const root = projectRootTask(project)}
    <div class="details-overlay" use:mountInContentShell>
    <OverlayModal linkURL={`balance://projects/${project.id}`} ariaLabel={`${project.name} details`} z={65} fill headerless onClose={closeDetails}>
    <div class="project-details" id={'project-details-' + project.id} style:--project-color={project.color}>
      {#key project.id}
      <div class="project-tasks" data-plan-item-scope={project.id} use:focusNameAtEnd use:showCaretOnResize>
        <PlanItemEditor
          item={root}
          allItems={root.children}
          timeWarnings={buildItemTimeWarnings(root.children)}
          planId={project.id}
          patchItem={tasks.patchPlanItem}
          patchItemsDone={tasks.patchPlanItemsDone}
          toggleSelectedDone={selection.toggleDone}
          splitItem={tasks.splitPlanItem}
          backspaceItemAtStart={tasks.backspacePlanItemAtStart}
          deleteItem={tasks.deletePlanItem}
          deleteItemPreservingChildren={tasks.deletePlanItemPreservingChildren}
          {moveItem}
          {moveItemWithinLevel}
          outdentItem={tasks.outdentPlanItem}
          historyRevision={$plannerStore.historyRevision}
          selectedItemIds={selection.ids}
          selectionDragging={selection.dragging}
          {mobile}
          mobileSelectionMode={mobile && selection.ids.size > 0}
          onSelectionPointerDown={selection.onPointerDown}
          onSelectionPointerMove={selection.onPointerMove}
          onSelectionPointerEnter={selection.onPointerEnter}
          onMobileSelectionStart={selection.onMobileStart}
          onMobileSelectionToggle={selection.onMobileToggle}
          onTextShiftArrow={selection.onShiftArrow}
          {onCopyItem}
          {onPasteItem}
          {onCutItem}
          {listTemplates}
          {metrics}
          {notes}
          onOpenLink={openDetailsLink}
          projectName
          hideTime
          collapsible
        />
        <button class="add-row" type="button" on:click={() => addTask(project.id)}>+ Add item</button>
      </div>
      {/key}
      {#if project.archived}
        <p class="project-status">Archived{project.archivedAt ? ` ${shortDate(project.archivedAt)}` : ''}</p>
        <div class="project-actions">
          <button type="button" on:click={() => setStatus(project, 'open')}>Restore</button>
          <button class="ghost danger" type="button" on:click={() => deleteForever(project)}>Delete forever</button>
        </div>
      {:else if project.completedAt}
        <p class="project-status">Completed {shortDate(project.completedAt)}</p>
        <div class="project-actions">
          <button type="button" on:click={() => setStatus(project, 'open')}>Reopen</button>
          <button type="button" on:click={() => setStatus(project, 'archived')}>Archive</button>
        </div>
      {:else}
        {#if detailsActive}<p class="project-status">Active until {activeEnd(project.activeUntil!)}</p>{/if}
        {#if pickingDays}
          <p class="project-status">For how many days?</p>
          <div class="project-days" role="group" aria-label="Days active">
            {#each PROJECT_ACTIVE_DAY_COUNTS as days}
              <button type="button" aria-label={`${days} ${days === 1 ? 'day' : 'days'}`} on:click={() => activate(project, days)}>{days}</button>
            {/each}
          </div>
        {/if}
        <div class="project-actions">
          {#if !pickingDays}<button class="primary" type="button" on:click={() => pickingDays = true}>{detailsActive ? 'Change' : 'Mark active'}</button>{/if}
          {#if detailsActive}<button type="button" on:click={() => activate(project, 0)}>Stop</button>{/if}
          <button type="button" on:click={() => setStatus(project, 'completed')}>Complete</button>
          <button type="button" on:click={() => setStatus(project, 'archived')}>Archive</button>
        </div>
      {/if}
    </div>
    </OverlayModal>
    </div>
  {/if}
</section>

<style>
  .projects-panel { min-width: 0; max-width: 640px; }
  .details-overlay { display: contents; }
  .page-header h2 { margin: 0; }
  .projects-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .history-header button { font-size: 14px; padding: 6px 10px; }
  .projects-header-actions { display: flex; align-items: center; justify-content: flex-end; flex: 1 1 auto; gap: 6px; min-width: 0; }
  .projects-search { flex: 0 1 260px; min-width: min(100%, 21ch); min-height: 36px; }
  .projects-header-actions { flex-wrap: wrap; }
  .projects-header:not(.history-header) { flex-wrap: wrap; }
  @media (max-width: 540px) {
    .projects-header-actions { flex-basis: 100%; justify-content: flex-start; }
    .projects-header-actions .projects-search { flex: 1 1 max(20ch, 45%); }
  }
  @media (max-width: 760px) {
    .projects-header:not(.history-header) { align-items: stretch; }
    .projects-search { flex-grow: 1; }
  }
  .projects-no-match { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .projects-no-match p { margin: 0; }
  .projects-no-match button { font-size: 14px; padding: 6px 10px; }
  .history-header { justify-content: flex-start; }
  .projects-back { padding-left: 8px; }
  .projects-back span { margin-right: 4px; font-size: 1.3em; line-height: 0.8; }
  /* IMAX hides page headers; keep this one, minus its title, for History and Back. */
  :global(.app-shell.page-maximized) .projects-panel .page-header { display: flex; }
  :global(.app-shell.page-maximized) .projects-panel .page-header h2 { visibility: hidden; }
  .project-add { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; margin-bottom: 20px; }
  .project-add button { font-size: 14px; padding: 8px 12px; }
  .project-section + .project-section { margin-top: 24px; }
  .project-section h3 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--muted); }
  .project-section h3 .count { margin-left: 4px; font-weight: 400; font-variant-numeric: tabular-nums; }
  .project-list { position: relative; display: grid; gap: 6px; }
  .project-list :global(.project-card) { cursor: pointer; }
  /* The inset keeps focus rings inside the scroll clip, and the tasks clear of the close button. */
  .project-details { display: flex; flex-direction: column; gap: 12px; overflow-y: auto; margin: -4px; padding: 28px 4px 4px; }
  .project-details > * { flex-shrink: 0; }
  /* The tasks grow with their text and only scroll once the card hits its max height.
     They shrink no further than this, so on short screens the card scrolls instead. */
  .project-details .project-tasks { --tree-sticky-base: 0px; flex-shrink: 1; min-height: 96px; overflow-y: auto; }
  .project-status { margin: 0; color: var(--muted); font-size: 13px; }
  .project-actions, .project-days { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .project-actions button { font-size: 14px; padding: 8px 10px; }
  .project-days button { min-width: 40px; font-size: 15px; padding: 8px 0; font-variant-numeric: tabular-nums; }
</style>
