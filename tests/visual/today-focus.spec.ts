import { expect, test } from '@playwright/test'
import { createInitialState, createPlanItem } from '../../src/lib/planner'
import { openView } from '../helpers/navigation'

test('Option+F folds Today around the task at the caret or in the selection', async ({ page }) => {
  const date = '2026-10-20'
  const now = `${date}T17:00:00Z`
  const task = (id: string, children: ReturnType<typeof createPlanItem>[] = []) => ({
    ...createPlanItem(id), id, children,
  })
  const state = createInitialState()
  state.activePlanDate = date
  state.plans = [{
    id: 'focus_plan', date, title: 'Synthetic day', dailyReminder: '',
    generatedFromTemplateId: null, createdAt: now,
    items: [
      task('first', [
        task('first-branch', [task('target', [task('target-child')])]),
        task('sibling-branch', [task('sibling-child')]),
      ]),
      task('second', [task('second-child')]),
    ],
  }]
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(state => localStorage.setItem('balance.appState.v1', JSON.stringify(state)), state)
  await page.goto('/')
  await openView(page, 'Today')

  const row = (id: string) => page.locator(`[data-plan-item-id="${id}"]`)
  const editor = row('target').locator('[data-plan-text-input]')
  await expect(row('sibling-child')).toHaveCount(1)
  await expect(row('second-child')).toHaveCount(1)
  await editor.click()

  // The physical key must work when macOS supplies ƒ as the character.
  await editor.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ƒ', code: 'KeyF', altKey: true, bubbles: true, cancelable: true,
  })))
  await expect(row('target')).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(row('target-child')).toHaveCount(0)
  await expect(row('sibling-branch')).toBeVisible()
  await expect(row('sibling-child')).toHaveCount(0)
  await expect(row('second-child')).toHaveCount(0)

  const second = row('second').locator('[data-plan-text-input]')
  await second.click()
  await page.keyboard.press('Control+Shift+a')
  await expect(row('second')).toHaveClass(/\bselected\b/)
  await page.keyboard.press('Alt+f')
  await expect(row('first-branch')).toHaveCount(0)
  await expect(row('second')).toHaveClass(/\bselected\b/)
  await expect(row('second-child')).toHaveCount(0)
})
