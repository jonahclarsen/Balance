<svelte:options immutable />

<script lang="ts">
  import type { Project } from './types'
  import { projectTasksText } from './projectTasks'
  import { escapeHTML, isURL, sanitizeInlineHTML } from './planner'
  import { openExternalURL } from './externalLinks'
  import { activeFindQuery, findSnippet, textOpening } from './documentFind'
  export let project: Project
  // Right-hand note: when it stops being active, or when it was completed or archived.
  export let note = ''
  export let active = false
  export let highlighted = false
  export let onOpen: (projectId: string) => void
  // The Projects search; while it runs, the card shows the tasks around the match, or their opening when only the name matches.
  export let search = ''
  $: tasksText = projectTasksText(project)
  $: nameHtml = withTasksColon(sanitizeInlineHTML(project.nameHtml ?? escapeHTML(project.name)), Boolean(tasksText))
  $: tasksPreview = previewLine(tasksText)
  $: tasksExcerpt = findSnippet(tasksText, search) ?? findSnippet(tasksText, $activeFindQuery) ?? (search.trim() ? textOpening(tasksText) : undefined)
  // A trailing colon hints that the project has tasks; only the card shows it.
  function withTasksColon(html: string, hasTasks: boolean) {
    if (!hasTasks) return html
    let rest = html
    let closingTags = ''
    for (;;) {
      rest = rest.replace(/(?:\s|&nbsp;|&#160;)+$/, '')
      const tag = rest.match(/<\/[a-z]+>$|<br\s*\/?>$/i)
      if (!tag) break
      rest = rest.slice(0, -tag[0].length)
      if (!tag[0].startsWith('<br')) closingTags = tag[0] + closingTags
    }
    return rest.endsWith(':') ? rest + closingTags : `${rest}${closingTags}:`
  }
  // The card shows the first task; an ellipsis marks that more follows.
  function previewLine(text: string) {
    const [first = '', ...rest] = text.split(/\s*\n\s*/)
    return rest.length ? `${first}…` : first
  }
  function click(event: MouseEvent) {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!anchor) return onOpen(project.id)
    event.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    if (isURL(href)) void openExternalURL(href)
  }
</script>

<div
  data-balance-link={`balance://projects/${project.id}`}
  class="project-card"
  class:active
  class:highlighted
  id={'project-' + project.id}
  style:--project-color={project.color}
  role="button"
  tabindex="0"
  aria-haspopup="dialog"
  on:click={click}
  on:keydown={(event) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onOpen(project.id)
  }}
>
  <span class="project-dot-slot"><span class="project-dot" aria-hidden="true"></span></span>
  <span class="project-text">
    <span class="project-name">{@html nameHtml}</span>
    {#if tasksPreview}<span class="project-tasks-preview" class:found={tasksExcerpt !== undefined}>{tasksExcerpt ?? tasksPreview}</span>{/if}
  </span>
  {#if note}<span class="project-note">{note}</span>{/if}
</div>

<style>
  div.project-card { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 40px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  div.project-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  div.project-card.active { border-color: color-mix(in srgb, var(--project-color) 55%, var(--line)); background: color-mix(in srgb, var(--project-color) 12%, var(--paper)); }
  div.project-card.highlighted { animation: project-highlight 1.6s ease-out; }
  @keyframes project-highlight {
    0%, 40% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--project-color) 65%, transparent); }
    100% { box-shadow: 0 0 0 3px transparent; }
  }
  .project-dot { flex: 0 0 10px; width: 10px; height: 10px; border-radius: 50%; background: var(--project-color); }
  .project-text { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .project-name, .project-tasks-preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-name { font-size: 15px; }
  @media (max-width: 760px) {
    .project-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal; overflow-wrap: anywhere; }
  }
  .project-tasks-preview { color: var(--muted); font-size: 13px; }
  .project-tasks-preview.found { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; white-space: pre-line; overflow-wrap: anywhere; }
  /* Keep the dot where it sits beside the one-line preview, centered on two empty
     lines of the same sizes. Line heights depend on the font, so nothing here can be a number. */
  .project-dot-slot { display: contents; }
  div.project-card:has(.project-tasks-preview.found) .project-dot-slot { display: grid; flex: 0 0 10px; align-self: flex-start; align-items: center; }
  div.project-card:has(.project-tasks-preview.found) .project-dot { grid-area: 1 / 1 / 3; }
  div.project-card:has(.project-tasks-preview.found) .project-dot-slot::before { content: '\200b'; grid-area: 1 / 1; font-size: 15px; }
  div.project-card:has(.project-tasks-preview.found) .project-dot-slot::after { content: '\200b'; grid-area: 2 / 1; font-size: 13px; }
  .project-name :global(a) { color: inherit; text-decoration: underline; text-decoration-color: var(--accent-strong); }
  .project-note { flex: 0 0 auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  @media (prefers-reduced-motion: reduce) {
    div.project-card.highlighted { animation: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--project-color) 65%, transparent); }
  }
</style>
