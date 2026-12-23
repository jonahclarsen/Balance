import type { AppState, Id, ListTemplateItem, Note, PlanItem, TemplateItem } from './types'
import { isNoteTrashed } from './noteTrash'
import { noteVersionGroupId, noteVersionLabel, noteVersionsOf } from './noteVersions'
import { IDEA_GROUPS } from './ideas'
import { navigationURL } from './navigationLinks'
import { textWithLineBreaks } from './planner'
import { findSnippet } from './documentFind'
import { foldSearchText } from './searchText'
import { projectTasksText } from './projectTasks'
import { historyDayHeading, PROJECT_BACKSTORY_NOTE_ID, projectHistoryNoteDay } from './projects'
import type { RecoverySearchMatch } from './store'

// Where a result opens. Most places have a balance:// link; the rest are
// spots links can't address.
export type SearchTarget =
  | { kind: 'link'; url: string }
  | { kind: 'project'; projectId: Id }
  | { kind: 'project-history'; itemId: Id | null }
  // An archived list shows only in List History.
  | { kind: 'list-history'; listTemplateId: Id }
  | { kind: 'deleted-list-items'; listTemplateId: Id }
  | { kind: 'history'; historyId: string }

export type SearchGroupKind =
  | 'note' | 'idea' | 'project' | 'quiz' | 'list-template' | 'day-template' | 'day' | 'list' | 'history'

export type SearchResult = {
  kind: SearchGroupKind
  id: string
  title: string
  meta: string
  preview: string
  target: SearchTarget
}

// Roughly what fits before a preview is cut off on a phone.
const PREVIEW_VISIBLE = 40

type SearchLine = { itemId: Id; text: string }

function link(kind: Parameters<typeof navigationURL>[0], id: string, itemId?: Id | null, date?: string): SearchTarget {
  return { kind: 'link', url: navigationURL(kind, id, itemId ?? undefined, date) }
}

export function searchBalanceState(state: AppState, query: string): SearchResult[] {
  const terms = normalizedTerms(query)
  if (terms.length === 0) return []

  // Generated days and list runs often repeat the same task text. Score each
  // distinct line once for this query, keeping the item ID from this result.
  const termCounts = new Map<string, number>()
  function bestLine(lines: SearchLine[]): SearchLine | null {
    let partial: SearchLine | null = null
    for (const line of lines) {
      let count = termCounts.get(line.text)
      if (count === undefined) {
        const text = foldSearchText(line.text)
        count = 0
        for (const term of terms) if (text.includes(term)) count += 1
        termCounts.set(line.text, count)
      }
      if (count === terms.length) return line
      if (count > 0 && !partial) partial = line
    }
    return partial
  }

  // Keep this cache within one search so locale and timezone changes take
  // effect on the next search, without constructing a formatter for every day.
  let dateFormatter: Intl.DateTimeFormat | undefined
  const formattedDates = new Map<string, string>()
  function formatDate(date: string): string {
    let formatted = formattedDates.get(date)
    if (formatted === undefined) formattedDates.set(date, formatted = newlyFormattedDate(date))
    return formatted
  }
  function newlyFormattedDate(date: string): string {
    const parsed = new Date(`${date}T12:00:00`)
    if (Number.isNaN(parsed.getTime())) return date
    dateFormatter ??= new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
    return dateFormatter.format(parsed)
  }

  const questions = new Map(state.templateQuestions.map((record) => [record.id, record.question]))

  const dayResults: SearchResult[] = [...state.plans]
    .sort((a, b) => b.date.localeCompare(a.date))
    .flatMap((plan) => {
      const lines = flattenPlanItems(plan.items)
      const formattedDate = formatDate(plan.date)
      const fields = [plan.date, formattedDate, plan.title, plan.dailyReminder, ...lines.map((line) => line.text)]
      if (!matchesTerms(fields.join(' '), terms)) return []

      const match = bestLine(lines)
      return [{
        kind: 'day' as const,
        id: plan.id,
        title: plan.title || formattedDate,
        meta: `Saved day · ${formattedDate}`,
        preview: previewText(match?.text || plan.dailyReminder || lines[0]?.text || 'No item text', terms),
        target: match ? link('task', match.itemId) : link('day', plan.date),
      }]
    })

  const listTemplateNames = new Map(state.listTemplates.map((template) => [template.id, template.name]))
  const listResults: SearchResult[] = [...state.lists]
    .sort((a, b) => b.date.localeCompare(a.date))
    .flatMap((list) => {
      const lines = flattenPlanItems(list.items)
      const formattedDate = formatDate(list.date)
      const title = listTemplateNames.get(list.listTemplateId) || 'Untitled list'
      const fields = [list.date, formattedDate, title, ...lines.map((line) => line.text)]
      if (!matchesTerms(fields.join(' '), terms)) return []

      const match = bestLine(lines)
      return [{
        kind: 'list' as const,
        id: list.id,
        title,
        meta: `List History · ${formattedDate}`,
        preview: previewText(match?.text || lines[0]?.text || 'No item text', terms),
        target: link('list', list.id, match?.itemId),
      }]
    })

  const archivedDayTemplateIds = new Set(state.dayTemplateArchives.map(({ id }) => id))
  const dayTemplateResults: SearchResult[] = state.templates.flatMap((template) => {
    const lines = flattenDayTemplateItems(template.items, questions)
    if (!matchesTerms([template.name, ...lines.map((line) => line.text)].join(' '), terms)) return []

    const match = bestLine(lines)
    return [{
      kind: 'day-template' as const,
      id: template.id,
      title: template.name || 'Untitled day template',
      meta: archivedDayTemplateIds.has(template.id) ? 'Day template · Archived' : 'Day template',
      preview: previewText(match?.text || lines[0]?.text || 'No item text', terms),
      target: link('day-template', template.id, match?.itemId),
    }]
  })

  const listTemplateResults: SearchResult[] = state.listTemplates.flatMap((template) => {
    const title = template.name || 'Untitled list'
    const results: SearchResult[] = []
    const lines = flattenListTemplateItems(template.items, questions)
    if (matchesTerms([template.name, ...lines.map((line) => line.text)].join(' '), terms)) {
      const match = bestLine(lines)
      results.push({
        kind: 'list-template',
        id: template.id,
        title,
        meta: template.archivedAt ? 'List · Archived' : 'List',
        preview: previewText(match?.text || lines[0]?.text || 'No item text', terms),
        target: template.archivedAt
          ? { kind: 'list-history', listTemplateId: template.id }
          : link('list-template', template.id, match?.itemId),
      })
    }
    const deletedLines = flattenListTemplateItems(template.archivedItems.map((archived) => archived.item), questions)
    const deletedMatch = deletedLines.find((line) => matchesTerms(`${template.name} ${line.text}`, terms))
    if (deletedMatch) {
      results.push({
        kind: 'list-template',
        id: `${template.id}:deleted`,
        title,
        meta: 'List · Deleted items',
        preview: previewText(deletedMatch.text, terms),
        target: template.archivedAt
          ? { kind: 'list-history', listTemplateId: template.id }
          : { kind: 'deleted-list-items', listTemplateId: template.id },
      })
    }
    return results
  })

  const activeNotes = state.notes.filter((note) => !isNoteTrashed(note))
  const trashedNotes = state.notes.filter(isNoteTrashed)
  const versionedGroups = new Set(activeNotes.filter((note) => note.versionOf).map((note) => note.versionOf))
  const versionsByGroup = new Map<Id, Note[]>()
  function versionLabel(note: Note): string {
    const groupId = noteVersionGroupId(note)
    let versions = versionsByGroup.get(groupId)
    if (!versions) {
      versions = noteVersionsOf(activeNotes, groupId)
      versionsByGroup.set(groupId, versions)
    }
    return noteVersionLabel(note, versions)
  }
  function noteMeta(note: Note): string {
    if (isNoteTrashed(note)) return 'Note · Trash'
    return versionedGroups.has(noteVersionGroupId(note)) ? `Note · ${versionLabel(note)}` : 'Note'
  }
  const byRecentUpdate = (a: Note, b: Note) => b.updatedAt.localeCompare(a.updatedAt)
  const noteResults: SearchResult[] = [...activeNotes.sort(byRecentUpdate), ...trashedNotes.sort(byRecentUpdate)]
    .flatMap((note) => {
      const lines = flattenPlanItems(note.items)
      if (!matchesTerms([note.title, ...lines.map((line) => line.text)].join(' '), terms)) return []
      const match = bestLine(lines)
      return [{
        kind: 'note' as const,
        id: note.id,
        title: note.title || 'Untitled note',
        meta: noteMeta(note),
        preview: previewText(match?.text || lines[0]?.text || 'Empty note', terms),
        target: link('note', note.id, match?.itemId),
      }]
    })

  const transcripts = new Map(state.voiceClips.flatMap((clip) => clip.transcript?.text ? [[clip.ideaId, clip.transcript.text]] : []))
  const ideaResults: SearchResult[] = IDEA_GROUPS.flatMap((group) => {
    const items = state.ideaBuckets.find((bucket) => bucket.kind === group.kind)?.items ?? []
    return items.flatMap((idea) => {
      const lines = flattenPlanItems([idea])
      const transcript = transcripts.get(idea.id) ?? ''
      if (!matchesTerms([...lines.map((line) => line.text), transcript].join(' '), terms)) return []
      const match = bestLine(lines)
      const own = previewText(match?.text ?? transcript, terms)
      return [{
        kind: 'idea' as const,
        id: idea.id,
        title: previewText(textWithLineBreaks(idea)) || 'Untitled idea',
        meta: `Idea · ${group.label}`,
        // The title already shows the idea's opening.
        preview: match?.itemId === idea.id && !own.startsWith('…') ? '' : own,
        target: link('task', match?.itemId ?? idea.id),
      }]
    })
  })

  const projectResults: SearchResult[] = state.projects.flatMap((project) => {
    if (!matchesTerms(`${project.name} ${projectTasksText(project)}`, terms)) return []
    const status = project.archived ? ' · Archived' : project.completedAt ? ' · Completed' : ''
    return [{
      kind: 'project' as const,
      id: project.id,
      title: project.name || 'Untitled project',
      meta: `Project${status}`,
      preview: previewText(projectTasksText(project), terms),
      target: { kind: 'project' as const, projectId: project.id },
    }]
  })
  const projectHistoryResults: SearchResult[] = [...state.projectHistoryNotes]
    .sort((a, b) => b.id.localeCompare(a.id))
    .flatMap((note) => {
      const day = projectHistoryNoteDay(note.id)
      if (!day && note.id !== PROJECT_BACKSTORY_NOTE_ID) return []
      const heading = day ? historyDayHeading(day) : 'backstory'
      const lines = flattenPlanItems(note.items)
      if (!matchesTerms([heading, ...lines.map((line) => line.text)].join(' '), terms)) return []
      const match = bestLine(lines)
      return [{
        kind: 'project' as const,
        id: note.id,
        title: heading,
        meta: 'Project History',
        preview: previewText(match?.text || lines[0]?.text || '', terms),
        target: { kind: 'project-history' as const, itemId: match?.itemId ?? null },
      }]
    })

  const metricsById = new Map(state.metrics.map((metric) => [metric.id, metric]))
  const quizResults: SearchResult[] = state.metrics.flatMap((metric) => {
    const lines = metric.questions.map((question) => ({ itemId: question.id, text: question.prompt }))
    if (!matchesTerms([metric.name, ...lines.map((line) => line.text)].join(' '), terms)) return []
    const match = bestLine(lines)
    return [{
      kind: 'quiz' as const,
      id: metric.id,
      title: metric.name || 'Untitled quiz',
      meta: metric.archivedAt ? 'Quiz · Archived' : 'Quiz',
      preview: previewText(match?.text || lines[0]?.text || 'No questions', terms),
      target: link('quiz', metric.id, match?.itemId),
    }]
  })
  // Only typed answers; y/n and numbers would match almost any short query.
  const quizAnswerResults: SearchResult[] = [...state.metricEntries]
    .sort((a, b) => b.date.localeCompare(a.date))
    .flatMap((entry) => {
      const metric = metricsById.get(entry.metricId)
      if (!metric) return []
      const answers = entry.answers.flatMap((answer) => {
        const question = metric.questions.find((candidate) => candidate.id === answer.questionId)
        return question?.type === 'text' && answer.value.trim()
          ? [{ itemId: question.id, text: `${question.prompt}: ${answer.value}` }]
          : []
      })
      if (answers.length === 0) return []
      const formattedDate = formatDate(entry.date)
      if (!matchesTerms([metric.name, entry.date, formattedDate, ...answers.map((line) => line.text)].join(' '), terms)) return []
      const match = bestLine(answers) ?? answers[0]
      return [{
        kind: 'quiz' as const,
        id: entry.id,
        title: metric.name || 'Untitled quiz',
        meta: `Answers · ${formattedDate}`,
        preview: previewText(match.text, terms),
        target: link('quiz', metric.id, match.itemId, entry.date),
      }]
    })

  return [
    ...noteResults,
    ...ideaResults,
    ...projectResults,
    ...projectHistoryResults,
    ...quizResults,
    ...quizAnswerResults,
    ...dayResults,
    ...listResults,
    ...dayTemplateResults,
    ...listTemplateResults,
  ]
}

export function recoveryMatchesToSearchResults(entries: RecoverySearchMatch[]): SearchResult[] {
  let dateFormatter: Intl.DateTimeFormat | undefined
  function formatHistoryDate(entry: RecoverySearchMatch): string {
    const timestamp = entry.timestamp ? Date.parse(entry.timestamp) : entry.createdAtMs
    if (!Number.isFinite(timestamp)) return 'unknown time'
    dateFormatter ??= new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    return dateFormatter.format(new Date(timestamp))
  }

  return entries.map((entry) => ({
    kind: 'history' as const,
    id: entry.historyId,
    title: historyTitle(entry.operationType),
    meta: `Previous state · ${formatHistoryDate(entry)}`,
    preview: previewText(entry.preview || 'Saved change'),
    target: { kind: 'history' as const, historyId: entry.historyId },
  }))
}

function historyTitle(operationType: string | null): string {
  if (!operationType) return 'Earlier saved state'
  if (operationType.includes('delete') || operationType.includes('backspace')) return 'Removed content'
  if (operationType.includes('patch') || operationType.includes('rename')) return 'Earlier text'
  if (operationType.includes('generate')) return 'Replaced content'
  return 'Earlier saved state'
}

function normalizedTerms(query: string): string[] {
  return foldSearchText(query).split(/\s+/).filter(Boolean)
}


function matchesTerms(value: string, terms: string[]): boolean {
  const haystack = foldSearchText(value)
  return terms.every((term) => haystack.includes(term))
}

function flattenPlanItems(items: PlanItem[], lines: SearchLine[] = []): SearchLine[] {
  for (const item of items) {
    lines.push({ itemId: item.id, text: textWithLineBreaks(item) })
    flattenPlanItems(item.children, lines)
  }
  return lines
}

function questionLine(itemId: Id, questions: Map<Id, string>): SearchLine[] {
  const question = questions.get(itemId)
  return question ? [{ itemId, text: question }] : []
}

function flattenDayTemplateItems(items: TemplateItem[], questions: Map<Id, string>): SearchLine[] {
  return items.flatMap((item) => [
    ...questionLine(item.id, questions),
    ...item.options.map((option) => ({ itemId: item.id, text: textWithLineBreaks(option) })),
    ...flattenDayTemplateItems(item.children, questions),
  ])
}

function flattenListTemplateItems(items: ListTemplateItem[], questions: Map<Id, string>): SearchLine[] {
  return items.flatMap((item) => [
    ...questionLine(item.id, questions),
    { itemId: item.id, text: textWithLineBreaks(item) },
    ...(item.alternatives ?? []).map((alternative) => ({ itemId: item.id, text: textWithLineBreaks(alternative) })),
    ...flattenListTemplateItems(item.children, questions),
  ])
}

// Results show one line, so a match past its start begins the preview.
function previewText(value: string, terms: string[] = []): string {
  let compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length > PREVIEW_VISIBLE) {
    const phrase = [terms.join(' '), ...terms].find((term) => foldSearchText(compact).includes(term))
    if (phrase && foldSearchText(compact).indexOf(phrase) > PREVIEW_VISIBLE - phrase.length) {
      compact = findSnippet(compact, phrase, { before: 24, length: 180 }) ?? compact
    }
  }
  return compact.length > 180 ? `${compact.slice(0, 177)}…` : compact
}
