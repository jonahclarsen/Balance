import { expect, test } from '@playwright/test'
import { openView } from '../helpers/navigation'

test('mobile header quick add saves ideas with Enter or Save and closes with Cancel', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The header quick-add button is mobile-only')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()

  const addButton = page.getByRole('button', { name: 'Add idea', exact: true })
  const input = page.getByRole('textbox', { name: 'New idea' })
  const ideas = () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    return state.ideaBuckets.flatMap((group: any) => group.items.map((item: any) => `${group.kind}:${item.text}`))
  })

  await addButton.click()
  await expect(input).toBeFocused()
  await input.fill('Synthetic enter idea')
  await input.press('Enter')
  await expect(input).toBeHidden()
  expect(await ideas()).toEqual(['proposition:Synthetic enter idea'])

  // The button is available on every page, not just Today.
  await openView(page, 'Notes')
  await addButton.click()
  await input.fill('Synthetic save idea')
  await page.screenshot({ path: info.outputPath('quick-add.png') })
  await page.getByRole('button', { name: 'Save' }).click()
  expect(await ideas()).toEqual(['proposition:Synthetic save idea', 'proposition:Synthetic enter idea'])

  await addButton.click()
  await input.fill('Synthetic cancelled idea')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(input).toBeHidden()
  expect(await ideas()).toHaveLength(2)

  await openView(page, 'Ideas')
  await expect(page.locator('.idea-group-pane[data-idea-pane="proposition"] [data-plan-text-input]')).toHaveText(['Synthetic save idea', 'Synthetic enter idea'])
})

test('typing in Add idea autosaves a draft that survives a reload', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()

  const input = page.getByRole('textbox', { name: 'New idea' })
  const ideas = () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') ?? '{}')
    return (state.ideaBuckets ?? []).flatMap((group: any) => group.items.map((item: any) => `${group.kind}:${item.text}`))
  })
  const autosaved = { timeout: 8000 }

  await page.keyboard.press('Alt+KeyA')
  await input.pressSequentially('Synthetic')
  await expect.poll(ideas, autosaved).toEqual(['proposition:Synthetic'])
  await input.pressSequentially(' draft')
  await expect.poll(ideas, autosaved).toEqual(['proposition:Synthetic draft'])
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  expect(await ideas()).toEqual(['proposition:Synthetic draft'])

  // Cancel removes the draft without a copy in Trash.
  await page.keyboard.press('Alt+KeyA')
  await input.pressSequentially('Synthetic cancelled')
  await expect.poll(ideas, autosaved).toEqual(['proposition:Synthetic cancelled', 'proposition:Synthetic draft'])
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(ideas).toEqual(['proposition:Synthetic draft'])

  // Saving leaves one idea, which one undo removes.
  await page.keyboard.press('Alt+KeyA')
  await input.pressSequentially('Synthetic saved')
  await expect.poll(ideas, autosaved).toEqual(['proposition:Synthetic saved', 'proposition:Synthetic draft'])
  await input.pressSequentially(' idea')
  await input.press('Enter')
  await expect(input).toBeHidden()
  await expect.poll(ideas).toEqual(['proposition:Synthetic saved idea', 'proposition:Synthetic draft'])
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(ideas).toEqual(['proposition:Synthetic draft'])
})
