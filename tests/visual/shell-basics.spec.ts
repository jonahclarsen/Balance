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

test('the page title fits beside the Today buttons on a 360px phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The header is phone-only')
  await page.setViewportSize({ width: 360, height: 740 })
  const title = page.locator('.mobile-app-title strong')
  await expect(title).toHaveText('Today')
  expect(await title.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
})
