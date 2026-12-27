import { expect, test, type Page } from '@playwright/test'
import { openView, showPrimaryNavigation, skipCalendarCheck } from '../helpers/navigation'

declare global {
  interface Window { testPlannerStore?: any }
}

// Chromium can garbage-collect an evaluate call that is still waiting on a promise,
// and Playwright then reports "Execution context was destroyed". Load the store once
// per page load, so the calls that use it can return at once.
async function loadStore(page: Page) {
  await page.evaluate(() => {
    const path = '/src/lib/store.ts'
    void import(/* @vite-ignore */ path).then(async ({ plannerStore }) => {
      await plannerStore.ready
      window.testPlannerStore = plannerStore
    })
  })
  await page.waitForFunction(() => Boolean(window.testPlannerStore))
}

test.beforeEach(({ page }) => skipCalendarCheck(page))

test('past days can be generated once but existing past plans are kept', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await page.locator('.date-input').fill('2026-09-16')
  await expect(page.locator('.empty-state').getByRole('group', { name: 'Day template' }).getByRole('button').first()).toBeVisible()

  await loadStore(page)
  const generate = async (date: string, replaceExisting = false) => page.evaluate(({ date, replaceExisting }) => {
    const plannerStore = window.testPlannerStore
    let state: any
    const stop = plannerStore.subscribe((value: any) => { state = value })
    const before = JSON.stringify(state)
    plannerStore.generatePlan(state.templates[0].id, date, replaceExisting)
    const result = { unchanged: JSON.stringify(state) === before, dates: state.plans.map((plan: any) => plan.date) }
    stop()
    return result
  }, { date, replaceExisting })

  expect((await generate('2026-09-16')).dates).toContain('2026-09-16')
  expect((await generate('2026-09-16', true)).unchanged).toBe(true)
  expect((await generate('2026-09-16')).unchanged).toBe(true)
  expect((await generate('2026-09-17')).dates).toContain('2026-09-17')
  expect((await generate('2026-09-18')).dates).toContain('2026-09-18')
  await page.clock.setFixedTime(new Date('2026-09-18T12:00:00'))
  expect((await generate('2026-09-17', true)).unchanged).toBe(true)
  await page.reload()
  await page.locator('.date-input').fill('2026-09-17')
  if (await page.getByRole('button', { name: 'Open navigation' }).isVisible()) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.getByRole('button', { name: 'Generate day' })).toBeDisabled()
    await page.getByRole('button', { name: 'Close navigation', exact: true }).first().click()
  } else {
    await expect(page.getByRole('button', { name: 'Generate day' })).toBeDisabled()
  }
  await expect(page.locator('[data-plan-text-input]:visible').first()).toBeVisible()
})

async function emptyDayAction(page: Page, action: 'delete' | 'undo', date: string) {
  await loadStore(page)
  await page.evaluate(async ({ action, date }) => {
    const plannerStore = window.testPlannerStore
    let state: any
    const stop = plannerStore.subscribe((value: any) => { state = value })
    const plan = state.plans.find((candidate: any) => candidate.date === date)
    if (action === 'delete') plannerStore.deletePlanItems(plan.id, plan.items.map((item: any) => item.id))
    else await plannerStore.undo()
    stop()
  }, { action, date })
}

const storedPlanDates = (page: Page) => page.evaluate(() =>
  JSON.parse(localStorage.getItem('balance.appState.v1') || '{}').plans?.map((plan: { date: string }) => plan.date))

test('a day emptied of its items looks ungenerated until undo or generation fills it', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  page.on('dialog', (dialog) => { throw new Error(`Unexpected dialog: ${dialog.message()}`) })
  await page.goto('/')
  const emptyState = page.locator('.empty-state')
  const wakeUp = page.locator('[data-plan-text-input]:visible').filter({ hasText: 'Wake up' })
  await emptyState.getByRole('button', { name: 'Default day' }).click()
  await expect(wakeUp).toBeVisible()

  await emptyDayAction(page, 'delete', '2026-09-17')
  await expect(emptyState.getByRole('heading', { name: 'No plan for this date' })).toBeVisible()
  await expect(page.getByText('No items yet.')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '+ Add item' })).toBeHidden()

  await emptyDayAction(page, 'undo', '2026-09-17')
  await expect(wakeUp).toBeVisible()
  await expect(emptyState).toHaveCount(0)

  // Generating it again needs no regenerate confirmation and reuses the day.
  await emptyDayAction(page, 'delete', '2026-09-17')
  await emptyState.getByRole('button', { name: 'Default day' }).click()
  await expect(wakeUp).toBeVisible()
  await expect.poll(() => storedPlanDates(page)).toEqual(['2026-09-17'])
})

test('a past day emptied of its items can be generated again', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  await page.goto('/')
  await page.locator('.date-input').fill('2026-09-16')
  const wakeUp = page.locator('[data-plan-text-input]:visible').filter({ hasText: 'Wake up' })
  await page.locator('.empty-state').getByRole('button', { name: 'Default day' }).click()
  await expect(wakeUp).toBeVisible()

  await emptyDayAction(page, 'delete', '2026-09-16')
  await page.locator('.empty-state').getByRole('button', { name: 'Default day' }).click()
  await expect(wakeUp).toBeVisible()
  await expect.poll(() => storedPlanDates(page)).toEqual(['2026-09-16'])
})

for (const shortcut of ['Meta+Shift+g', 'Control+Shift+g']) {
  test(`${shortcut} opens the picker for the displayed day`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
    await page.goto('/')
    await page.locator('.date-input').fill('2026-09-18')
    await page.keyboard.press(shortcut)
    const picker = page.getByRole('dialog', { name: 'Choose a day template' })
    await expect(picker.getByRole('button', { name: 'Default day' })).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(page.locator('.date-input')).toHaveValue('2026-09-18')
    await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Wake up' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      return state.plans?.map((plan: { date: string }) => plan.date)
    })).toEqual(['2026-09-18'])
  })
}

test('Generate day lets you cancel or choose a different template when regenerating', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  await page.goto('/')
  await page.locator('.empty-state').getByRole('button', { name: 'Default day' }).click()
  await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Wake up' })).toBeVisible()

  await openView(page, 'Days')
  await page.getByRole('button', { name: 'New day', exact: true }).click()
  await page.getByLabel('Template name').fill('Weekend')
  await page.getByRole('textbox', { name: 'Template item' }).fill('Rest')
  await page.getByRole('button', { name: 'Default day', exact: true }).click()

  await openView(page, 'Today')
  await showPrimaryNavigation(page)
  const sidebar = page.getByRole('complementary', { name: 'Primary navigation drawer' })
  const generate = sidebar.getByRole('button', { name: 'Generate day' })
  await expect(sidebar.getByRole('combobox', { name: 'Template' })).toHaveCount(0)
  await generate.click()

  const picker = page.getByRole('dialog', { name: 'Choose a day template' })
  await expect(picker.getByRole('button', { name: 'Default day' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Wake up' })).toBeVisible()

  await showPrimaryNavigation(page)
  await generate.click()
  const confirmation = page.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.message()).toContain('Generate a fresh day')
    await dialog.accept()
  })
  await picker.getByRole('button', { name: 'Weekend' }).click()
  await confirmation
  await expect(page.locator('[data-plan-text-input]:visible').filter({ hasText: 'Rest' })).toBeVisible()
  await expect(page.locator('[data-plan-text-input]:visible').filter({ hasText: 'Wake up' })).toHaveCount(0)
})

test('unshifted Cmd/Ctrl+G does not generate a day and Find keeps its shortcuts', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  await page.goto('/')
  await page.locator('.date-input').fill('2026-09-18')
  for (const shortcut of ['Meta+g', 'Control+g']) {
    await page.keyboard.press(shortcut)
    await expect(page.locator('.empty-state')).toBeVisible()
  }
  await expect(page.locator('.generate-day-button').first()).toHaveAttribute('aria-keyshortcuts', /(?:Meta|Control)\+Shift\+G/)
  await page.keyboard.press('Meta+f')
  await expect(page.getByLabel('Find text', { exact: true })).toBeVisible()
  await page.keyboard.press('Meta+g')
  await expect(page.locator('.empty-state')).toBeVisible()
  await page.keyboard.press('Meta+Shift+g')
  await expect(page.locator('.empty-state')).toBeVisible()
  await page.keyboard.press('Escape')
  await openView(page, 'Days')
  await page.keyboard.press('Meta+g')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeHidden()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1') || '{}').plans ?? [])).toEqual([])
})

test('generating a day puts a linked process-unchecked-tasks row above everything else', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-17T12:00:00'))
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await loadStore(page)
  const rows = () => page.evaluate(() => {
    const plannerStore = window.testPlannerStore
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    return state.plans.find((plan: any) => plan.date === '2026-09-17').items.map((item: any) => item.text)
  })
  await page.evaluate(() => {
    const plannerStore = window.testPlannerStore
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    plannerStore.generatePlan(state.templates[0].id, '2026-09-16', false)
    plannerStore.generatePlan(state.templates[0].id, '2026-09-17', false)
    plannerStore.subscribe((value: any) => { state = value })()
    const today = state.plans.find((plan: any) => plan.date === '2026-09-17')
    // An edited row survives regeneration, below the fresh process row.
    plannerStore.patchPlanItem(today.id, today.items[1].id, { text: 'Kept edit', html: 'Kept edit' })
  })
  expect((await rows())[0]).toBe('Process unchecked tasks from September 16')

  await page.evaluate(() => {
    const plannerStore = window.testPlannerStore
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    const today = state.plans.find((plan: any) => plan.date === '2026-09-17')
    plannerStore.generatePlan(state.templates[0].id, '2026-09-17', true)
  })
  const regenerated = await rows()
  expect(regenerated.slice(0, 2)).toEqual(['Process unchecked tasks from September 16', 'Kept edit'])
  expect(regenerated.filter((text: string) => text.startsWith('Process unchecked tasks'))).toHaveLength(1)

  // A row the user touched is kept, not duplicated.
  await page.evaluate(() => {
    const plannerStore = window.testPlannerStore
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    const today = state.plans.find((plan: any) => plan.date === '2026-09-17')
    plannerStore.patchPlanItemsDone(today.id, [today.items[0].id], true)
    plannerStore.patchPlanItemsDone(today.id, [today.items[0].id], false)
    plannerStore.generatePlan(state.templates[0].id, '2026-09-17', true)
  })
  expect((await rows()).filter((text: string) => text.startsWith('Process unchecked tasks'))).toHaveLength(1)

  await page.locator('.date-input').fill('2026-09-17')
  await page.locator('[data-plan-item-id]').first().getByRole('link', { name: 'September 16' }).click()
  await expect(page.locator('.date-input')).toHaveValue('2026-09-16')
})
