import { expect, test } from '@playwright/test'
import { goalNoteListBlocks } from '../../src/lib/goalNoteList'
import { noteClipboardPlainText } from '../../src/lib/noteClipboard'
import type { Goal, GoalCompletion } from '../../src/lib/types'

const TIMESTAMP = '2026-01-01T12:00:00.000Z'

function goal(overrides: Partial<Goal>): Goal {
  return {
    id: 'goal',
    name: 'Goal',
    nameHtml: 'Goal',
    cadenceDays: 1,
    matchTerms: ['goal'],
    matchTermsHtml: 'goal',
    hue: 190,
    lightness: 50,
    activityPeriods: [{ startDate: '2026-03-04', endDate: null }],
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    ...overrides,
  }
}

test('goals copy as one readable note bullet each', () => {
  const goals = [
    goal({ id: 'exercise', name: 'Exercise', cadenceDays: 3, matchTerms: ['lift', 'swim'] }),
    goal({ id: 'read', name: 'Read', matchTerms: ['read'] }),
    goal({ id: 'piano', name: 'Piano <3', cadenceDays: 7, activityPeriods: [{ startDate: '2025-05-01', endDate: '2026-10-02' }] }),
  ]
  const completions: GoalCompletion[] = [
    { goalId: 'exercise', date: '2026-12-05', itemIds: [] },
    { goalId: 'exercise', date: '2026-12-08', itemIds: [] },
    { goalId: 'piano', date: '2026-09-30', itemIds: [] },
  ]

  const blocks = goalNoteListBlocks(goals, completions, '2026-12-10')

  expect(noteClipboardPlainText(blocks)).toBe([
    '- Exercise: every 3 days · due in 1 day · done 2 times, last Dec 8 · since Mar 4 · matches lift, swim',
    '- Read: daily · overdue 281 days · never done · since Mar 4',
    '- Piano <3: every 7 days · archived Oct 2 · done 1 time, last Sep 30 · since May 1, 2025 · matches goal',
  ].join('\n'))
  expect(blocks.every((block) => block.kind === 'bullet')).toBe(true)
  expect(blocks[2].html).toBe('<b>Piano &lt;3</b>: every 7 days · archived Oct 2 · done 1 time, last Sep 30 · since May 1, 2025 · matches goal')
})
