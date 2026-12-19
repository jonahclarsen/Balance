import { expect, test } from '@playwright/test'
import { openView } from '../helpers/navigation'
import { createScreenshotState } from '../../website/capture/seed'

type StoredItem = { text: string; probability: number; alternatives?: { text: string; probability: number }[] }

async function storedItem(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    const item = state.listTemplates.at(-1).items[0]
    return {
      text: item.text,
      probability: item.probability,
      alternatives: item.alternatives?.map(({ text, probability }: { text: string; probability: number }) => ({ text, probability })),
    } as StoredItem
  })
}

test('a list item alternative takes half its appearances, persists, and undoes', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.locator('[data-list-template-text-input]').first().fill('Tidy 5 min')

  await expect(page.locator('.word-cap-count')).toContainText('3 /')
  await page.getByRole('button', { name: 'Add alternative' }).click()
  const alternative = page.getByRole('textbox', { name: 'List item alternative' })
  await expect(alternative).toBeFocused()
  await page.keyboard.type('Tidy 10 min')
  await expect.poll(() => storedItem(page)).toEqual({
    text: 'Tidy 5 min',
    probability: 100,
    alternatives: [{ text: 'Tidy 10 min', probability: 50 }],
  })
  // The wordings are mutually exclusive, so an equally long one adds no expected words.
  await expect(page.locator('.word-cap-count')).toContainText('3 /')

  await page.reload()
  await openView(page, 'Lists')
  await expect(page.getByRole('textbox', { name: 'List item alternative' })).toHaveText('Tidy 10 min')

  await page.getByRole('button', { name: 'Delete alternative' }).click()
  await expect(page.getByRole('textbox', { name: 'List item alternative' })).toHaveCount(0)
  await expect.poll(async () => (await storedItem(page)).alternatives).toBeUndefined()

  await page.keyboard.press('ControlOrMeta+Z')
  await expect(page.getByRole('textbox', { name: 'List item alternative' })).toHaveText('Tidy 10 min')
})

test('Enter in a list alternative adds or splits a wording', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.locator('[data-list-template-text-input]').first().fill('Walk')
  await page.getByRole('button', { name: 'Add alternative' }).click()
  await page.keyboard.type('Run fast')
  const alternatives = page.getByRole('textbox', { name: 'List item alternative' })
  const texts = async () => (await storedItem(page)).alternatives

  await page.keyboard.press('Enter')
  await expect(alternatives).toHaveCount(2)
  await expect(alternatives.nth(1)).toBeFocused()
  await page.keyboard.type('Swim')
  await expect.poll(texts).toEqual([{ text: 'Run fast', probability: 30 }, { text: 'Swim', probability: 30 }])

  await alternatives.nth(0).click()
  await page.keyboard.press('End')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(alternatives).toHaveText([/^Run\s?$/, 'fast', 'Swim'])
  await expect(alternatives.nth(1)).toBeFocused()
  expect((await texts())!.map(({ probability }) => probability)).toEqual([25, 25, 25])

  await page.keyboard.press('ControlOrMeta+Z')
  await expect(alternatives).toHaveText(['Run fast', 'Swim'])
})

test('Enter in a day template alternative adds or splits an option', async ({ page }) => {
  const option = (id: string, text: string, probability: number) => ({ id, text, html: text, probability })
  await page.goto('/')
  await page.evaluate(({ state, options }) => {
    state.templates = [{
      ...state.templates[0],
      items: [{ id: 'exercise', startMinutes: null, endMinutes: null, options, children: [] }],
    }]
    localStorage.clear()
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, {
    state: createScreenshotState('2026-10-14') as any,
    options: [option('walk', 'Walk', 50), option('run', 'Run fast', 30), option('swim', 'Swim', 20)],
  })
  await page.reload()
  await openView(page, 'Days')

  const rows = page.locator('[data-template-item-id]')
  const options = page.locator('[data-template-option-text-input]')
  await options.nth(1).click()
  await page.keyboard.press('End')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(options).toHaveText(['Walk', /^Run\s?$/, 'fast', 'Swim'])
  await expect(rows).toHaveCount(1)
  await expect(options.nth(2)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(options).toHaveText(['Walk', 'Run fast', 'Swim'])

  await options.nth(2).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(options).toHaveCount(4)
  await expect(options.nth(3)).toBeFocused()
  await page.keyboard.type('Cycle')
  await expect(options).toHaveText(['Walk', 'Run fast', 'Swim', 'Cycle'])
  await expect(rows).toHaveCount(1)

  // The first option still starts a new item.
  await options.nth(0).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(2)
})

for (const themeId of ['windowsxp', 'graphite']) {
  test(`${themeId} keeps a wording's share, typical time, and controls apart on a phone`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/')
    await page.evaluate(({ state, themeId }) => {
      const item = (id: string, text: string) => ({ id, text, html: text, probability: 100, alternatives: [], children: [] })
      state.listTemplates = [{
        ...state.listTemplates[0],
        id: 'timed',
        items: [
          item('first', 'Make tea'),
          {
            ...item('second', 'Tidy the desk'),
            alternatives: [{ id: 'other', text: 'Tidy the kitchen', html: 'Tidy the kitchen', probability: 50 }],
          },
        ],
      }]
      state.lists = [1, 2, 3, 4].map((day) => {
        const row = (sourceId: string, doneAt: number) => ({
          id: `${sourceId}.run${day}`, text: sourceId, html: sourceId, done: true, doneAt, startMinutes: null, endMinutes: null, children: [],
        })
        return {
          id: `run-${day}`, date: `2026-09-0${day}`, listTemplateId: 'timed', createdAt: `2026-09-0${day}T08:00:00.000Z`,
          items: [row('first', 60), row(day % 2 ? 'second' : 'other', 60 + 12 * 60)],
        }
      })
      localStorage.clear()
      localStorage.setItem('balance.appState.v1', JSON.stringify(state))
      localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({ version: 1, themeId, colorScheme: 'light' }))
    }, { state: createScreenshotState('2026-10-14') as any, themeId })
    await page.reload()
    await openView(page, 'Lists')

    const row = page.locator('[data-list-template-item-id="second"] .option-row').first()
    await expect(row.locator('.wording-share')).toBeVisible()
    await expect(row.locator('.typical-duration')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('list.png') })
    const overlaps = await row.evaluate((el) => {
      const boxes = [...el.querySelectorAll(':scope > :not(.wording-stats), .wording-stats > *')].map((child) => ({ name: child.className, rect: child.getBoundingClientRect() }))
      return boxes.flatMap((a, index) => boxes.slice(index + 1)
        .filter((b) => Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 0.5
          && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 0.5)
        .map((b) => `${a.name} / ${b.name}`))
    })
    expect(overlaps).toEqual([])
    const slider = (await row.locator('.probability-slider').boundingBox())!
    const addAlternative = (await row.getByRole('button', { name: 'Add alternative' }).boundingBox())!
    expect(addAlternative.y).toBeLessThan(slider.y + slider.height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}
