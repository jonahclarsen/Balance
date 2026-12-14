<svelte:options immutable />

<script lang="ts">
  import { isTauri } from '@tauri-apps/api/core'
  import { confirm as confirmDialog } from '@tauri-apps/plugin-dialog'
  import { tick } from 'svelte'
  import type { Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note, Project } from './types'
  import { plannerStore } from './store'
  import OverlayModal from './OverlayModal.svelte'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import { showCaretOnResize } from './showCaretOnResize'
  import { projectRootTask } from './projectTasks'
  import { buildItemTimeWarnings, type ItemLink } from './planner'
  import { isProjectActive, PROJECT_ACTIVE_DAY_COUNTS } from './projects'

  export let project: Project
  export let now: number
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void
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
  export let allowPageNavigation = false
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  const tasks = plannerStore.projectTasks
  let pickingDays = false

  $: root = projectRootTask(project)
  $: active = isProjectActive(project, now)

  function shortDate(iso: string) {
    const date = new Date(iso)
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
  }
  function activeEnd(iso: string) {
    return new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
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
    onClose()
  }
  function setStatus(project: Project, status: 'open' | 'completed' | 'archived') {
    plannerStore.setProjectStatus(project.id, status)
    onClose()
  }
  async function deleteForever(project: Project) {
    const prompt = `Delete “${project.name}” forever? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(prompt, { title: 'Delete project?', kind: 'warning' })
      : window.confirm(prompt)
    if (confirmed) plannerStore.permanentlyDeleteArchivedProject(project.id)
  }
</script>

<OverlayModal
  linkURL={`balance://projects/${project.id}`}
  ariaLabel={`${project.name} details`}
  z={65}
  fill
  headerless
  backdropStyle={allowPageNavigation ? '--overlay-phone-top-inset: var(--mobile-header-height);' : ''}
  {onClose}
>
  <div class="project-details" id={'project-details-' + project.id} style:--project-color={project.color}>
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
        {onOpenLink}
        projectName
        hideTime
        collapsible
      />
      <button class="add-row" type="button" on:click={() => addTask(project.id)}>+ Add item</button>
    </div>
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
      {#if active}<p class="project-status">Active until {activeEnd(project.activeUntil!)}</p>{/if}
      {#if pickingDays}
        <p class="project-status">For how many days?</p>
        <div class="project-days" role="group" aria-label="Days active">
          {#each PROJECT_ACTIVE_DAY_COUNTS as days}
            <button type="button" aria-label={`${days} ${days === 1 ? 'day' : 'days'}`} on:click={() => activate(project, days)}>{days}</button>
          {/each}
        </div>
      {/if}
      <div class="project-actions">
        {#if !pickingDays}<button class="primary" type="button" on:click={() => pickingDays = true}>{active ? 'Change' : 'Mark active'}</button>{/if}
        {#if active}<button type="button" on:click={() => activate(project, 0)}>Stop</button>{/if}
        <button type="button" on:click={() => setStatus(project, 'completed')}>Complete</button>
        <button type="button" on:click={() => setStatus(project, 'archived')}>Archive</button>
      </div>
    {/if}
  </div>
</OverlayModal>

<style>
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
