import { expect, test, type Page } from '@playwright/test'
import { generateDay, openView } from '../helpers/navigation'

test.use({ timezoneId: 'America/Vancouver' })

// 11 a.m. in Vancouver, well clear of the 5 a.m. day boundary.
const NOW = new Date('2026-10-08T18:00:00Z')

const check = (page: Page) => page.getByRole('dialog', { name: 'Emptied your whole calendar?' })
const note = (page: Page) => page.getByRole('dialog', { name: 'Remember why' })
const quiz = (page: Page) => page.getByRole('dialog', { name: /^Plan your day/ })

const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!))

// A day whose generation stops at the calendar check, a due note and a quiz.
async function setUp(page: Page) {
  await page.clock.install({ time: NOW })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Days')
  await page.getByRole('button', { name: 'New day', exact: true }).last().click()
  await page.getByRole('button', { name: 'Ask a question when generating the day' }).first().click()
  await page.keyboard.type('Focus:')
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('textbox', { name: 'Note title' }).fill('Remember why')
  await expect.poll(async () => (await stored(page)).notes[0]?.title).toBe('Remember why')
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    state.noteResurfacing = [{ id: state.notes[0].id, days: 7, last: '2026-09-24', next: '2026-10-01' }]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
}

test('every dialog that holds up a day waits on it while the rest of the app is used', async ({ page }) => {
  await setUp(page)
  await generateDay(page)
  const ideas = check(page).getByRole('textbox', { name: 'Ideas to sort' })
  await ideas.fill('Synthetic draft')
  await openView(page, 'Settings')
  await expect(check(page)).toBeHidden()
  await openView(page, 'Today')
  await expect(ideas).toHaveValue('Synthetic draft')
  await ideas.fill('')
  await check(page).getByRole('button', { name: 'Done' }).click()

  await expect(note(page)).toBeVisible()
  await openView(page, 'Settings')
  await expect(note(page)).toBeHidden()
  // Its shortcuts wait too.
  await page.keyboard.press('Enter')
  await page.keyboard.press('o')
  await openView(page, 'Today')
  await expect(note(page)).toBeVisible()
  await note(page).getByRole('button', { name: 'Done' }).click()

  const answer = quiz(page).getByRole('textbox', { name: 'Focus:' })
  await answer.fill('snack')
  await openView(page, 'Settings')
  await expect(quiz(page)).toBeHidden()
  await page.keyboard.press('s')
  await openView(page, 'Today')
  await expect(answer).toHaveValue('snack')
  await expect(answer).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]')).toHaveText(['Focus: snack'])
})

test('Option+Q/W leave a waiting note, which pauses the day after five minutes away', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await setUp(page)
  await generateDay(page)
  await page.keyboard.press('Enter')
  await expect(note(page)).toBeVisible()

  await page.keyboard.press('Alt+KeyW')
  await expect(note(page)).toBeHidden()
  await page.keyboard.press('Alt+KeyQ')
  await expect(note(page)).toBeVisible()

  // Generating another day meanwhile pauses this one.
  await page.keyboard.press('Alt+KeyW')
  await generateDay(page)
  await expect(check(page)).toBeVisible()
  await page.keyboard.press('Alt+KeyQ')
  await expect(check(page)).toBeHidden()
  await expect(note(page)).toBeHidden()

  // Each explicit restart asks for a fresh calendar check.
  await generateDay(page)
  await check(page).getByRole('button', { name: 'Done' }).click()
  await expect(note(page)).toBeVisible()
  await page.keyboard.press('Alt+KeyW')
  await expect(note(page)).toBeHidden()
  await page.clock.fastForward(5 * 60 * 1000)
  await page.keyboard.press('Alt+KeyQ')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect(note(page)).toBeHidden()
  await generateDay(page)
  await check(page).getByRole('button', { name: 'Done' }).click()
  await expect(note(page)).toBeVisible()
})
