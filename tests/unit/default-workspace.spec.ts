import { expect, test } from '@playwright/test'
import { createInitialState, detectedTemplateLists, generatePlanFromTemplate } from '../../src/lib/planner'

test('a new workspace has a Daily reading list that the default day links to', () => {
  const state = createInitialState()
  const [list] = state.listTemplates
  expect(list.name).toBe('Daily reading')
  expect(list.items.map(({ text, probability }) => [text, probability])).toEqual([
    ['Remember to be present today', 100],
    ["Remember to be careful when driving, people can be stupid and you are risking people's lives: always follow your rules", 50],
    ['Remember my rule: 1m+ meditation at the start of any motorized vehicular journey', 100],
    ['2m+ read a book', 100],
  ])

  const plan = generatePlanFromTemplate(state.templates[0], '2026-12-17', '', {}, state.listTemplates, state.templateListExpansions, [])
  const row = plan.items.find(({ text }) => text === 'Daily reading')!
  expect(detectedTemplateLists(row.text, state.listTemplates)).toEqual([list])
})
