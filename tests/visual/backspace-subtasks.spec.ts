import { expect, test, type Page } from '@playwright/test'
import { openView } from '../helpers/navigation'

// Backspace joins rows of text. It must not reorder or remove the rows around them.
const date = '2026-10-08'
const task = (id: string, children: unknown[] = [], text = id) => ({ id, text, html: text, done: false, startMinutes: null, endMinutes: null, children })
const templateRow = (id: string, texts: string[], children: unknown[] = []) => ({
  id, startMinutes: null, endMinutes: null, children,
  options: texts.map((text, index) => ({ id: `${id}_${index}`, text, html: text, probability: 50 })),
})

async function openWorkspace(page: Page, state: Record<string, unknown>) {
  await page.clock.install({ time: new Date(`${date}T08:00:00`) })
  await page.goto('/')
  await page.evaluate(({ date, state }) => {
    localStorage.clear()
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      schemaVersion: 1, deviceId: 'backspace-test', localSequence: 0, historyRevision: 0, activePlanDate: date,
      templates: [], plans: [], listTemplates: [], lists: [], metrics: [], metricEntries: [], operations: [], ...state,
    }))
  }, { date, state })
  await page.reload()
}

const texts = (page: Page, selector: string) => page.locator(selector).evaluateAll((nodes) => nodes.map((node) => node.textContent))
async function caretToStart(page: Page, selector: string) {
  await page.locator(selector).click()
  await page.locator(selector).evaluate((node) => document.getSelection()?.collapse(node, 0))
}

test.setTimeout(90_000)
test.beforeEach(({ isMobile }) => test.skip(isMobile, 'Desktop keyboard interaction'))

test('joining a subtask to its parent keeps the order of everything below it', async ({ page }) => {
  await openWorkspace(page, { plans: [{ id: 'plan', date, title: 'Day', dailyReminder: '', items: [
    task('Parent', [task('First', [task('Inner a'), task('Inner b')]), task('Second')]),
  ] }] })
  const rows = '[data-plan-text-input-id]'
  await caretToStart(page, '[data-plan-text-input-id="First"]')
  await page.keyboard.press('Backspace')
  await expect.poll(() => texts(page, rows)).toEqual(['ParentFirst', 'Inner a', 'Inner b', 'Second'])
  const operation = await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).operations.at(-1))
  expect(operation.payload.operations.map(({ type, payload }: { type: string; payload: { sourceId?: string; planDate: string } }) => [type, payload.sourceId, payload.planDate])).toEqual([
    ['move_plan_item', 'Inner a', date], ['move_plan_item', 'Inner b', date], ['backspace_plan_item_at_start', undefined, date],
  ])
  await page.keyboard.press('Meta+Z')
  await expect.poll(() => texts(page, rows)).toEqual(['Parent', 'First', 'Inner a', 'Inner b', 'Second'])
})

test('deleting an emptied first task keeps its subtasks', async ({ page }) => {
  await openWorkspace(page, { plans: [{ id: 'plan', date, title: 'Day', dailyReminder: '', items: [
    task('first', [task('Subtask a'), task('Subtask b')], ''), task('Next'),
  ] }] })
  await page.locator('[data-plan-text-input-id="first"]').click()
  await page.keyboard.press('Backspace')
  await expect.poll(() => texts(page, '[data-plan-text-input-id]')).toEqual(['Subtask a', 'Subtask b', 'Next'])
})

test('Backspace in a day template keeps a row\'s other alternatives and its subtasks', async ({ page }) => {
  await openWorkspace(page, { templates: [{ id: 'template', name: 'Day', createdAt: '', updatedAt: '', items: [
    templateRow('first', ['', 'Swim'], [templateRow('child', ['Pack bag'])]), templateRow('second', ['Read', 'Write']),
  ] }] })
  await openView(page, 'Days')
  const inputs = '[data-template-option-text-input]'
  await caretToStart(page, '[data-template-option-text-input-id="second_0"]')
  await page.keyboard.press('Backspace')
  await expect.poll(() => texts(page, inputs)).toEqual(['', 'Swim', 'Pack bag', 'Read', 'Write'])

  await page.locator('[data-template-option-text-input-id="first_0"]').click()
  await page.keyboard.press('Backspace')
  await expect.poll(() => texts(page, inputs)).toEqual(['Swim', 'Pack bag', 'Read', 'Write'])
})
