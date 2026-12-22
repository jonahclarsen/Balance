import { getProjectSortLayouts } from './legacyProjectSort'
import { IDEA_REVIEW_LABELS, ideasLinkFromURL } from './ideaLinks'
import { IDEA_GROUPS } from './ideas'
import { parseNavigationURL, type LinkableView } from './navigationLinks'
import { escapeHTML, noteIdFromURL, projectIdFromURL, templateReviewFromURL, templateReviewLabel, textWithLineBreaks } from './planner'
import type { AppState, Id } from './types'

type LinkTitleState = Pick<AppState, 'notes' | 'projects' | 'templates' | 'listTemplates' | 'lists' | 'plans' | 'metrics' | 'ideaBuckets'> & Partial<Pick<AppState, 'projectSortLayouts' | 'projectSorts'>>
type Tree = { id: Id; children: Tree[] }

const VIEW_TITLES: Record<LinkableView, string> = {
  situate: 'Situate', today: 'Today', templates: 'Days', listTemplates: 'Lists', lists: 'List History',
  notes: 'Notes', projects: 'Projects', projectSort: 'Project sort', projectHistory: 'Project History', ideas: 'Ideas', metrics: 'Quizzes', settings: 'Settings',
}

function findItem<T extends Tree>(items: T[], id: Id): T | null {
  for (const item of items) {
    if (item.id === id) return item
    const child = findItem(item.children as T[], id)
    if (child) return child
  }
  return null
}

// The first line of an item's text.
function shortenItem(item: { text: string; html?: string } | null | undefined): string {
  return shorten(item ? textWithLineBreaks(item).trim() : '')
}

function shorten(text: string | undefined): string {
  const line = (text ?? '').split('\n')[0].trim()
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line
}

// A pasted balance:// link shows as its target's name. Null when the target
// is gone, so the raw link stays visible instead of a misleading title.
export function balanceLinkTitle(value: string, state: LinkTitleState): string | null {
  const url = value.trim()
  const noteId = noteIdFromURL(url)
  if (noteId) {
    const note = state.notes.find((note) => note.id === noteId)
    return note ? shorten(note.title) || 'Untitled note' : null
  }
  const projectId = projectIdFromURL(url)
  if (projectId === '') return 'Projects'
  if (projectId !== null) return shorten(state.projects.find((project) => project.id === projectId)?.name) || null
  const ideas = ideasLinkFromURL(url)
  if (ideas) return ideas === 'page' ? 'Ideas' : IDEA_REVIEW_LABELS[ideas]
  const review = templateReviewFromURL(url)
  if (review) return templateReviewLabel(review.kind)

  const target = parseNavigationURL(url)
  if (!target) return null
  if (target.kind === 'page') return VIEW_TITLES[target.view]
  if (target.kind === 'pick-projects') return 'Pick projects'
  if (target.kind === 'day') return new Date(`${target.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  if (target.kind === 'note') return shorten(state.notes.find((note) => note.id === target.id)?.title) || null
  if (target.kind === 'project-sort') {
    const sort = getProjectSortLayouts(state).find(sort => sort.id === target.id && sort.savedAt)
    return sort ? 'Project sort · ' + new Date(sort.startedAt).toLocaleString() : null
  }
  if (target.kind === 'task') {
    for (const container of [...state.plans, ...state.lists, ...state.ideaBuckets]) {
      const item = findItem(container.items, target.id)
      if (item) return shortenItem(item) || null
    }
    return null
  }
  if (target.kind === 'day-template') {
    const template = state.templates.find((template) => template.id === target.id)
    if (!template) return null
    return target.itemId ? shortenItem(findItem(template.items, target.itemId)?.options[0]) || null : shorten(template.name) || null
  }
  if (target.kind === 'list-template') {
    const template = state.listTemplates.find((template) => template.id === target.id)
    if (!template) return null
    return target.itemId ? shortenItem(findItem(template.items, target.itemId)) || null : shorten(template.name) || null
  }
  if (target.kind === 'list') {
    const list = state.lists.find((list) => list.id === target.id)
    if (!list) return null
    if (target.itemId) return shortenItem(findItem(list.items, target.itemId)) || null
    return shorten(state.listTemplates.find((template) => template.id === list.listTemplateId)?.name) || null
  }
  if (target.kind === 'quiz') {
    const metric = state.metrics.find((metric) => metric.id === target.id)
    if (!metric) return null
    return target.itemId ? shorten(metric.questions.find((question) => question.id === target.itemId)?.prompt) || null : shorten(metric.name) || null
  }
  return IDEA_GROUPS.find((group) => group.kind === target.id)?.label ?? null
}

// Pasting a lone balance:// link inserts it titled, as if the title had been
// selected and linked by hand.
export function pastedBalanceLinkHTML(clipboardText: string, state: LinkTitleState): string | null {
  const url = clipboardText.trim()
  if (!url.startsWith('balance://') || /\s/.test(url)) return null
  const title = balanceLinkTitle(url, state)
  return title ? `<a href="${escapeHTML(url)}">${escapeHTML(title)}</a>` : null
}
