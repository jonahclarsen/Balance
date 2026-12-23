<script lang="ts">
  import { tick } from 'svelte'
  import ClockIcon from './ClockIcon.svelte'
  import { defaultTemplateItemTimeRange, hasActiveTimeRange, linkifyItemText, MAX_TIMELINE_MINUTES, type ItemLink, type ItemTimeWarning } from './planner'
  import { revealCaret, scrollMovedItemsIntoView } from './itemScroll'
  import ListExpansionField from './ListExpansionField.svelte'
  import ProbabilitySlider from './ProbabilitySlider.svelte'
  import RichTextEditor from './RichTextEditor.svelte'
  import TimeRange, { type TimeShiftTarget } from './TimeRange.svelte'
  import { NO_ROW_SELECTION, type RowSelection } from './rowSelection'
  import EachItem from './EachItem.svelte'
  import TreeItemRow from './TreeItemRow.svelte'
  import type { Id, ListTemplate, Metric, MoveDirection, MovePlacement, Note, TemplateItem, TemplateItemCondition, TemplateOption, TemplateListExpansion, TemplateQuestion } from './types'

  type TextChangeOptions = {
    mergeHistory?: boolean
    mergeKey?: string
    mergeWindowMs?: number
  }

  const TIME_DRAG_MERGE_WINDOW_MS = 1500
  const PROBABILITY_DRAG_MERGE_WINDOW_MS = 1500

  export let item: TemplateItem
  export let allItems: TemplateItem[]
  export let timeWarnings: ReadonlyMap<Id, ItemTimeWarning>
  export let depth = 0
  export let templateId: Id
  export let parentId: Id | null = null
  export let patchItem: (
    templateId: Id,
    itemId: Id,
    patch: Partial<TemplateItem>,
    options?: TextChangeOptions,
  ) => void
  // The next two change several rows as one undo entry.
  export let patchItems: (
    templateId: Id,
    patches: { itemId: Id; patch: Partial<TemplateItem> }[],
    options?: TextChangeOptions,
  ) => void
  export let patchOptionProbabilities: (
    templateId: Id,
    changes: { itemId: Id; optionId: Id; probability: number }[],
    options?: TextChangeOptions,
  ) => void
  export let splitItem: (
    templateId: Id,
    itemId: Id,
    optionId: Id,
    patch: Partial<TemplateOption>,
    after: { html: string; text: string },
  ) => Id
  export let backspaceOptionAtStart: (
    templateId: Id,
    itemId: Id,
    optionId: Id,
  ) => { focusOptionId: Id; focusOffset: number } | null = () => null
  export let deleteItem: (templateId: Id, itemId: Id) => void
  export let deleteItemPreservingChildren: (templateId: Id, itemId: Id) => void = deleteItem
  export let moveItem: (templateId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) => void
  export let moveItemWithinLevel: (templateId: Id, itemId: Id, direction: MoveDirection) => void
  export let outdentItem: (templateId: Id, itemId: Id) => void
  export let addOption: (templateId: Id, itemId: Id) => void
  export let splitOption: (
    templateId: Id,
    itemId: Id,
    optionId: Id,
    before: { html: string; text: string },
    after: { html: string; text: string },
  ) => Id | null
  export let patchOption: (
    templateId: Id,
    itemId: Id,
    optionId: Id,
    patch: Partial<TemplateOption>,
    options?: TextChangeOptions,
  ) => void
  export let deleteOption: (templateId: Id, itemId: Id, optionId: Id) => void
  export let historyRevision: number
  export let selectedItemIds: RowSelection = NO_ROW_SELECTION
  export let selectionDragging = false
  export let onSelectionPointerDown: (itemId: Id, event: PointerEvent) => void = () => {}
  export let onSelectionPointerMove: (event: PointerEvent) => void = () => {}
  export let onSelectionPointerEnter: (itemId: Id) => void = () => {}
  export let onTextShiftArrow: (itemId: Id, direction: MoveDirection) => void = () => {}
  export let listTemplates: ListTemplate[] = []
  export let metrics: Metric[] = []
  export let notes: Note[] = []
  export let onOpenLink: (link: ItemLink) => void = () => {}
  export let templateQuestions: TemplateQuestion[] = []
  export let setQuestion: (itemId: Id, question: string | null) => void = () => {}
  export let templateItemConditions: TemplateItemCondition[] = []
  export let setNoActiveProject: (itemId: Id, enabled: boolean) => void = () => {}

  export let listExpansions: TemplateListExpansion[] = []
  export let setListExpansion: (optionId: Id, listTemplateId: Id, enabled: boolean) => void = () => {}

  let questionInput: HTMLInputElement | null = null
  $: question = templateQuestions.find(({ id }) => id === item.id)?.question
  $: noActiveProject = Boolean(templateItemConditions.find(({ id }) => id === item.id)?.noActiveProject)

  async function addQuestion() {
    setQuestion(item.id, '')
    await tick()
    questionInput?.focus()
  }

  // Rows are keyed by item, so the ID never changes.
  const selected = selectedItemIds.row(item.id)

  $: probabilityTotal = item.options.reduce((sum, option) => sum + (Number(option.probability) || 0), 0)
  // A lone option is allowed to sit below 100%: the missing share is an implicit
  // "skip" (the item just doesn't appear that often), so it isn't a bad total.
  $: badProbabilityTotal = item.options.length > 1 && probabilityTotal !== 100
  $: timeWarning = timeWarnings.get(item.id)

  function addTime() {
    patchItem(
      templateId,
      item.id,
      { ...defaultTemplateItemTimeRange(allItems, item.id), timeHidden: null },
    )
  }

  function patchTimeRange(startMinutes: number, endMinutes: number) {
    patchItem(
      templateId,
      item.id,
      { startMinutes, endMinutes },
      { mergeKey: `template-item-time:${templateId}:${item.id}`, mergeWindowMs: TIME_DRAG_MERGE_WINDOW_MS },
    )
  }

  function selectedTimeShiftTargets(): TimeShiftTarget[] | null {
    if (!$selected || selectedItemIds.size < 2) return null

    const targets = collectSelectedTimedItems(allItems, selectedItemIds.ids)
    return targets.some((target) => target.itemId === item.id) ? targets : null
  }

  function collectSelectedTimedItems(items: TemplateItem[], selectedIds: ReadonlySet<Id>): TimeShiftTarget[] {
    const targets: TimeShiftTarget[] = []

    for (const templateItem of items) {
      if (selectedIds.has(templateItem.id) && hasActiveTimeRange(templateItem)) {
        targets.push({
          itemId: templateItem.id,
          startMinutes: templateItem.startMinutes,
          endMinutes: templateItem.endMinutes,
        })
      }

      targets.push(...collectSelectedTimedItems(templateItem.children, selectedIds))
    }

    return targets
  }

  function shiftSelectedTimeRanges(targets: TimeShiftTarget[], delta: number) {
    const earliestStart = Math.min(...targets.map((target) => target.startMinutes))
    const latestEnd = Math.max(...targets.map((target) => target.endMinutes))
    const clampedDelta = Math.max(-earliestStart, Math.min(delta, MAX_TIMELINE_MINUTES - latestEnd))

    patchItems(templateId, targets.map((target) => ({
      itemId: target.itemId,
      patch: {
        startMinutes: target.startMinutes + clampedDelta,
        endMinutes: target.endMinutes + clampedDelta,
      },
    })), { mergeKey: `template-item-times:${templateId}`, mergeWindowMs: TIME_DRAG_MERGE_WINDOW_MS })
  }

  function handleProbabilityChange(optionIndex: number, probability: number) {
    const targetIds = $selected ? [...selectedItemIds.ids] : [item.id]
    const changes = targetIds.flatMap((itemId) => {
      const option = findTemplateItem(allItems, itemId)?.options[optionIndex]
      return option ? [{ itemId, optionId: option.id, probability }] : []
    })
    patchOptionProbabilities(templateId, changes, {
      mergeKey: `template-option-probability:${templateId}`,
      mergeWindowMs: PROBABILITY_DRAG_MERGE_WINDOW_MS,
    })
  }

  function findTemplateItem(items: TemplateItem[], itemId: Id): TemplateItem | null {
    for (const candidate of items) {
      if (candidate.id === itemId) return candidate
      const descendant = findTemplateItem(candidate.children, itemId)
      if (descendant) return descendant
    }
    return null
  }

  async function handleTextSplit(
    optionId: Id,
    index: number,
    before: { html: string; text: string },
    after: { html: string; text: string },
  ) {
    // Enter in the first option starts a new item; in an alternative, another alternative.
    const newOptionId = (index === 0 ? splitItem : splitOption)(templateId, item.id, optionId, before, after)
    await tick()
    focusTemplateOptionTextInput(newOptionId ?? undefined, 'start')
  }

  async function handleTextArrowKey(optionId: Id, direction: MoveDirection, current: HTMLDivElement, event: KeyboardEvent) {
    if (event.altKey) {
      moveItemWithinLevel(templateId, item.id, direction)
      await tick()
      focusTemplateOptionTextInput(optionId)
      scrollMovedItemsIntoView('day-template', [item.id], direction)
      return
    }

    if (event.shiftKey) {
      onTextShiftArrow(item.id, direction)
      return
    }

    focusAdjacentTemplateOptionTextInput(current, direction)
  }

  async function handleTextTab(direction: 'in' | 'out', current: HTMLDivElement) {
    const optionId = current.dataset.templateOptionTextInputId
    const caretOffset = textOffsetForCaret(current)

    if (direction === 'in') {
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-template-item-id]'))
      const currentRow = current.closest<HTMLElement>('[data-template-item-id]')
      const index = currentRow ? rows.indexOf(currentRow) : -1
      const targetId = findPreviousSameDepthTemplateItemId(rows, index)

      if (targetId) {
        moveItem(templateId, item.id, targetId, 'inside')
        await tick()
        if (optionId) focusTemplateOptionTextInputAtOffset(optionId, caretOffset)
      }
      return
    }

    if (parentId) {
      outdentItem(templateId, item.id)
      await tick()
      if (optionId) focusTemplateOptionTextInputAtOffset(optionId, caretOffset)
    }
  }

  function textOffsetForCaret(input: HTMLDivElement) {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return input.textContent?.length ?? 0

    const range = selection.getRangeAt(0)
    if (!input.contains(range.startContainer)) return input.textContent?.length ?? 0

    const beforeCaret = document.createRange()
    beforeCaret.selectNodeContents(input)
    beforeCaret.setEnd(range.startContainer, range.startOffset)
    return beforeCaret.toString().length
  }

  function findPreviousSameDepthTemplateItemId(rows: HTMLElement[], currentIndex: number): Id | null {
    for (let index = currentIndex - 1; index >= 0; index -= 1) {
      const rowDepth = Number(rows[index].dataset.templateItemDepth ?? 0)

      if (rowDepth === depth) return rows[index].dataset.templateItemId ?? null
      if (rowDepth < depth) return null
    }

    return null
  }

  async function handleBackspaceEmpty(option: TemplateOption, index: number, current: HTMLDivElement) {
    const inputs = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]'))
    const inputIndex = inputs.indexOf(current)

    if (item.options.length > 1) {
      deleteOption(templateId, item.id, option.id)
    } else if (item.children.length > 0) {
      deleteItemPreservingChildren(templateId, item.id)
    } else {
      deleteItem(templateId, item.id)
    }

    await tick()

    const nextInputs = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]'))
    const target = nextInputs[Math.max(0, inputIndex - 1)] ?? nextInputs[0]
    if (target) focusTextInput(target)
  }

  async function handleMetaBackspaceEnd(option: TemplateOption, index: number, current: HTMLDivElement) {
    const inputs = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]'))
    const inputIndex = inputs.indexOf(current)

    if (index === 0) {
      deleteItemPreservingChildren(templateId, item.id)
    } else {
      deleteOption(templateId, item.id, option.id)
    }

    await tick()

    const nextInputs = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]'))
    const target = nextInputs[Math.max(0, inputIndex - 1)] ?? nextInputs[0]
    if (target) focusTextInput(target)
  }

  async function handleBackspaceStart(option: TemplateOption, index: number, current: HTMLDivElement) {
    const result = backspaceOptionAtStart(templateId, item.id, option.id)

    if (!result) {
      if (option.text.trim() === '' && !option.html.includes('data-balance-image=')) await handleBackspaceEmpty(option, index, current)
      return
    }

    await tick()
    focusTemplateOptionTextInputAtOffset(result.focusOptionId, result.focusOffset)
  }

  function handleHorizontalBoundaryKey(direction: 'left' | 'right', current: HTMLDivElement) {
    focusAdjacentTemplateOptionTextInput(
      current,
      direction === 'left' ? 'up' : 'down',
      direction === 'left' ? 'end' : 'start',
    )
  }

  function focusTemplateOptionTextInput(optionId: Id | undefined, position: 'start' | 'end' = 'end') {
    if (!optionId) return

    const input = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]')).find(
      (candidate) => candidate.dataset.templateOptionTextInputId === optionId,
    )

    if (input) focusTextInput(input, position)
  }

  function focusAdjacentTemplateOptionTextInput(
    current: HTMLDivElement,
    direction: MoveDirection,
    position: 'start' | 'end' = 'end',
  ) {
    const inputs = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]'))
    const index = inputs.indexOf(current)
    const target = inputs[direction === 'up' ? index - 1 : index + 1]

    if (target) focusTextInput(target, position)
  }

  function focusTemplateOptionTextInputAtOffset(optionId: Id, offset: number) {
    const input = Array.from(document.querySelectorAll<HTMLDivElement>('[data-template-option-text-input]')).find(
      (candidate) => candidate.dataset.templateOptionTextInputId === optionId,
    )

    if (input) focusTextInputAtOffset(input, offset)
  }

  // Focus without the browser's edge-hugging scroll, then reveal the caret
  // clear of the sticky rail and pinned parents.
  function focusTextInput(input: HTMLDivElement, position: 'start' | 'end' = 'end') {
    input.focus({ preventScroll: true })
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(position === 'start')

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    revealCaret(input)
  }

  function focusTextInputAtOffset(input: HTMLDivElement, offset: number) {
    input.focus({ preventScroll: true })
    const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT)
    let remaining = offset
    let targetNode: Node = input
    let nodeOffset = 0
    let node = walker.nextNode()

    while (node) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) {
        targetNode = node
        nodeOffset = remaining
        break
      }
      remaining -= length
      node = walker.nextNode()
    }

    if (!node) {
      targetNode = input
      nodeOffset = input.childNodes.length
    }

    const range = document.createRange()
    range.setStart(targetNode, nodeOffset)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    revealCaret(input)
  }
</script>

<TreeItemRow
  kind="day-template"
  itemId={item.id}
  containerId={templateId}
  {depth}
  stickyParent={item.children.length > 0}
  ariaLabel={`Template item: ${item.options[0]?.text || 'Untitled'}`}
  dragLabel="Drag to move template item"
  selected={$selected}
  {selectionDragging}
  {moveItem}
  {onSelectionPointerDown}
  {onSelectionPointerMove}
  {onSelectionPointerEnter}
>
  {#if hasActiveTimeRange(item)}
      <TimeRange
        startMinutes={item.startMinutes}
        endMinutes={item.endMinutes}
        overlapsPrevious={timeWarning?.overlapsPrevious}
        overlapsNext={timeWarning?.overlapsNext}
        precedesAncestor={timeWarning?.precedesAncestor}
        exceedsAncestor={timeWarning?.exceedsAncestor}
        onChange={patchTimeRange}
        getShiftTargets={selectedTimeShiftTargets}
        onShift={shiftSelectedTimeRanges}
        onRemove={() => patchItem(templateId, item.id, { startMinutes: null, endMinutes: null, timeHidden: null })}
      />
    {:else}
      <button
        class="icon-button quiet add-time"
        type="button"
        title="Add time range"
        aria-label="Add time range"
        on:click={addTime}
      >
        <ClockIcon />
      </button>
  {/if}

  <div class="option-stack">
      {#if question !== undefined}
        <div class="question-row">
          <span class="question-mark" aria-hidden="true">?</span>
          <input
            bind:this={questionInput}
            class="question-input"
            type="text"
            value={question}
            placeholder="Question asked when generating the day"
            aria-label="Question asked when generating the day"
            on:input={(event) => setQuestion(item.id, event.currentTarget.value)}
          />
          <button
            class="icon-button danger"
            type="button"
            title="Remove question"
            aria-label="Remove question"
            on:click={() => setQuestion(item.id, null)}
          >
            ×
          </button>
        </div>
      {/if}
      {#each item.options as option, index (option.id)}
        {@const segments = linkifyItemText(option.text, listTemplates, metrics, notes)}
        <div class="option-row">
          <ListExpansionField wordingId={option.id} {segments} {listTemplates} {listExpansions} {setListExpansion} generating="day">
            <RichTextEditor
              className="template-text"
              kind="template-option"
              inputId={option.id}
              html={option.html}
              text={option.text}
              placeholder={question !== undefined
                ? (item.options.length === 1 ? 'Added when you answer yes; leave blank to type the answer' : 'Answer')
                : index === 0 ? 'Template item' : '(Skip)'}
              ariaLabel={index === 0 ? 'Template item' : 'Template alternative'}
              revision={historyRevision}
              onChange={(html, text, options) => patchOption(templateId, item.id, option.id, { html, text }, options)}
              onArrowKey={(direction, editor, event) => handleTextArrowKey(option.id, direction, editor, event)}
              interceptShiftArrowAtBoundary
              onSplit={(before, after) => handleTextSplit(option.id, index, before, after)}
              onTabKey={handleTextTab}
              onBackspaceEmpty={(editor) => handleBackspaceEmpty(option, index, editor)}
              onBackspaceStart={(editor) => handleBackspaceStart(option, index, editor)}
              onMetaBackspaceEnd={(editor) => handleMetaBackspaceEnd(option, index, editor)}
              onHorizontalBoundaryKey={handleHorizontalBoundaryKey}
              internalLinkSegments={segments}
              onInternalLinkClick={(link) => onOpenLink(link)}
            />
          </ListExpansionField>
          {#if question === undefined}
            <ProbabilitySlider
              value={option.probability}
              min={0}
              step={5}
              editable
              onChange={(probability) => handleProbabilityChange(index, probability)}
            />
          {/if}
          <button
            class="icon-button danger"
            type="button"
            title="Delete option"
            disabled={item.options.length === 1}
            on:click={() => deleteOption(templateId, item.id, option.id)}
          >
            ×
          </button>
        </div>
      {/each}
  </div>

  <div class="template-actions">
    {#if noActiveProject}
      <button
        class="active-project-gate"
        type="button"
        title="Only when no active project (click to turn off)"
        aria-label="Only when no active project; turn off"
        on:click={() => setNoActiveProject(item.id, false)}
      >
        <svg viewBox="0 0 28 14" aria-hidden="true"><rect x="1" y="1" width="12" height="12" rx="3" /><path d="m4 7 2 2 4-4" /><circle cx="21" cy="7" r="5.5" /><path d="m17.1 3.1 7.8 7.8" /></svg>
      </button>
    {/if}
    {#if question === undefined}
      <span class:bad-total={badProbabilityTotal} class="total">{probabilityTotal}%</span>
      <button
        class="icon-button quiet"
        type="button"
        title="Ask a question when generating the day"
        aria-label="Ask a question when generating the day"
        on:click={addQuestion}
      >
        ?
      </button>
    {/if}
    <button class="icon-button" type="button" title={question === undefined ? 'Add option' : 'Add answer'} on:click={() => addOption(templateId, item.id)}>±</button>
  </div>

  <svelte:fragment slot="children">
    {#if item.children.length > 0}
      <div class="children">
        <EachItem items={item.children}>
          {#snippet row(child: TemplateItem)}
            <svelte:self
              item={child}
              {allItems}
              {timeWarnings}
              depth={depth + 1}
              {templateId}
              parentId={item.id}
              {patchItem}
              {patchItems}
              {patchOptionProbabilities}
              {splitItem}
              {backspaceOptionAtStart}
              {deleteItem}
              {deleteItemPreservingChildren}
              {moveItem}
              {moveItemWithinLevel}
              {outdentItem}
              {addOption}
              {splitOption}
              {patchOption}
              {deleteOption}
              {historyRevision}
              {selectedItemIds}
              {selectionDragging}
              {onSelectionPointerDown}
              {onSelectionPointerMove}
              {onSelectionPointerEnter}
              {onTextShiftArrow}
              {listTemplates}
              {metrics}
              {notes}
              {onOpenLink}
              {templateQuestions}
              {listExpansions}
              {setListExpansion}
              {setQuestion}
              {templateItemConditions}
              {setNoActiveProject}
            />
          {/snippet}
        </EachItem>
      </div>
    {/if}
  </svelte:fragment>
</TreeItemRow>

<style>
  .active-project-gate {
    display: inline-grid;
    flex: 0 0 auto;
    place-items: center;
    padding: 3px 5px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: transparent;
    color: var(--accent-strong);
  }
  .active-project-gate svg { width: 28px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
</style>
