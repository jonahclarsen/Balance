import { expect, test, type Page } from '@playwright/test'
import { generateDay, openNoteList, openView, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

test.use({ timezoneId: 'America/Vancouver' })

// 11 a.m. in Vancouver, well clear of the 5 a.m. day boundary.
const NOW = new Date('2026-10-08T18:00:00Z')

function stored(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!))
}

test('a resurfacing note blocks day generation until it is read', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('textbox', { name: 'Note title' }).fill('Remember why')
  const body = page.locator('.note-document [contenteditable="true"]').first()
  await body.click()
  await page.keyboard.type('Slow down.')
  await page.getByRole('button', { name: 'Resurface', exact: true }).click()
  const choices = page.getByRole('group', { name: 'Resurface every' })
  await expect(choices.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true')
  await choices.getByRole('button', { name: '≈2 wk' }).click()
  await expect(choices.getByRole('button', { name: '≈2 wk' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('textbox', { name: 'Resurface reason' }).fill('You keep rushing again.')
  await page.getByRole('button', { name: 'Resurface ≈2 wk' }).click()
  await expect(choices).toBeHidden()

  await openNoteList(page)
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('textbox', { name: 'Note title' }).fill('Never again')
  await openNoteList(page)
  const list = page.locator('.notes-list')
  await expect(list.getByText('Never again')).toBeVisible()
  await page.getByRole('button', { name: 'Only notes that resurface' }).click()
  await expect(list.getByText('Never again')).toBeHidden()
  await expect(list.getByText('Remember why')).toBeVisible()
  await expect.poll(async () => (await stored(page)).noteResurfacing.map(({ days, last }: { days: number; last: string }) => ({ days, last })))
    .toEqual([{ days: 14, last: '2026-10-08' }])

  // Pretend it was set up three weeks ago, past the longest jittered wait.
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    state.noteResurfacing[0] = { ...state.noteResurfacing[0], last: '2026-09-17', next: '2026-10-01' }
    const note = state.notes.find((candidate: { title: string }) => candidate.title === 'Remember why')
    note.items[0].html = 'Slow down. <a href="https://example.com/why">Why</a>'
    for (let index = 1; index <= 100; index++) {
      note.items.push({ ...note.items[0], id: `reminder-line-${index}`, html: `Reminder line ${index}.` })
    }
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await generateDay(page)
  const dialog = page.getByRole('dialog', { name: 'Remember why' })
  await expect(dialog).toContainText('You keep rushing again.')
  await expect(dialog).toContainText('Slow down.')
  await expect(dialog.getByRole('button', { name: /≈|Never/ })).toHaveCount(0)
  const done = dialog.getByRole('button', { name: 'Done' })
  const openNote = dialog.getByRole('button', { name: 'Open note' })
  const lastLine = dialog.getByText('Reminder line 100.', { exact: true })
  await expect(lastLine).not.toBeInViewport()
  await expect(done).toBeInViewport({ ratio: 1 })
  await expect(openNote).toBeInViewport({ ratio: 1 })
  await lastLine.scrollIntoViewIfNeeded()
  await expect(lastLine).toBeInViewport()
  await expect(done).toBeInViewport({ ratio: 1 })
  await expect(openNote).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => {
    window.open = ((url: string) => { (window as unknown as { openedURL: string }).openedURL = url; return null }) as typeof window.open
  })
  await dialog.getByRole('link', { name: 'Why' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { openedURL?: string }).openedURL)).toBe('https://example.com/why')
  await page.evaluate(() => { (window as unknown as { openedURL?: string }).openedURL = undefined })
  await page.keyboard.press('Alt+g')
  await expect.poll(() => page.evaluate(() => (window as unknown as { openedURL?: string }).openedURL)).toBe('https://example.com/why')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('o')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Remember why')
  const [record] = (await stored(page)).noteResurfacing
  expect(record).toMatchObject({ days: 14, last: '2026-10-08', reason: 'You keep rushing again.' })
  expect(record.next >= '2026-10-20' && record.next <= '2026-10-24').toBe(true)

  // Already shown today, so generating carries straight on.
  await generateDay(page)
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect(dialog).toBeHidden()
})

test('C copies a resurfaced note to a new note and opens the copy', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('textbox', { name: 'Note title' }).fill('Weekly review')
  await page.locator('.note-document [contenteditable="true"]').first().click()
  await page.keyboard.type('What went well?')
  await expect.poll(async () => (await stored(page)).notes[0]?.items[0]?.text).toBe('What went well?')

  // Due since last week, with no reason, so the note shows straight away.
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    state.noteResurfacing = [{ id: state.notes[0].id, days: 7, last: '2026-09-24', next: '2026-10-01' }]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  const original = (await stored(page)).notes[0]
  await generateDay(page)
  const dialog = page.getByRole('dialog', { name: 'Weekly review' })
  await expect(dialog).toContainText('What went well?')
  await expect(dialog.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-keyshortcuts', 'Enter')
  await expect(dialog.getByRole('button', { name: 'Copy to new note' })).toHaveAttribute('aria-keyshortcuts', 'C')
  await page.keyboard.press('c')
  await expect(dialog).toBeHidden()

  const title = page.getByRole('textbox', { name: 'Note title' })
  await expect(title).toHaveValue('Weekly review')
  await title.fill('This week')
  await expect.poll(async () => (await stored(page)).notes.length).toBe(2)
  const state = await stored(page)
  const copy = state.notes.find(({ id }: { id: string }) => id !== original.id)
  await expect.poll(async () => (await stored(page)).notes.find(({ id }: { id: string }) => id === copy.id).title).toBe('This week')
  expect(copy.items.map(({ text }: { text: string }) => text)).toEqual(['What went well?'])
  expect(copy.items[0].id).not.toBe(original.items[0].id)
  expect(state.notes.find(({ id }: { id: string }) => id === original.id).title).toBe('Weekly review')
  // Only the original keeps resurfacing, rescheduled as if read.
  expect(state.noteResurfacing).toHaveLength(1)
  expect(state.noteResurfacing[0]).toMatchObject({ id: original.id, last: '2026-10-08' })
})
