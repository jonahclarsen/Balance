import { expect, test } from '@playwright/test'
import { createInitialState, createPlanItem } from '../../src/lib/planner'

const date = '2026-10-20'
const now = `${date}T17:00:00Z`

test.beforeEach(async ({ page }) => {
  const state = createInitialState()
  state.activePlanDate = date
  state.plans = [{
    id: 'modal_focus_plan', date, title: 'Synthetic day', dailyReminder: '',
    generatedFromTemplateId: null, createdAt: now,
    items: ['Buy oat milk', 'Call the dentist'].map((text) => ({ ...createPlanItem(text), id: text })),
  }]
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript((state) => localStorage.setItem('balance.appState.v1', JSON.stringify(state)), state)
  await page.goto('/')
})

test('on a touch screen, tapping a modal closed leaves the on-screen keyboard down', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'Touch screens only')
  const task = page.locator('[data-plan-item-id="Call the dentist"] [data-plan-text-input]')
  await task.click()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Search Balance' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(task).not.toBeFocused()
})

test('a modal keeps typing and Tab away from the task behind it, then returns the caret', async ({ page }) => {
  const task = page.locator('[data-plan-item-id="Call the dentist"] [data-plan-text-input]')
  for (const [name, shortcut] of [['Keyboard shortcuts', 'Control+/'], ['Search Balance', 'Control+k']]) {
    await test.step(name, async () => {
      await task.click()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press(shortcut)
      const dialog = page.getByRole('dialog', { name })
      await expect(dialog).toBeVisible()
      const focusInside = () => dialog.evaluate((element) => element.contains(document.activeElement))
      await expect.poll(focusInside).toBe(true)

      await page.keyboard.type('Q')
      await expect(task).toHaveText('Call the dentist')
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        expect(await focusInside(), `after ${key}`).toBe(true)
      }

      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(task).toBeFocused()
      await page.keyboard.type('x')
      await expect(task).toHaveText('Cxall the dentist')
      await page.keyboard.press('Backspace')
      await expect(task).toHaveText('Call the dentist')
    })
  }
})

test('closing a modal opened from a button returns to that button', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'The sidebar is a closed drawer on phones')
  const search = page.locator('.sidebar-search-button')
  await search.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toBeFocused()
})
