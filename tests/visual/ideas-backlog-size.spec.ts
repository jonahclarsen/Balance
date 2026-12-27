import { expect, test, type Page } from '@playwright/test'
import { openView, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

const TOTAL = 2_000
const pane = (page: Page) => page.locator('.idea-group-pane[data-idea-pane="backlog"]')
const rows = (page: Page) => pane(page).locator('[data-plan-text-input]')
const row = (page: Page, text: string) => rows(page).filter({ hasText: new RegExp(`^${text}$`) })

// About 20,000 words, as flat ideas or as the subtasks of one idea.
async function openLargeBacklog(page: Page, nested: boolean) {
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await page.evaluate(async ({ total, nested }) => {
    const storePath = '/src/lib/store.ts'
    const plannerPath = '/src/lib/planner.ts'
    const { plannerStore } = await import(/* @vite-ignore */ storePath) as typeof import('../../src/lib/store')
    const { createPlanItem } = await import(/* @vite-ignore */ plannerPath) as typeof import('../../src/lib/planner')
    const items = Array.from({ length: total }, (_, index) =>
      createPlanItem(`Idea ${index + 1} with a few more words to fill the line`))
    plannerStore.importIdeas(nested ? [{ ...createPlanItem('Parent idea'), children: items }] : items, 'backlog')
  }, { total: TOTAL, nested })
  await openView(page, 'Ideas')
  await page.locator('.idea-group-card[data-idea-group="backlog"]').click()
  await expect(row(page, 'Idea 1 with a few more words to fill the line')).toBeInViewport()
}

const scrollTo = (page: Page, fraction: number) => page.evaluate((fraction) => {
  const scroller = ['.idea-group-scroll', '.workspace']
    .map((selector) => document.querySelector<HTMLElement>(selector)!)
    .find((element) => element.scrollHeight > element.clientHeight + 1) ?? document.scrollingElement!
  scroller.scrollTop = scroller.scrollHeight * fraction
}, fraction)

for (const nested of [false, true]) {
  test(`a large Backlog of ${nested ? 'subtasks' : 'ideas'} mounts only nearby rows`, async ({ page }) => {
    await openLargeBacklog(page, nested)
    expect(await rows(page).count()).toBeLessThan(80)

    // Scrolling fills the viewport with rows wherever it lands.
    for (const fraction of [0.5, 0.2, 1]) {
      await scrollTo(page, fraction)
      await expect.poll(() => rows(page).evaluateAll((editors) => editors.filter((editor) => {
        const { top, bottom } = editor.getBoundingClientRect()
        return bottom > 0 && top < innerHeight
      }).length)).toBeGreaterThan(5)
      expect(await rows(page).count()).toBeLessThan(80)
    }
    await expect(async () => {
      await scrollTo(page, 1)
      await expect(row(page, `Idea ${TOTAL} with a few more words to fill the line`)).toBeInViewport({ timeout: 500 })
    }).toPass()
  })

  test(`a large Backlog of ${nested ? 'subtasks' : 'ideas'} edits rows far down the list`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'Uses the desktop keyboard')
    await openLargeBacklog(page, nested)
    await expect(async () => {
      await scrollTo(page, 1)
      await expect(row(page, `Idea ${TOTAL} with a few more words to fill the line`)).toBeInViewport({ timeout: 500 })
    }).toPass()

    const last = row(page, `Idea ${TOTAL} with a few more words to fill the line`)
    await last.click()
    // The row can wrap, so End would stop at the end of its first line.
    await last.evaluate((editor) => getSelection()!.collapse(editor, editor.childNodes.length))
    await page.keyboard.press('Enter')
    await page.keyboard.type('Added at the end')
    await expect(row(page, 'Added at the end')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(row(page, `Idea ${TOTAL - 1} with a few more words to fill the line`)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(row(page, `Idea ${TOTAL - 1} with a few more words to fill the line`)).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(row(page, `Idea ${TOTAL - 1} with a few more words to fill the line`)).toBeFocused()

    // The row being edited stays mounted while it is scrolled away.
    await scrollTo(page, 0)
    await expect(row(page, 'Idea 1 with a few more words to fill the line')).toBeInViewport()
    await expect(row(page, `Idea ${TOTAL - 1} with a few more words to fill the line`)).toBeFocused()
  })

  test(`Find reaches rows that aren't mounted in a large Backlog of ${nested ? 'subtasks' : 'ideas'}, and stays on its result`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'Uses the desktop keyboard')
    await openLargeBacklog(page, nested)
    const middle = row(page, 'Idea 1000 with a few more words to fill the line')
    await expect(middle).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+f')
    await page.getByRole('textbox', { name: 'Find text' }).fill('Idea 1000 with')
    await expect(page.getByRole('search').getByRole('status')).toHaveText('1/1')
    await expect(middle).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect.poll(() => rows(page).count()).toBeLessThan(80)
    await expect(middle).toBeInViewport()
  })
}
