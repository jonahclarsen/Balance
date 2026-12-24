<svelte:options immutable />

<script context="module" lang="ts">
  import type { RowSelection } from './rowSelection'
  import type { TreeEditorSelection } from './treeEditorSelection'
  // Where each project's details were left, so reopening them picks up there.
  const savedPlaces = new Map<string, { selection: TreeEditorSelection | null; detailsScroll: number; tasksScroll: number }>()
</script>

<script lang="ts">
  import { isTauri } from '@tauri-apps/api/core'
  import { confirm as confirmDialog } from '@tauri-apps/plugin-dialog'
  import { tick } from 'svelte'
  import type { Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note, Project } from './types'
  import { plannerStore } from './store'
  import OverlayModal from './OverlayModal.svelte'
  import ColorSwatches from './ColorSwatches.svelte'
  import { MODE_COLORS } from './situate/core'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import { showCaretOnResize } from './showCaretOnResize'
  import { captureTreeEditorSelection, restoreTreeEditorSelection } from './treeEditorSelection'
  import { projectRootTask } from './projectTasks'
  import { buildItemTimeWarnings, type ItemLink } from './planner'
  import { formatProjectTimestamp, isProjectActive, projectStartedAt } from './projects'

  export let project: Project
  export let onClose: () => void
  export let onOpenLink: (link: ItemLink) => void
  export let selection: {
    ids: RowSelection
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

  $: root = projectRootTask(project)
  $: active = isProjectActive(project)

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
      if (node.contains(document.activeElement)) return
      const saved = savedPlaces.get(project.id)?.selection
      restoreTreeEditorSelection(saved ?? null, { sameContent: false })
      if (!saved || !node.contains(document.activeElement)) focusAtEnd(node.querySelector<HTMLElement>('[contenteditable]'))
    })
  }
  // Remember the caret and scroll positions as they change: by the time the
  // modal closes, focus has usually left it.
  function rememberPlace(details: HTMLElement) {
    const tasks = details.querySelector<HTMLElement>('.project-tasks')!
    const projectId = project.id
    const saved = savedPlaces.get(projectId)
    const place = { selection: saved?.selection ?? null, detailsScroll: saved?.detailsScroll ?? 0, tasksScroll: saved?.tasksScroll ?? 0 }
    // Before the caret is restored, so focusing it can't scroll anything first.
    void tick().then(() => {
      details.scrollTop = place.detailsScroll
      tasks.scrollTop = place.tasksScroll
      savedPlaces.set(projectId, place)
    })
    const recordSelection = () => {
      const selection = captureTreeEditorSelection(tasks)
      if (selection) place.selection = selection
    }
    const recordScroll = () => {
      place.detailsScroll = details.scrollTop
      place.tasksScroll = tasks.scrollTop
    }
    document.addEventListener('selectionchange', recordSelection)
    details.addEventListener('scroll', recordScroll, { capture: true, passive: true })
    return {
      destroy() {
        document.removeEventListener('selectionchange', recordSelection)
        details.removeEventListener('scroll', recordScroll, { capture: true })
      },
    }
  }
  async function addTask(projectId: Id) {
    const itemId = tasks.addRootPlanItem(projectId)
    await tick()
    document.querySelector<HTMLElement>(`.project-tasks [data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`)?.focus()
  }
  function activate(project: Project, active: boolean) {
    plannerStore.setProjectActive(project.id, active)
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
  maxWidth={1040}
  height={10000}
  fill
  headerless
  backdropStyle={allowPageNavigation ? '--overlay-phone-top-inset: var(--mobile-header-height);' : ''}
  {onClose}
>
  <div class="project-details" id={'project-details-' + project.id} style:--project-color={project.color} use:rememberPlace>
    <div class="project-tasks" data-plan-item-scope={project.id} use:focusNameAtEnd use:showCaretOnResize>
      <PlanItemEditor
        item={root}
        allItems={root.children}
        timeWarnings={buildItemTimeWarnings(root.children)}
        planId={project.id}
        patchItem={tasks.patchPlanItem}
        patchItems={tasks.patchPlanItems}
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
    <ColorSwatches colors={MODE_COLORS} value={project.color} onSelect={(color) => plannerStore.setProjectColor(project.id, color)} />
    {#if project.archived}
      <p class="project-status">Archived{project.archivedAt ? ` ${formatProjectTimestamp(project.archivedAt)}` : ''}</p>
      <div class="project-actions">
        <button type="button" on:click={() => setStatus(project, 'open')}>Restore</button>
        <button class="ghost danger" type="button" on:click={() => deleteForever(project)}>Delete forever</button>
      </div>
    {:else if project.completedAt}
      <p class="project-status">Completed {formatProjectTimestamp(project.completedAt)}</p>
      <div class="project-actions">
        <button type="button" on:click={() => setStatus(project, 'open')}>Reopen</button>
        <button type="button" on:click={() => setStatus(project, 'archived')}>Archive</button>
      </div>
    {:else}
      {#if active}<p class="project-status">Started {formatProjectTimestamp(projectStartedAt(project))}</p>{/if}
      <div class="project-actions">
        {#if active}
          <button type="button" on:click={() => activate(project, false)}>Stop</button>
        {:else}
          <button class="primary" type="button" on:click={() => activate(project, true)}>Mark active</button>
        {/if}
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
  /* Tasks sit under the project name, so indent them from there to match Today. */
  .project-details .project-tasks { --tree-sticky-base: 0px; --depth-base: 1; flex-shrink: 1; min-height: 96px; overflow-y: auto; }
  .project-status { margin: 0; color: var(--muted); font-size: 13px; }
  .project-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .project-actions button { font-size: 14px; padding: 8px 10px; }
</style>
