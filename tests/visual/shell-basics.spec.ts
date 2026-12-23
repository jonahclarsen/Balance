import { expect, test } from '@playwright/test'
import { openView } from '../helpers/navigation'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('clearing a date field shows the day that is still open', async ({ page }) => {
  await openView(page, 'Today')
  const field = page.getByLabel('Day date')
  const day = await field.inputValue()
  await field.fill('')
  await field.blur()
  await expect(field).toHaveValue(day)
})

test('typing in a reopened search replaces the kept query', async ({ page }) => {
  await page.keyboard.press('Control+k')
  const field = page.getByRole('dialog', { name: 'Search Balance' }).getByRole('searchbox')
    .or(page.getByRole('dialog', { name: 'Search Balance' }).getByRole('textbox'))
  await field.fill('milk')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await expect(field).toHaveValue('milk')
  await expect(field).toBeFocused()
  await page.keyboard.type('bread')
  await expect(field).toHaveValue('bread')
})

test('the page title fits beside the Today buttons on a 360px phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The header is phone-only')
  await page.setViewportSize({ width: 360, height: 740 })
  const title = page.locator('.mobile-app-title strong')
  await expect(title).toHaveText('Today')
  expect(await title.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
})

test('the empty Notes page keeps its button beside its text', async ({ page }) => {
  await openView(page, 'Notes')
  const button = page.locator('.note-empty-new')
  await expect(button).toBeVisible()
  expect((await button.boundingBox())!.height).toBeLessThan(60)
})
