<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { randomIridescentSelectionAnimationDelay, restartElementAnimations } from './iridescentSelectionAnimation'
  import type { TemplateCard } from './templateCards'
  import type { Id } from './types'

  export let label: string
  export let templates: TemplateCard[]
  export let archived: TemplateCard[] = []
  export let archivedOpen = false
  export let selectedId: Id
  export let kind: 'day' | 'list'
  export let untitledLabel: string
  export let newLabel: string
  export let onSelect: (templateId: Id) => void
  export let onCreate: () => void
  export let onMove: (sourceId: Id, targetId: Id, placement: 'before' | 'after') => void

  let cards: HTMLElement
  let drag: {
    templateId: Id
    pointerId: number
    startX: number
    startY: number
    dragging: boolean
  } | null = null
  let dropTargetId = ''
  let dropPlacement: 'before' | 'after' = 'before'
  let suppressClickId = ''
  let animatedSelectedId = selectedId
  let selectionAnimationDelay = randomIridescentSelectionAnimationDelay()
  let selectionAnimationRevision = 0

  function updateSelectionAnimation(templateId: Id) {
    if (templateId === animatedSelectedId) return
    animatedSelectedId = templateId
    selectionAnimationDelay = randomIridescentSelectionAnimationDelay()
    const revision = ++selectionAnimationRevision
    void tick().then(() => {
      if (revision !== selectionAnimationRevision) return
      restartElementAnimations(cards?.querySelector('.template-card.active'))
      revealSelected()
    })
  }

  // Scrolls only the cards, never the page.
  function revealSelected() {
    const card = cards?.querySelector('.template-card.active')?.getBoundingClientRect()
    if (!card) return
    const bounds = cards.getBoundingClientRect()
    const overflow = (start: number, end: number, from: number, to: number) =>
      start < from ? start - from : end > to ? end - to : 0
    cards.scrollBy({
      left: overflow(card.left, card.right, bounds.left, bounds.right),
      top: overflow(card.top, card.bottom, bounds.top, bounds.bottom),
    })
  }

  onMount(revealSelected)

  $: updateSelectionAnimation(selectedId)

  function startDrag(templateId: Id, event: PointerEvent) {
    if (event.button !== 0) return
    drag = {
      templateId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  function continueDrag(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return

    if (!drag.dragging) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY)
      if (distance < 5) return
      drag = { ...drag, dragging: true }
      suppressClickId = drag.templateId
    }

    event.preventDefault()
    // Narrow windows lay the cards out as a sideways strip.
    const sideways = getComputedStyle(cards).display === 'flex'
    const bounds = cards.getBoundingClientRect()
    const [pointer, start, end] = sideways
      ? [event.clientX, bounds.left, bounds.right]
      : [event.clientY, bounds.top, bounds.bottom]
    const edgeSize = Math.min(40, (end - start) / 4)
    const step = pointer < start + edgeSize ? -12 : pointer > end - edgeSize ? 12 : 0
    if (step) cards.scrollBy(sideways ? { left: step } : { top: step })

    const hovered = document.elementFromPoint(event.clientX, event.clientY)
    const target = hovered instanceof Element
      ? hovered.closest<HTMLElement>('[data-template-tab-id]')
      : null
    const targetId = target?.dataset.templateTabId ?? ''
    if (!target || !cards.contains(target) || !targetId || targetId === drag.templateId) {
      dropTargetId = ''
      return
    }

    const targetRect = target.getBoundingClientRect()
    dropTargetId = targetId
    const targetMiddle = sideways ? targetRect.left + targetRect.width / 2 : targetRect.top + targetRect.height / 2
    dropPlacement = pointer < targetMiddle ? 'before' : 'after'
  }

  function finishDrag(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return

    const sourceId = drag.templateId
    const wasDragging = drag.dragging
    const targetId = dropTargetId
    const placement = dropPlacement
    drag = null
    dropTargetId = ''

    if (!wasDragging) return
    event.preventDefault()
    event.stopPropagation()
    if (targetId) onMove(sourceId, targetId, placement)

    window.setTimeout(() => {
      if (suppressClickId === sourceId) suppressClickId = ''
    }, 0)
  }

  function cancelDrag() {
    drag = null
    dropTargetId = ''
    suppressClickId = ''
  }

  function select(templateId: Id) {
    if (suppressClickId === templateId) {
      suppressClickId = ''
      return
    }
    onSelect(templateId)
  }
</script>

<nav
  class="template-cards"
  aria-label={label}
  data-find-skip
  style:--active-nav-animation-delay={selectionAnimationDelay}
  bind:this={cards}
>
  {#each templates as template (template.id)}
    <button
      type="button"
      class="template-card"
      class:active={selectedId === template.id}
      class:dragging={drag?.dragging && drag.templateId === template.id}
      class:drop-before={dropTargetId === template.id && dropPlacement === 'before'}
      class:drop-after={dropTargetId === template.id && dropPlacement === 'after'}
      aria-label={template.name || untitledLabel}
      aria-current={selectedId === template.id}
      data-template-tab-id={template.id}
      data-day-template-tab-id={kind === 'day' ? template.id : undefined}
      data-list-template-tab-id={kind === 'list' ? template.id : undefined}
      title="Drag to reorder"
      on:click={() => select(template.id)}
      on:pointerdown={(event) => startDrag(template.id, event)}
      on:pointermove={continueDrag}
      on:pointerup={finishDrag}
      on:pointercancel={cancelDrag}
    >
      <strong>{template.name || untitledLabel}</strong>
      <span class="template-card-size" class:over={template.over}>{template.size}</span>
      {#if template.preview}<small>{template.preview}</small>{/if}
    </button>
  {/each}
  <button type="button" class="template-card-new dashed-edge" on:click={onCreate}>{newLabel}</button>
  {#if archived.length > 0}
    <button
      type="button"
      class="template-card-archived"
      aria-expanded={archivedOpen}
      on:click={() => (archivedOpen = !archivedOpen)}
    >
      Archived ({archived.length})
    </button>
    {#if archivedOpen}
      {#each archived as template (template.id)}
        <button
          type="button"
          class="template-card"
          class:active={selectedId === template.id}
          aria-label={template.name || untitledLabel}
          aria-current={selectedId === template.id}
          data-archived-day-template-tab-id={template.id}
          on:click={() => onSelect(template.id)}
        >
          <strong>{template.name || untitledLabel}</strong>
          <span class="template-card-size">{template.size}</span>
          {#if template.preview}<small>{template.preview}</small>{/if}
        </button>
      {/each}
    {/if}
  {/if}
</nav>

<style>
  .template-cards {
    position: sticky;
    top: calc(var(--tree-sticky-base, 0px) + 12px);
    display: grid;
    align-content: start;
    gap: 6px;
    /* Leaves room for the page header, so the last card is reachable without scrolling the page. */
    max-height: calc(100vh - 128px);
    overflow-y: auto;
  }
  /* Browser-only development scales the content instead of the webview. */
  :global(:root[data-balance-css-zoom]) .template-cards {
    max-height: calc(100vh / var(--app-default-zoom) - 128px);
  }
  .template-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 8px;
    width: 100%;
    padding: 10px 11px;
    background: var(--paper);
    text-align: left;
    user-select: none;
  }
  .template-card[data-template-tab-id] { cursor: grab; }
  .template-card:hover { background: var(--paper-strong); }
  .template-card.active {
    border-color: var(--accent);
    background: var(--active-nav);
    color: var(--accent-strong);
  }
  .template-card.dragging { cursor: grabbing; opacity: 0.55; }
  .template-card.drop-before { box-shadow: inset 0 3px 0 var(--accent); }
  .template-card.drop-after { box-shadow: inset 0 -3px 0 var(--accent); }
  .template-card strong {
    overflow-wrap: anywhere;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.35;
  }
  .template-card small {
    grid-column: 1 / -1;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .template-card-size {
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    line-height: 1.55;
    white-space: nowrap;
  }
  .template-card-size.over { color: var(--danger); }
  .template-card-new,
  .template-card-archived {
    padding: 8px 11px;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    text-align: center;
  }
  .template-card-archived { border-color: transparent; }

  /* The cards pin as a sideways strip above the template, as on Ideas. */
  @media (max-width: 1200px) {
    .template-cards,
    :global(:root[data-balance-css-zoom]) .template-cards {
      top: var(--template-cards-top);
      z-index: 10;
      display: flex;
      flex-wrap: nowrap;
      height: 56px;
      max-height: none;
      margin-inline: calc(-1 * var(--template-cards-bleed));
      padding: 8px var(--template-cards-bleed);
      overflow-x: auto;
      overflow-y: hidden;
      /* Some themes use translucent paper; keep scrolled rows from showing through. */
      background: var(--paper-strong);
      scrollbar-width: none;
    }
    .template-card,
    .template-card-new,
    .template-card-archived {
      flex: 0 0 auto;
      width: auto;
      align-items: center;
      padding-block: 0;
    }
    .template-card strong { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .template-card small { display: none; }
    .template-card.drop-before { box-shadow: inset 3px 0 0 var(--accent); }
    .template-card.drop-after { box-shadow: inset -3px 0 0 var(--accent); }
  }
</style>
