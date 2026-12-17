import { expect, test } from '@playwright/test'
import { activeProjects, filterProjectsByPhrase, historyDayHeading, needsProjectPick, outgoingHistoryDay, projectHistory, projectHistoryNoteDay, projectHistoryNoteId, projectHistoryPeriods, templateForGeneration, endProjectSelection, migrateProjectSelection, startProjectSelection } from '../../src/lib/projects'
import type { DailyTemplate, Project, TemplateItem } from '../../src/lib/types'

const project = (patch: Partial<Project> = {}): Project => ({ id: 'project', name: 'Project', description: '', color: '#336699', archived: false, createdAt: '', updatedAt: '', ...patch })
const item = (id: string, children: TemplateItem[] = []): TemplateItem => ({ id, startMinutes: null, endMinutes: null, options: [{ id: `${id}-option`, text: id, html: id, probability: 100 }], children })

test('an upgraded live pick stays active while old expiries remain history', () => {
  const start = '2026-10-20T10:00:00.000Z'
  const now = '2026-10-20T12:00:00.000Z'
  const activeUntil = '2026-10-21T14:00:00.000Z'
  const active = project({ id: 'active', activeUntil, activePeriods: [{ id: 'original', start, end: activeUntil }] })
  const expired = project({ id: 'expired', activeUntil: start, activePeriods: [{ id: 'expired-period', start: '2026-10-19T17:00:00.000Z', end: start }] })
  const projects = [active, expired, { ...active, id: 'archived', archived: true }, { ...active, id: 'done', completedAt: now }]
    .map((candidate) => migrateProjectSelection(candidate, now))
  expect(projects[0].activeSelection).toEqual({ id: 'original', start })
  expect(projects[0].activeUntil).toBeUndefined()
  expect(projects[1].activePeriods).toEqual(expired.activePeriods)
  expect(activeProjects(projects, Date.parse('2027-11-01')).map(({ id }) => id)).toEqual(['active'])
})

test('project search matches names and descriptions, ignoring case and outer spaces', () => {
  const projects = [
    project({ id: 'name', name: 'Synthetic Garden' }),
    project({ id: 'description', name: 'Other', description: 'Plant the garden beds' }),
    project({ id: 'miss', name: 'Unrelated' }),
  ]
  expect(filterProjectsByPhrase(projects, '  GARDEN ').map(({ id }) => id)).toEqual(['name', 'description'])
  expect(filterProjectsByPhrase(projects, ' ')).toBe(projects)
})

test('gated day rows and their children drop out while a project is active at noon on the day', () => {
  const template: DailyTemplate = {
    id: 'day', name: 'Day', createdAt: '', updatedAt: '',
    items: [item('keep', [item('gated-child')]), item('gated', [item('child')])],
  }
  const conditions = [{ id: 'gated', noActiveProject: true }, { id: 'gated-child', noActiveProject: true }]
  // Active until 7 a.m. on the 21st: still active at noon on the 20th, lapsed by noon on the 21st.
  const projects = [project({ activeUntil: new Date(2026, 9, 21, 7).toISOString() })]
  expect(templateForGeneration(template, conditions, projects, '2026-10-21')).toBe(template)
  expect(templateForGeneration(template, [], projects, '2026-10-20')).toBe(template)
  const filtered = templateForGeneration(template, conditions, projects, '2026-10-20')
  expect(filtered.items.map(({ id }) => id)).toEqual(['keep'])
  expect(filtered.items[0].children).toEqual([])
})

test('generation asks for a new pick only when there are open projects and no current pick', () => {
  const now = Date.parse('2026-10-21T16:00:00Z')
  const picked = project({ activeSelection: { id: 'pick', start: '2026-10-20T13:00:00Z' } })
  expect(needsProjectPick([picked], '2026-10-22', '2026-10-21', now)).toBe(false)
  expect(needsProjectPick([project()], '2026-10-22', '2026-10-21', now)).toBe(true)
  expect(needsProjectPick([project()], '2026-10-20', '2026-10-21', now)).toBe(false)
  expect(needsProjectPick([project({ completedAt: '2026-10-20' })], '2026-10-21', '2026-10-21', now)).toBe(false)
})

test('picks record their exact start and explicit ending without renewing an existing pick', () => {
  const start = '2026-10-20T17:13:10.000Z'
  const end = '2026-11-21T19:02:30.000Z'
  const picked = startProjectSelection(project(), start, () => 'period-1')
  expect(startProjectSelection(picked, end, () => 'unused')).toBe(picked)
  expect(projectHistory([picked])[0].period).toEqual({ id: 'period-1', start })

  const stopped = endProjectSelection(picked, end, 'stopped')
  expect(stopped.activeSelection).toBeUndefined()
  expect(stopped.activePeriods).toEqual([{ id: 'period-1', start, end, outcome: 'stopped' }])
  const again = startProjectSelection(stopped, end, () => 'period-2')
  expect(projectHistory([again]).map(({ period }) => period.id)).toEqual(['period-2', 'period-1'])
})

// A stretch of whole active days (which start at 7 a.m.) from `first` through `last`.
function periodFromDays(first: string, last: string) {
  const [y1, m1, d1] = first.split('-').map(Number)
  const [y2, m2, d2] = last.split('-').map(Number)
  return { start: new Date(y1, m1 - 1, d1, 7).toISOString(), end: new Date(y2, m2 - 1, d2 + 1, 7).toISOString() }
}

test('history groups stretches by start day and keeps written days', () => {
  const a = project({ id: 'a', activePeriods: [{ id: 'a1', ...periodFromDays('2026-10-20', '2026-10-22') }] })
  const b = project({ id: 'b', activePeriods: [{ id: 'b1', ...periodFromDays('2026-10-20', '2026-10-21') }, { id: 'b2', ...periodFromDays('2026-10-25', '2026-10-26') }] })
  const periods = projectHistoryPeriods([a, b], ['2026-10-01'])
  expect(periods.map(({ day, entries }) => [day, entries.map((entry) => entry.period.id).sort()])).toEqual([
    ['2026-10-25', ['b2']],
    ['2026-10-20', ['a1', 'b1']],
    ['2026-10-01', []],
  ])
  expect(projectHistoryNoteDay(projectHistoryNoteId('2026-10-20'))).toBe('2026-10-20')
  expect(projectHistoryNoteDay('project-history-backstory')).toBeNull()
})

test('the outgoing session is the latest one started by the generated day', () => {
  const projects = [
    project({ id: 'a', activePeriods: [{ id: 'a1', ...periodFromDays('2026-10-20', '2026-10-22') }] }),
    project({ id: 'b', activePeriods: [{ id: 'b1', ...periodFromDays('2026-10-25', '2026-10-26') }, { id: 'b2', ...periodFromDays('2026-11-05', '2026-11-06') }] }),
  ]
  expect(outgoingHistoryDay(projects, '2026-10-27')).toBe('2026-10-25')
  expect(outgoingHistoryDay(projects, '2026-10-19')).toBeNull()
  expect(outgoingHistoryDay([project()], '2026-10-27')).toBeNull()
})

test('history headings read like "tues october 28"', () => {
  const now = new Date(2026, 9, 30)
  expect(historyDayHeading('2026-10-27', now)).toBe('tues october 27')
  expect(historyDayHeading('2026-10-29', now)).toBe('thurs october 29')
  expect(historyDayHeading('2025-12-01', now)).toBe('mon december 1 2025')
})
