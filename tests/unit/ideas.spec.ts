import { expect, test } from '@playwright/test'
import {
  ideaUnlockDelay,
  ideaGroupKindForKey,
  dueAfterlifeSample,
  dueBacklogIdeas,
  dueIdeaReviews,
  parseIdeaReviewDays,
  isIdeaTrashExpired,
  parseIdeaImportText,
  IDEA_GROUPS,
  IDEA_TRASH_RETENTION_MS,
} from '../../src/lib/ideas'
import { createPlanItem } from '../../src/lib/planner'
import type { IdeaGroup, IdeaGroupKind } from '../../src/lib/types'

test('groups have unique move keys and a fixed order', () => {
  expect(IDEA_GROUPS.map((group) => group.kind)).toEqual(['backlog', 'proposition', 'genuine', 'possible', 'afterlife', 'trash'])
  expect(new Set(IDEA_GROUPS.map((group) => group.key)).size).toBe(IDEA_GROUPS.length)
  expect(ideaGroupKindForKey('G')).toBe('genuine')
  expect(ideaGroupKindForKey('x')).toBeNull()
})

test('leaving Proposition Party or Backlog unlocks each group later the higher it sits', () => {
  expect(ideaUnlockDelay('proposition', 'trash')).toBe(0)
  expect(ideaUnlockDelay('proposition', 'afterlife')).toBeLessThan(ideaUnlockDelay('proposition', 'possible'))
  expect(ideaUnlockDelay('proposition', 'possible')).toBeLessThan(ideaUnlockDelay('proposition', 'genuine'))
  expect(ideaUnlockDelay('proposition', 'genuine')).toBe(3000)
  expect(ideaUnlockDelay('backlog', 'genuine')).toBe(3000)
  expect(ideaUnlockDelay('proposition', 'backlog')).toBe(0)
  for (const from of ['genuine', 'possible', 'afterlife', 'trash', null] as const) {
    expect(ideaUnlockDelay(from, 'genuine')).toBe(0)
  }
})

test('trash ideas expire 30 days after they were sorted', () => {
  const bucketedAt = Date.parse('2026-09-01T12:00:00Z')
  const item = { ...createPlanItem('Synthetic trash'), bucketedAt: new Date(bucketedAt).toISOString() }
  expect(isIdeaTrashExpired(item, bucketedAt + IDEA_TRASH_RETENTION_MS - 1)).toBe(false)
  expect(isIdeaTrashExpired(item, bucketedAt + IDEA_TRASH_RETENTION_MS)).toBe(true)
  expect(isIdeaTrashExpired(createPlanItem('Synthetic undated'), Number.MAX_SAFE_INTEGER)).toBe(false)
})

test('plain-text import splits bullets and lines, nesting by indentation', () => {
  const items = parseIdeaImportText([
    '- Synthetic first',
    '  - Synthetic nested',
    '  * Synthetic nested two',
    '',
    '• Synthetic second',
    'Synthetic bare line',
    '1. Synthetic numbered',
    '☐ Synthetic checklist',
  ].join('\n'))
  expect(items.map((item) => item.text)).toEqual(['Synthetic first', 'Synthetic second', 'Synthetic bare line', 'Synthetic numbered', 'Synthetic checklist'])
  expect(items[0]!.children.map((item) => item.text)).toEqual(['Synthetic nested', 'Synthetic nested two'])
  expect(parseIdeaImportText('\n  \n')).toEqual([])
})

function idea(text: string, bucketedAt?: string) {
  return { ...createPlanItem(text), ...(bucketedAt ? { bucketedAt } : {}) }
}

function ideaGroups(items: Partial<Record<IdeaGroupKind, ReturnType<typeof idea>[]>>): IdeaGroup[] {
  return Object.entries(items).map(([kind, groupItems]) => ({ id: kind, kind: kind as IdeaGroupKind, items: groupItems! }))
}

const due = (groups: IdeaGroup[], today: string) =>
  dueIdeaReviews(groups, today).map(({ kind, items }) => [kind, items.map((item) => item.text)])

test('Genuinely reviews come every 10 days and Possibly every 45, covering ideas placed before today', () => {
  // Noon local time, clear of the 5 a.m. day boundary.
  const groups = ideaGroups({
    genuine: [idea('Synthetic old', '2026-10-01T12:00:00'), idea('Synthetic newer', '2026-10-10T12:00:00'), idea('Synthetic fresh', '2026-10-11T12:00:00')],
    possible: [idea('Synthetic maybe', '2026-10-01T12:00:00')],
    afterlife: [idea('Synthetic gone', '2026-01-01T12:00:00')],
  })
  expect(due(groups, '2026-10-10')).toEqual([])
  expect(due(groups, '2026-10-11')).toEqual([['genuine', ['Synthetic old', 'Synthetic newer']]])
  expect(due(groups, '2026-11-15')).toEqual([
    ['genuine', ['Synthetic old', 'Synthetic newer', 'Synthetic fresh']],
    ['possible', ['Synthetic maybe']],
  ])
})

test('finishing a review pushes the next one a full cadence out', () => {
  const reviewed = idea('Synthetic reviewed', '2026-11-05T12:00:00')
  const groups = ideaGroups({ genuine: [reviewed, idea('Synthetic later', '2026-10-20T12:00:00')] })
  expect(due(groups, '2026-11-05')).toEqual([['genuine', ['Synthetic later']]])
  const after = ideaGroups({ genuine: [reviewed, idea('Synthetic later', '2026-11-05T12:30:00')] })
  expect(due(after, '2026-11-05')).toEqual([])
  expect(due(after, '2026-11-14')).toEqual([])
  expect(due(after, '2026-11-15')).toEqual([['genuine', ['Synthetic reviewed', 'Synthetic later']]])
})

test('a group cadence replaces its default; invalid cadences fall back', () => {
  const genuine = [idea('Synthetic old', '2026-10-01T12:00:00')]
  expect(due([{ id: 'g', kind: 'genuine', items: genuine, reviewDays: 3 }], '2026-10-04')).toEqual([['genuine', ['Synthetic old']]])
  expect(due([{ id: 'g', kind: 'genuine', items: genuine, reviewDays: 3 }], '2026-10-03')).toEqual([])
  expect(due([{ id: 'g', kind: 'genuine', items: genuine, reviewDays: 0 }], '2026-10-10')).toEqual([])
  expect(due([{ id: 'g', kind: 'genuine', items: genuine, reviewDays: 0 }], '2026-10-11')).toEqual([['genuine', ['Synthetic old']]])
  expect([14, 365, 0, 2.5, 366, '7', null].map(parseIdeaReviewDays)).toEqual([14, 365, null, null, null, null, null])
})

test('undated ideas are due for review at once and empty groups never are', () => {
  expect(due(ideaGroups({ genuine: [idea('Synthetic undated'), idea('Synthetic today', '2026-10-11T12:00:00')] }), '2026-10-11'))
    .toEqual([['genuine', ['Synthetic undated']]])
  expect(due(ideaGroups({ genuine: [], possible: [] }), '2027-01-01')).toEqual([])
})

test('completed ideas stay out of reviews, samples and Backlog sorts', () => {
  const done = { ...idea('Synthetic done', '2026-01-01T12:00:00'), done: true }
  expect(due(ideaGroups({ genuine: [done, idea('Synthetic open', '2026-10-05T12:00:00')] }), '2026-10-11')).toEqual([])
  expect(due(ideaGroups({ possible: [done] }), '2027-01-01')).toEqual([])
  expect(dueAfterlifeSample(ideaGroups({ afterlife: [done] }), '2026-10-10')).toBeNull()
  expect(dueBacklogIdeas(ideaGroups({ backlog: [done, idea('Synthetic waiting')] }), '2026-10-10').items.map((item) => item.text)).toEqual(['Synthetic waiting'])
})

test('Idea Afterlife shows 7 random ideas every 10 days, none repeating until all were shown', () => {
  const old = '2026-10-01T12:00:00'
  const items = Array.from({ length: 10 }, (_, index) => ({ ...idea(`Synthetic ${index}`, old), id: `a${index}` }))
  const afterlife = (patch: Partial<IdeaGroup> = {}): IdeaGroup[] => [{ id: 'a', kind: 'afterlife', items, ...patch }]
  expect(dueAfterlifeSample([], '2026-10-10')).toBeNull()

  const first = dueAfterlifeSample(afterlife(), '2026-10-10')!
  expect(first.days).toBe(10)
  expect(first.items).toHaveLength(7)
  expect(first.start!.sample).toEqual({ date: '2026-10-10', shownIdeaIds: first.items.map(({ id }) => id) })
  expect(first.start!.seenIdeaIds).toEqual(first.start!.sample.shownIdeaIds)

  // Closed after answering one: the rest resume until the next sample is due.
  const answered = items.map((item) => item.id === first.items[0]!.id ? { ...item, bucketedAt: '2026-10-10T13:00:00' } : item)
  const resumed = dueAfterlifeSample(afterlife({ items: answered, ...first.start! }), '2026-10-12')!
  expect(resumed.start).toBeNull()
  expect(resumed.items.map(({ id }) => id)).toEqual(first.items.slice(1).map(({ id }) => id))
  const finished = items.map((item) => first.start!.seenIdeaIds.includes(item.id) ? { ...item, bucketedAt: '2026-10-10T13:00:00' } : item)
  expect(dueAfterlifeSample(afterlife({ items: finished, ...first.start! }), '2026-10-19')).toBeNull()

  // The next sample takes the 3 unseen ideas, then starts a new round with 4 others.
  const second = dueAfterlifeSample(afterlife({ items: finished, ...first.start! }), '2026-10-20')!
  const unseen = items.map(({ id }) => id).filter((id) => !first.start!.seenIdeaIds.includes(id))
  expect(second.items.slice(0, 3).map(({ id }) => id).sort()).toEqual(unseen)
  expect(second.items).toHaveLength(7)
  expect(new Set(second.items.map(({ id }) => id)).size).toBe(7)
  expect(second.start!.seenIdeaIds).toEqual(second.items.slice(3).map(({ id }) => id))
})

test('Idea Afterlife sample size and cadence are adjustable and skip ideas placed today', () => {
  const items = [idea('Synthetic old', '2026-10-01T12:00:00'), idea('Synthetic today', '2026-10-10T12:00:00')]
  const sample = dueAfterlifeSample([{ id: 'a', kind: 'afterlife', items, perReview: 1, reviewDays: 3, sample: { date: '2026-10-07', shownIdeaIds: [] } }], '2026-10-10')!
  expect(sample.items.map(({ text }) => text)).toEqual(['Synthetic old'])
  expect(dueAfterlifeSample([{ id: 'a', kind: 'afterlife', items, reviewDays: 3, sample: { date: '2026-10-08', shownIdeaIds: [] } }], '2026-10-10')).toBeNull()
})

test('each day takes the next Backlog ideas from the top, counting those already sorted for it', () => {
  const items = ['one', 'two', 'three', 'four'].map((text) => ({ ...idea(`Synthetic ${text}`), id: text }))
  const backlog = (patch: Partial<IdeaGroup> = {}): IdeaGroup[] => [{ id: 'b', kind: 'backlog', items, perDay: 2, ...patch }]
  const dueIds = (groups: IdeaGroup[], date = '2026-10-08') => {
    const { sorted, items } = dueBacklogIdeas(groups, date)
    return [sorted, items.map(({ id }) => id)]
  }
  const daySort = { date: '2026-10-08', shownIdeaIds: ['one', 'two'] }
  expect(dueIds([])).toEqual([0, []])
  expect(dueIds(backlog())).toEqual([0, ['one', 'two']])
  expect(dueIds(backlog({ perDay: undefined }))).toEqual([0, ['one', 'two', 'three', 'four']])
  // Closed midway: one is left for the day, then none, and the next day starts over.
  expect(dueIds(backlog({ items: items.slice(1), daySort }))).toEqual([1, ['two']])
  expect(dueIds(backlog({ items: items.slice(2), daySort }))).toEqual([2, []])
  expect(dueIds(backlog({ items: items.slice(2), daySort }), '2026-10-09')).toEqual([0, ['three', 'four']])
  // Reserving an idea for the day sorts it; lowering the number never goes negative.
  const reserved = [{ ...items[0]!, dayAssignmentDate: '2026-10-08' }, ...items.slice(1)]
  expect(dueIds(backlog({ items: reserved, daySort }))).toEqual([1, ['two']])
  expect(dueIds(backlog({ items: items.slice(2), daySort, perDay: 1 }))).toEqual([2, []])
})
