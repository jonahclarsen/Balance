import { projectTasksText } from './projectTasks'
import type { DailyTemplate, Id, Project, ProjectActivePeriod, TemplateItem, TemplateItemCondition } from './types'

// Historical notes and manually entered ranges use the original project day.
const ACTIVE_DAY_START_HOUR = 7

export function isProjectOpen(project: Project): boolean {
  return !project.archived && !project.completedAt
}

export function isProjectActive(project: Project, now = Date.now()): boolean {
  return isProjectOpen(project) && (Boolean(project.activeSelection) || Date.parse(project.activeUntil ?? '') > now)
}

// Matches a phrase in a project's name or tasks, ignoring case.
export function filterProjectsByPhrase(projects: Project[], query: string): Project[] {
  const phrase = query.trim().toLocaleLowerCase()
  if (!phrase) return projects
  return projects.filter((project) => project.name.toLocaleLowerCase().includes(phrase) || projectTasksText(project).toLocaleLowerCase().includes(phrase))
}

export function activeProjects(projects: Project[], now = Date.now()): Project[] {
  return projects.filter((project) => isProjectActive(project, now))
}

function legacyCurrentPeriod(project: Project): ProjectActivePeriod | undefined {
  return project.activeUntil ? project.activePeriods?.findLast(({ end }) => end === project.activeUntil) : undefined
}

export function projectStartedAt(project: Project): string {
  return project.activeSelection?.start ?? legacyCurrentPeriod(project)?.start ?? project.updatedAt
}

export function needsProjectSelectionMigration(project: Project): boolean {
  return Boolean(project.activeUntil || (project.activeSelection && !isProjectOpen(project)))
}

export function migrateProjectSelection(project: Project, timestamp: string): Project {
  if (!needsProjectSelectionMigration(project)) return project
  const { activeUntil, ...rest } = project
  if (!isProjectOpen(project)) {
    // An older client can close a project without knowing about its selection.
    if (!project.activeSelection) return rest
    const outcome = project.archived ? 'archived' : 'completed'
    const endedAt = (project.archived ? project.archivedAt : project.completedAt) || project.updatedAt || timestamp
    return { ...recordSelectionEnd(rest, endedAt, outcome), updatedAt: project.updatedAt }
  }
  if (project.activeSelection || !(Date.parse(activeUntil ?? '') > Date.parse(timestamp))) return rest
  const period = legacyCurrentPeriod(project)
  if (!period) return { ...rest, activeSelection: { id: `${project.id}-legacy-selection`, start: project.updatedAt || timestamp } }
  const { end: _end, ...selection } = period
  return {
    ...rest,
    activeSelection: { ...selection, start: Date.parse(selection.start) > Date.parse(timestamp) ? project.updatedAt || timestamp : selection.start },
    activePeriods: project.activePeriods!.filter(({ id }) => id !== selection.id),
  }
}

export function startProjectSelection(project: Project, timestamp: string, createId: () => Id): Project {
  if (!isProjectOpen(project) || project.activeSelection) return project
  const migrated = migrateProjectSelection(project, timestamp)
  return { ...migrated, activeSelection: migrated.activeSelection ?? { id: createId(), start: timestamp }, updatedAt: timestamp }
}

function recordSelectionEnd(project: Project, timestamp: string, outcome: NonNullable<ProjectActivePeriod['outcome']>): Project {
  const { activeSelection, ...rest } = project
  if (!activeSelection) return project
  return {
    ...rest,
    activePeriods: [...(project.activePeriods ?? []).filter(({ id }) => id !== activeSelection.id), {
      ...activeSelection,
      end: timestamp,
      outcome,
    }],
    updatedAt: timestamp,
  }
}

export function endProjectSelection(project: Project, timestamp: string, outcome: NonNullable<ProjectActivePeriod['outcome']>): Project {
  return recordSelectionEnd(migrateProjectSelection(project, timestamp), timestamp, outcome)
}

export function formatProjectTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export type ProjectHistoryEntry = { project: Project; period: Omit<ProjectActivePeriod, 'end'> & { end?: string } }

// Every recorded stretch, most recent first.
export function projectHistory(projects: Project[]): ProjectHistoryEntry[] {
  return projects
    .flatMap((project) => {
      const selection = project.activeSelection && isProjectOpen(project) ? [project.activeSelection] : []
      return [...(project.activePeriods ?? []), ...selection].map((period) => ({ project, period }))
    })
    .sort((a, b) => b.period.start.localeCompare(a.period.start))
}

function localDate(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

// Active days run from 7 a.m. A stretch starts on the day containing its
// start and ends on its last full day, so one ending at 7 a.m. Saturday or
// partway through Saturday ended Friday. A stretch shorter than a day keeps
// its first day.
export function periodDays(period: ProjectActivePeriod): { first: string; last: string } {
  const offset = ACTIVE_DAY_START_HOUR * 60 * 60 * 1000
  const first = localDate(Date.parse(period.start) - offset)
  const endDay = new Date(`${localDate(Date.parse(period.end) - offset)}T12:00:00`)
  endDay.setDate(endDay.getDate() - 1)
  const last = localDate(endDay.getTime())
  return { first, last: last < first ? first : last }
}

export type ProjectHistoryPeriod = { day: string; entries: ProjectHistoryEntry[] }

// Stretches grouped by the day they started, most recent first. Days with
// writing but no stretches left keep their place so nothing written is hidden.
export function projectHistoryPeriods(projects: Project[], notedDays: string[] = []): ProjectHistoryPeriod[] {
  const byDay = new Map<string, ProjectHistoryEntry[]>()
  for (const entry of projectHistory(projects)) {
    const first = localDate(Date.parse(entry.period.start) - ACTIVE_DAY_START_HOUR * 60 * 60 * 1000)
    byDay.set(first, [...(byDay.get(first) ?? []), entry])
  }
  for (const day of notedDays) if (!byDay.has(day)) byDay.set(day, [])
  return [...byDay].map(([day, entries]) => ({ day, entries })).sort((a, b) => b.day.localeCompare(a.day))
}

// The start day of the session that picking projects for `date` follows.
export function outgoingHistoryDay(projects: Project[], date: string): string | null {
  return projectHistoryPeriods(projects).find(({ day }) => day <= date)?.day ?? null
}

const HISTORY_NOTE_PREFIX = 'project-history-'
export const PROJECT_BACKSTORY_NOTE_ID = `${HISTORY_NOTE_PREFIX}backstory`

export function projectHistoryNoteId(day: string): Id {
  return `${HISTORY_NOTE_PREFIX}${day}`
}

export function projectHistoryNoteDay(id: Id): string | null {
  const day = id.slice(HISTORY_NOTE_PREFIX.length)
  return id.startsWith(HISTORY_NOTE_PREFIX) && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

const SHORT_WEEKDAYS = ['sun', 'mon', 'tues', 'wed', 'thurs', 'fri', 'sat']

// "tues october 28", plus the year when it isn't this year.
export function historyDayHeading(day: string, now = new Date()): string {
  const date = new Date(`${day}T12:00:00`)
  const month = date.toLocaleDateString('en-US', { month: 'long' }).toLowerCase()
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`
  return `${SHORT_WEEKDAYS[date.getDay()]} ${month} ${date.getDate()}${year}`
}

// The stretch covering whole active days from `first` through `last`.
export function periodFromDays(first: string, last: string): Pick<ProjectActivePeriod, 'start' | 'end'> {
  const start = new Date(`${first}T00:00:00`)
  start.setHours(ACTIVE_DAY_START_HOUR)
  const end = new Date(`${last}T00:00:00`)
  end.setDate(end.getDate() + 1)
  end.setHours(ACTIVE_DAY_START_HOUR)
  return { start: start.toISOString(), end: end.toISOString() }
}

function noonOn(date: string): number {
  return new Date(`${date}T12:00:00`).getTime()
}

// Current picks also apply when generating a day ahead.
export function hasActiveProjectOn(projects: Project[], date: string): boolean {
  return projects.some((project) => isProjectActive(project, noonOn(date)))
}

// Planning today or a later day with open projects but none active right now
// asks for a pick.
// Past days never ask.
export function needsProjectPick(projects: Project[], date: string, today: string, now = Date.now()): boolean {
  return date >= today && projects.some(isProjectOpen) && activeProjects(projects, now).length === 0
}

function withoutNoActiveProjectItems(items: TemplateItem[], gatedIds: Set<Id>): TemplateItem[] {
  let changed = false
  const kept = items.flatMap((item) => {
    if (gatedIds.has(item.id)) {
      changed = true
      return []
    }
    const children = withoutNoActiveProjectItems(item.children, gatedIds)
    if (children === item.children) return [item]
    changed = true
    return [{ ...item, children }]
  })
  return changed ? kept : items
}

// The day template as generating `date` should see it, for both its quiz and its items.
export function templateForGeneration(template: DailyTemplate, conditions: TemplateItemCondition[], projects: Project[], date: string): DailyTemplate {
  const gatedIds = new Set(conditions.filter(({ noActiveProject }) => noActiveProject).map(({ id }) => id))
  if (gatedIds.size === 0 || !hasActiveProjectOn(projects, date)) return template
  const items = withoutNoActiveProjectItems(template.items, gatedIds)
  return items === template.items ? template : { ...template, items }
}
