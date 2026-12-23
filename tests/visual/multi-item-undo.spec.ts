import { expect, test, type Page } from '@playwright/test'
import { openView } from '../helpers/navigation'

// A change made to several selected rows at once is one action, so one undo
// has to put every row back.
const date = '2026-10-08'

const task = (id: string, startMinutes: number | null = null) => ({
  id, text: id, html: id, done: false, startMinutes, endMinutes: startMinutes === null ? null : startMinutes + 60, children: [],
})
const templateRow = (id: string, startMinutes: number | null = null, probability = 50) => ({
  id, startMinutes, endMinutes: startMinutes === null ? null : startMinutes + 60, children: [],
  options: [{ id: `${id}_option`, text: id, html: id, probability }],
})

async function openWorkspace(page: Page, state: Record<string, unknown>) {
  await page.clock.install({ time: new Date(`${date}T08:00:00`) })
  await page.goto('/')
  await page.evaluate(({ date, state }) => {
    localStorage.clear()
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      schemaVersion: 1, deviceId: 'multi-undo-test', localSequence: 0, historyRevision: 0, activePlanDate: date,
      templates: [], plans: [], listTemplates: [], lists: [], metrics: [], metricEntries: [], operations: [], ...state,
    }))
  }, { date, state })
  await page.reload()
}

const plan = (items: unknown[]) => ({ plans: [{ id: 'plan', date, title: 'Day', dailyReminder: '', items }] })
const times = (page: Page, kind: 'plan' | 'template') => page.locator(`[data-${kind}-item-id]`).evaluateAll((rows) =>
  rows.map((row) => Array.from(row.querySelectorAll('.time-part')).map((part) => part.textContent!.trim()).join('-')))
const operations = (page: Page) => page.evaluate(() =>
  JSON.parse(localStorage.getItem('balance.appState.v1')!).operations as { type: string; payload: Record<string, unknown> }[])

async function selectAll(page: Page, inputs: string) {
  await page.locator(inputs).first().click()
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Meta+Shift+A')
}

test.setTimeout(120_000)
test.beforeEach(({ isMobile }) => test.skip(isMobile, 'Desktop keyboard and mouse interaction'))

test('shifting the times of selected tasks undoes in one step', async ({ page }) => {
  await openWorkspace(page, plan([task('one', 540), task('two', 600), task('three', 660)]))
  await selectAll(page, '[data-plan-text-input-id]')
  const before = await times(page, 'plan')
  expect(before).toEqual(['9am-10am', '10am-11am', '11am-12pm'])

  await page.keyboard.press('Alt+Shift+]')
  await page.keyboard.press('Alt+Shift+]')
  const shifted = await times(page, 'plan')
  expect(shifted).not.toEqual(before)
  await page.keyboard.press('Meta+Z')
  await expect.poll(() => times(page, 'plan')).toEqual(before)
  await page.keyboard.press('Meta+Shift+Z')
  await expect.poll(() => times(page, 'plan')).toEqual(shifted)
})

test('dragging the times of selected tasks undoes in one step', async ({ page }) => {
  await openWorkspace(page, plan([task('one', 540), task('two', 600), task('three', 660)]))
  await selectAll(page, '[data-plan-text-input-id]')
  const start = (await page.locator('[data-plan-item-id="two"] .time-part').first().boundingBox())!
  await page.mouse.move(start.x + 5, start.y + 5)
  await page.mouse.down()
  await page.mouse.move(start.x + 5, start.y - 45, { steps: 10 })
  await page.mouse.up()
  expect(await times(page, 'plan')).toEqual(['10:15am-11:15am', '11:15am-12:15pm', '12:15pm-1:15pm'])
  await page.keyboard.press('Meta+Z')
  await expect.poll(() => times(page, 'plan')).toEqual(['9am-10am', '10am-11am', '11am-12pm'])
})

test('adding times to selected tasks places them one after another and undoes in one step', async ({ page }) => {
  await openWorkspace(page, plan([task('one'), task('two'), task('three')]))
  await selectAll(page, '[data-plan-text-input-id]')
  await page.keyboard.press('t')
  await expect.poll(() => times(page, 'plan')).toEqual(['9am-10am', '10am-11am', '11am-12pm'])
  await page.keyboard.press('Meta+Z')
  await expect.poll(() => times(page, 'plan')).toEqual(['', '', ''])
})

test('dragging a day template probability undoes in one step', async ({ page }) => {
  const template = (items: unknown[]) => ({ templates: [{ id: 'template', name: 'Day', createdAt: '', updatedAt: '', items }] })
  await openWorkspace(page, template([templateRow('one'), templateRow('two')]))
  await openView(page, 'Days')
  const values = () => page.locator('[data-template-item-id] input[type="range"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
  await expect.poll(values).toEqual(['50', '50'])
  const slider = page.locator('[data-template-item-id="one"] input[type="range"]')
  const drag = async () => {
    const box = (await slider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
  }
  await drag()
  expect((await values())[0]).toBe('90')
  await page.keyboard.press('Meta+Z')
  await expect.poll(values).toEqual(['50', '50'])

  await selectAll(page, '[data-template-option-text-input]')
  await drag()
  expect(await values()).toEqual(['90', '90'])
  await page.keyboard.press('Meta+Z')
  await expect.poll(values).toEqual(['50', '50'])
})

test('changing the times of selected template rows undoes in one step', async ({ page }) => {
  await openWorkspace(page, { templates: [{ id: 'template', name: 'Day', createdAt: '', updatedAt: '', items: [templateRow('one', 540), templateRow('two', 600)] }] })
  await openView(page, 'Days')
  await selectAll(page, '[data-template-option-text-input]')
  await page.keyboard.press('Alt+Shift+]')
  await page.keyboard.press('Alt+Shift+]')
  expect(await times(page, 'template')).not.toEqual(['9am-10am', '10am-11am'])
  await page.keyboard.press('Meta+Z')
  await expect.poll(() => times(page, 'template')).toEqual(['9am-10am', '10am-11am'])
})

test('repeated shifts keep one stored operation that carries every task', async ({ page }) => {
  await openWorkspace(page, plan([task('one', 540), task('two', 600)]))
  await selectAll(page, '[data-plan-text-input-id]')
  await page.keyboard.press('Alt+Shift+]')
  await page.keyboard.press('Alt+Shift+]')
  const [operation, ...rest] = (await operations(page)).filter(({ type }) => type === 'batch')
  expect(rest).toEqual([])
  const nested = operation.payload.operations as { type: string; payload: Record<string, unknown> }[]
  expect(nested.map(({ type, payload }) => [type, payload.itemId, payload.planDate])).toEqual([
    ['patch_plan_item', 'one', date], ['patch_plan_item', 'two', date],
  ])
})
