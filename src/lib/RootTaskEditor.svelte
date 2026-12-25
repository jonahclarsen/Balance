<svelte:options immutable />

<script context="module" lang="ts">
  import type { RowSelection } from './rowSelection'
  import type { Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note } from './types'

  // The app's row selection, clipboard and links for the tree being edited.
  export type TaskTreeContext = {
    selection: {
      ids: RowSelection
      dragging: boolean
      onPointerDown: (itemId: Id, event: PointerEvent) => void
      onPointerMove: (event: PointerEvent) => void
      onPointerEnter: (itemId: Id) => void
      onMobileStart: (itemId: Id) => void
      onMobileToggle: (itemId: Id) => void
      onShiftArrow: (itemId: Id, direction: MoveDirection) => void
      toggleDone: (rootId: Id) => boolean | null
    }
    moveItem: (rootId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) => void
    moveItemWithinLevel: (rootId: Id, itemId: Id, direction: MoveDirection) => boolean | void
    onCopyItem: (rootId: Id, itemId: Id) => void
    onPasteItem: (rootId: Id, itemId: Id) => void | Promise<void>
    onCutItem: (rootId: Id, itemId: Id) => void
    mobile: boolean
    mobileSelectionMode: boolean
    listTemplates: ListTemplate[]
    metrics: Metric[]
    notes: Note[]
  }
</script>

<script lang="ts">
  import { tick } from 'svelte'
  import PlanItemEditor from './PlanItemEditor.svelte'
  import { buildItemTimeWarnings, type ItemLink } from './planner'
  import { plannerStore } from './store'
  import type { PlanItem } from './types'

  // Edits one fixed task, a project's name or an idea, and everything under it.
  export let root: PlanItem
  export let actions: typeof plannerStore.projectTasks
  export let context: TaskTreeContext
  export let onOpenLink: (link: ItemLink) => void
  export let projectName = false
  export let placeholder: string | undefined = undefined

  $: selection = context.selection

  let addButton: HTMLButtonElement
  async function addTask() {
    const itemId = actions.addRootPlanItem(root.id)
    await tick()
    addButton.closest('[data-plan-item-scope]')
      ?.querySelector<HTMLElement>(`[data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`)?.focus()
  }
</script>

<PlanItemEditor
  item={root}
  allItems={root.children}
  timeWarnings={buildItemTimeWarnings(root.children)}
  planId={root.id}
  patchItem={actions.patchPlanItem}
  patchItems={actions.patchPlanItems}
  patchItemsDone={actions.patchPlanItemsDone}
  toggleSelectedDone={selection.toggleDone}
  splitItem={actions.splitPlanItem}
  backspaceItemAtStart={actions.backspacePlanItemAtStart}
  deleteItem={actions.deletePlanItem}
  deleteItemPreservingChildren={actions.deletePlanItemPreservingChildren}
  moveItem={context.moveItem}
  moveItemWithinLevel={context.moveItemWithinLevel}
  outdentItem={actions.outdentPlanItem}
  historyRevision={$plannerStore.historyRevision}
  selectedItemIds={selection.ids}
  selectionDragging={selection.dragging}
  mobile={context.mobile}
  mobileSelectionMode={context.mobileSelectionMode}
  onSelectionPointerDown={selection.onPointerDown}
  onSelectionPointerMove={selection.onPointerMove}
  onSelectionPointerEnter={selection.onPointerEnter}
  onMobileSelectionStart={selection.onMobileStart}
  onMobileSelectionToggle={selection.onMobileToggle}
  onTextShiftArrow={selection.onShiftArrow}
  onCopyItem={context.onCopyItem}
  onPasteItem={context.onPasteItem}
  onCutItem={context.onCutItem}
  listTemplates={context.listTemplates}
  metrics={context.metrics}
  notes={context.notes}
  {onOpenLink}
  {placeholder}
  {projectName}
  fixed
  hideTime
  collapsible
>
  <slot name="trailing" slot="trailing" />
</PlanItemEditor>
<button class="add-row" type="button" bind:this={addButton} on:click={addTask}>+ Add item</button>
