<script lang="ts">
  import { linkedTemplateLists, type ItemTextSegment } from './planner'
  import type { Id, ListTemplate, TemplateListExpansion } from './types'

  // Wraps one wording's text editor with a checkbox per linked list that
  // places the list's tasks there instead of a link.
  export let wordingId: Id
  export let segments: ItemTextSegment[]
  export let listTemplates: ListTemplate[]
  export let listExpansions: TemplateListExpansion[]
  export let setListExpansion: (wordingId: Id, listTemplateId: Id, enabled: boolean) => void
  export let generating: 'day' | 'list'
  // The list being edited can't expand into itself.
  export let openListId: Id | null = null

  $: lists = linkedTemplateLists(segments, listTemplates).filter(({ id }) => id !== openListId)
  $: expandedIds = listExpansions.find(({ id }) => id === wordingId)?.listTemplateIds ?? []

  // Keep controls outside contenteditable, positioned over its final text line.
  function followTextEnd(controls: HTMLDivElement) {
    const wrapper = controls.parentElement as HTMLDivElement
    let frame = 0
    const textEditor = () => wrapper.querySelector<HTMLElement>('[data-rich-text-input]')
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const editor = textEditor()
        if (!editor) return
        const padding = `${controls.offsetWidth + 18}px`
        if (editor.style.paddingRight !== padding) editor.style.paddingRight = padding
        const range = document.createRange()
        range.selectNodeContents(editor)
        const rect = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0).at(-1)
        if (!rect) return
        const bounds = wrapper.getBoundingClientRect()
        // Client rectangles include Balance's browser zoom; CSS offsets do not.
        const scale = bounds.width / wrapper.offsetWidth
        controls.style.left = `${Math.min((rect.right - bounds.left) / scale + 6, wrapper.clientWidth - controls.offsetWidth - 2)}px`
        controls.style.top = `${(rect.top - bounds.top + rect.height / 2) / scale}px`
        controls.style.visibility = 'visible'
      })
    }
    const resize = new ResizeObserver(update)
    resize.observe(wrapper)
    const mutation = new MutationObserver(update)
    mutation.observe(wrapper, { childList: true, subtree: true, characterData: true })
    update()
    return {
      destroy() {
        cancelAnimationFrame(frame)
        resize.disconnect()
        mutation.disconnect()
        textEditor()?.style.removeProperty('padding-right')
      },
    }
  }
</script>

<div class="list-expansion-field">
  <slot />
  {#if lists.length > 0}
    <div class="expansion-controls" use:followTextEnd>
      {#each lists as list (list.id)}
        <label class="list-expansion" title={`Place ${list.name} tasks here when generating the ${generating}`}>
          <input
            type="checkbox"
            aria-label={`Expand ${list.name} into tasks`}
            checked={expandedIds.includes(list.id)}
            on:change={(event) => setListExpansion(wordingId, list.id, event.currentTarget.checked)}
          />
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h10M3 8h10M3 13h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>
        </label>
      {/each}
    </div>
  {/if}
</div>

<style>
  .list-expansion-field { position: relative; flex: 1; min-width: 0; }
  .list-expansion-field :global(.template-text) { width: 100%; }
  .expansion-controls {
    position: absolute;
    display: inline-flex;
    gap: 6px;
    align-items: center;
    transform: translateY(-50%);
    visibility: hidden;
  }
  .list-expansion { display: inline-flex; align-items: center; gap: 3px; padding: 4px; margin: -4px; color: var(--muted); cursor: pointer; }
  .list-expansion input { margin: 0; cursor: pointer; }
  .list-expansion svg { width: 12px; height: 12px; cursor: pointer; }
  @media (max-width: 760px) {
    .list-expansion-field { flex: 1 0 100%; grid-column: 1 / -1; grid-row: 1; width: 100%; }
  }
</style>
