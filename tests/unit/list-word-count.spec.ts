import { expect, test } from '@playwright/test'
import { createListTemplate, createMetric, expectedWordCount, listItemWordCount, totalWordCount } from '../../src/lib/planner'
import type { ListTemplateItem } from '../../src/lib/types'

test('all quiz text follows the linking item and ancestor appearance probabilities', () => {
  const metric = createMetric('Check-in')
  metric.questions = [
    { id: 'one', prompt: 'stale prompt', html: '<b>How are you today?</b>', type: 'text' },
    { id: 'two', prompt: 'Did you sleep well?', html: '', type: 'boolean' },
  ]
  const items: ListTemplateItem[] = [{
    id: 'parent', text: 'Daily routine', html: '', probability: 50,
    children: [{ id: 'quiz', text: 'Check-in', html: '', probability: 50, children: [] }],
  }]
  expect(expectedWordCount(items, 1, [metric])).toBe(4)
  expect(totalWordCount(items, [metric])).toBe(14)
  expect(expectedWordCount(items)).toBe(1.25)

  metric.questions[0].html = '<b>How are you?</b>'
  expect(expectedWordCount(items, 1, [metric])).toBe(3.75)
  expect(listItemWordCount('CHECK-IN Check-in', [metric])).toBe(12)
  expect(listItemWordCount('Unlinked task', [metric])).toBe(2)
})

test('linked lists add their expected words, weighted by every chance along the way', () => {
  const row = (id: string, text: string, probability = 100, children: ListTemplateItem[] = []): ListTemplateItem =>
    ({ id, text, html: '', probability, children })
  const list = (name: string, items: ListTemplateItem[]) => ({ ...createListTemplate(name), name, items })
  const stretches = list('Stretches', [row('neck', 'Roll your neck slowly', 50)])
  const routine = list('Routine', [
    row('tidy', 'Tidy the desk', 100, [row('wipe', 'Wipe it', 50)]),
    row('stretch', 'Stretches', 50),
  ])
  const evening = list('Evening', [{
    ...row('link', 'Do Routine', 50),
    alternatives: [{ id: 'rest', text: 'Rest', html: '', probability: 50 }],
  }])
  const lists = [stretches, routine, evening]
  const expected = (expansions = [] as { id: string; listTemplateIds: string[] }[]) =>
    expectedWordCount(evening.items, 1, [], lists, expansions, [evening.id])

  // Routine: 3 + 2 × ½ + (1 + 4 × ½) × ½ = 5.5. Linked, it adds to "Do Routine";
  // expanded, it replaces it. "Rest" takes the other half of the appearances.
  expect(expected()).toBe((2 + 5.5) * 0.25 + 1 * 0.25)
  expect(expected([{ id: 'link', listTemplateIds: [routine.id] }])).toBe(5.5 * 0.25 + 1 * 0.25)
  expect(totalWordCount(evening.items, [], lists, [], [evening.id])).toBe(2 + (3 + 2 + 1 + 4) + 1)

  // Lists that link back to each other count each list once.
  stretches.items.push(row('back', 'Evening Routine'))
  expect(expected()).toBe((2 + 5.5 + 2 * 0.5) * 0.25 + 1 * 0.25)
})
