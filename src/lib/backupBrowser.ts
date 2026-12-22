import { ideaGroupMeta } from './ideas'
import { htmlToClipboardText } from './planner'
import type { AppState, ListTemplateItem, PlanItem, TemplateItem } from './types'

export type DatabaseBackup = { filename: string; createdAtMs: number; bytes: number }
export type BackupContent = Pick<AppState, 'plans' | 'templates' | 'listTemplates' | 'lists' | 'notes' | 'metrics' | 'metricEntries'
  | 'projects' | 'ideaBuckets' | 'projectHistoryNotes'>
export type BackupDocument = { id: string; kind: string; title: string; text: string }

// Only code needs its markup read; converting every row of a backup is slow.
function itemText({ html, text }: { html: string; text: string }): string {
  return html?.includes('<code>') ? htmlToClipboardText(html) : text
}

function itemLines(items: (PlanItem | ListTemplateItem | TemplateItem)[], depth = 0): string[] {
  return items.flatMap(item => {
    const checkbox = 'done' in item && (!('kind' in item) || item.kind === 'checklist')
    const prefix = `${'  '.repeat(depth)}${checkbox ? (item.done ? '[x] ' : '[ ] ') : ''}`
    const lines = 'options' in item ? item.options.map(option => `${prefix}${itemText(option)}`) : [`${prefix}${itemText(item)}`]
    return [...lines, ...itemLines(item.children ?? [], depth + 1)]
  })
}

// Plain text deliberately avoids executing historical rich HTML or loading
// remote resources embedded in a backup. No content enters the live store.
export function backupDocuments(content: BackupContent): BackupDocument[] {
  const documents: BackupDocument[] = []
  const add = (kind: string, id: string, title: string, lines: string[]) => {
    documents.push({ id: `${kind}:${id}`, kind, title, text: lines.join('\n') })
  }
  for (const plan of content.plans ?? []) add('Plans', plan.id, `${plan.date} · ${plan.title}`, [plan.dailyReminder, ...itemLines(plan.items)])
  for (const note of content.notes ?? []) add('Notes', note.id, `${note.title}${note.deletedAt ? ' (deleted)' : ''}`, itemLines(note.items))
  for (const group of content.ideaBuckets ?? []) add('Ideas', group.id, ideaGroupMeta(group.kind)?.label ?? 'Ideas', itemLines(group.items ?? []))
  for (const project of content.projects ?? []) {
    const state = project.completedAt ? ' (completed)' : project.archived ? ' (archived)' : ''
    // Projects from before tasks, or edited since by an older app, keep text here.
    const description = project.description?.trim() ? [project.description] : []
    add('Projects', project.id, `${project.name}${state}`, [...itemLines(project.items ?? []), ...description])
  }
  for (const note of content.projectHistoryNotes ?? []) add('Project history', note.id, `${note.createdAt.slice(0, 10)} · Project history`, itemLines(note.items ?? []))
  for (const template of content.templates ?? []) add('Day templates', template.id, template.name, itemLines(template.items))
  for (const template of content.listTemplates ?? []) {
    add('List templates', template.id, template.name, itemLines(template.items))
    if (template.archivedItems?.length) add('Archived list items', template.id, template.name,
      template.archivedItems.flatMap(archive => [archive.archivedDate, ...itemLines([archive.item])]))
  }
  for (const list of content.lists ?? []) add('Lists', list.id,
    `${list.date} · ${content.listTemplates?.find(template => template.id === list.listTemplateId)?.name ?? 'List'}`, itemLines(list.items))
  for (const metric of content.metrics ?? []) add('Quizzes', metric.id, metric.name, metric.questions.map(question => question.prompt))
  for (const entry of content.metricEntries ?? []) {
    const metric = content.metrics?.find(metric => metric.id === entry.metricId)
    add('Quiz entries', entry.id, `${entry.date} · ${metric?.name ?? 'Quiz'}`, entry.answers.map(answer =>
      `${metric?.questions.find(question => question.id === answer.questionId)?.prompt ?? 'Answer'}: ${answer.value}`))
  }
  return documents.sort((a, b) => b.title.localeCompare(a.title))
}
