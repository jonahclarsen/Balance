import { expect, test, type Page } from '@playwright/test'
import { openView } from '../helpers/navigation'

async function add(page: Page, title: string) {
  await page.getByRole('textbox', { name: 'New project name' }).fill(title)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
}

async function openSort(page: Page) {
  await page.getByRole('button', { name: 'Pick', exact: true }).click()
  await page.getByRole('dialog', { name: 'Pick projects', exact: true }).getByRole('button', { name: 'Sort', exact: true }).click()
  await expect(page.getByLabel('Project sort tabletop')).toHaveAttribute('aria-busy', 'false')
}

// Unsorted slips wait in one pile at the left of the table; hover finds the
// paper itself, so the drag grabs a real slip rather than empty table.
async function findPile(page: Page) {
  const box = (await page.getByLabel('Project sort tabletop').boundingBox())!
  for (let x = box.x + 10; x < box.x + box.width / 2; x += 10) {
    const p = { x, y: box.y + box.height * 0.55 }
    await page.mouse.move(p.x, p.y)
    if (await page.evaluate(() => document.documentElement.classList.contains('sort-slip-over'))) return p
  }
  throw new Error('pile not found')
}

async function topSlip(page: Page) {
  return page.getByLabel('Project sort tabletop').evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('balance.appState.v1') ?? '{}')
    const sort = raw.projectSortLayouts?.find((s: { savedAt?: string }) => !s.savedAt)
    return sort?.slips
      .filter((s: { position?: unknown }) => s.position)
      .map((s: { position: { x: number; y: number } }) => s.position)
  })
}

test('slips arrive cut, drag one at a time, undo and start over restore the table', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await add(page, 'Synthetic orchard')
  await add(page, 'Paper cranes')
  await openSort(page)
  await expect(page.getByRole('list', { name: 'Project slips' }).getByRole('listitem')).toHaveCount(2)
  const save = page.getByRole('button', { name: 'Save to history', exact: true })
  await expect(save).toBeEnabled()
  const startOver = page.getByRole('button', { name: 'Start over' })
  await expect(startOver).toBeDisabled()
  const box = (await page.getByLabel('Project sort tabletop').boundingBox())!
  const from = await findPile(page)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.85, { steps: 10 })
  await expect(page.locator('html')).toHaveClass(/sort-slip-held/)
  await page.mouse.up()
  await expect(startOver).toBeEnabled()
  await expect.poll(async () => (await topSlip(page))?.length).toBe(1)
  const placed = (await topSlip(page))![0]
  expect(placed.y).toBeGreaterThan(0.6)
  await page.keyboard.press('Control+z')
  await expect(startOver).toBeDisabled()
  await page.keyboard.press('Control+Shift+z')
  await expect(startOver).toBeEnabled()
  await startOver.click()
  await expect(startOver).toBeDisabled()
  await page.getByRole('region', { name: 'Project sort' }).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(startOver).toBeEnabled()
})

test('a finger drags a slip on a phone without the page taking the touch', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Touch drags need the phone project')
  await page.goto('/')
  await openView(page, 'Projects')
  await add(page, 'Synthetic orchard')
  await openSort(page)
  const box = (await page.getByLabel('Project sort tabletop').boundingBox())!
  const from = await findPile(page)
  const to = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.85 }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
  for (let i = 1; i <= 10; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }],
    })
  await expect(page.locator('html')).toHaveClass(/sort-slip-held/)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(async () => (await topSlip(page))?.length).toBe(1)
  expect((await topSlip(page))![0].y).toBeGreaterThan(0.6)
})

test('IMAX widens the table to the whole window and a slip still drags', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'The phone layout already uses the full workspace and has no IMAX control')
  await page.goto('/')
  await openView(page, 'Projects')
  await add(page, 'Synthetic studio')
  await openSort(page)
  const canvas = page.getByLabel('Project sort tabletop')
  const narrow = (await canvas.boundingBox())!.width
  await page.getByRole('button', { name: 'Enter IMAX mode' }).click()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(narrow + 100)
  const from = await findPile(page)
  const box = (await canvas.boundingBox())!
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await topSlip(page))?.[0]?.x).toBeGreaterThan(0.6)
  await page.getByRole('button', { name: 'Exit IMAX mode' }).click()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(narrow + 2)
})

test('a new title joins the table, and history reopens a frozen snapshot', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await add(page, 'Synthetic studio')
  await openSort(page)
  const canvas = page.getByLabel('Project sort tabletop')
  await canvas.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: 'Start over' })).toBeEnabled()
  await page.getByRole('button', { name: 'Back to Projects' }).click()
  await add(page, 'A long synthetic project title that wraps over several handwritten lines')
  await openSort(page)
  await expect(page.getByRole('list', { name: 'Project slips' }).getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: 'Save to history', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Saved tabletop' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to Projects' }).click()
  await add(page, 'After saving')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const link = page.locator('a.history-sort-link')
  await expect(link).toHaveCount(1)
  expect(await link.evaluate((el) => getComputedStyle(el, '::after').backgroundImage)).toContain(
    'data:image/jpeg;base64,',
  )
  await link.click()
  await expect(page.getByRole('heading', { name: 'Saved tabletop' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Project slips' }).getByRole('listitem')).toHaveCount(2)
})

async function tableLabels(page: Page) {
  return page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('balance.appState.v1') ?? '{}')
    return raw.projectSortLayouts?.find((s: { savedAt?: string }) => !s.savedAt)?.labels ?? []
  }) as Promise<{ text: string; position: { x: number; y: number } }[]>
}

test('clicking the table writes text that can be moved, edited and removed', async ({ page }) => {
  await page.goto('/')
  await openView(page, 'Projects')
  await add(page, 'Synthetic studio')
  await openSort(page)
  const box = (await page.getByLabel('Project sort tabletop').boundingBox())!
  const spot = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.6 }
  const field = page.getByRole('textbox', { name: 'Table text' })
  // A box left empty disappears when it closes.
  await page.mouse.click(spot.x, spot.y)
  await expect(field).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)
  expect(await tableLabels(page)).toEqual([])
  await page.mouse.click(spot.x, spot.y)
  await expect(field).toBeFocused()
  await page.keyboard.type('Spring priorities')
  // Clicking bare table closes the text box without starting another.
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.85)
  await expect(field).toHaveCount(0)
  await expect.poll(async () => (await tableLabels(page)).map((l) => l.text)).toEqual(['Spring priorities'])
  const before = (await tableLabels(page))[0].position

  await page.mouse.move(spot.x + 20, spot.y)
  await expect(page.locator('html')).toHaveClass(/sort-slip-over/)
  await page.mouse.down()
  await page.mouse.move(spot.x - 100, spot.y + 60, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await tableLabels(page))[0].position.x).toBeLessThan(before.x - 0.02)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await tableLabels(page))[0].position.x).toBeCloseTo(before.x, 5)

  await page.reload()
  await openView(page, 'Projects')
  await openSort(page)
  await expect(page.getByRole('list', { name: 'Table text' })).toContainText('Spring priorities')
  await page.mouse.click(spot.x + 20, spot.y)
  await expect(field).toHaveValue('Spring priorities')
  await field.fill('')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await tableLabels(page)).length).toBe(0)
})

test('Wii Sports leaves room for the complete Projects search shortcut', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({ version: 1, themeId: 'wiisports' }))
  })
  await page.goto('/')
  await openView(page, 'Projects')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'wiisports')
  const field = page.getByRole('searchbox', { name: 'Search projects' })
  await expect.poll(() => field.evaluate(async node => {
    await document.fonts.ready
    const input = node as HTMLInputElement
    const style = getComputedStyle(input)
    const placeholder = getComputedStyle(input, '::placeholder')
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = placeholder.font || style.font
    const remaining = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    return remaining >= ctx.measureText(input.placeholder).width + 12
  })).toBe(true)
})

test('saved sorts from the original version still open from Project History', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const plannerPath = '/src/lib/planner.ts'
    const { createInitialState } = await import(/* @vite-ignore */ plannerPath)
    const date = '2026-11-20T12:00:00.000Z'
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      ...createInitialState(),
      projectSorts: [{
        id: 'legacy-tabletop',
        startedAt: date,
        saved: true,
        titles: [{ id: 'project-garden', name: 'Synthetic garden' }],
        slips: [{ id: 'project-garden', rows: [[1, 10, 84], [1, 11, 84]], center: { x: 45, y: 11 }, place: { x: 0.5, y: 0.55 } }],
        cuts: [],
        preview: 'data:image/webp;base64,c3ludGhldGlj',
      }],
      projectHistoryNotes: [{
        id: 'project-history-backstory',
        items: [{ id: 'legacy-link', kind: 'paragraph', text: 'Old tabletop', html: '<a href="balance://project-sort/legacy-tabletop">Old tabletop</a>', children: [] }],
        createdAt: date,
        updatedAt: date,
      }],
    }))
  })
  await page.reload()
  await openView(page, 'Projects')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const link = page.locator('a.history-sort-link').filter({ hasText: 'Old tabletop' })
  await link.click()
  await expect(page.getByRole('heading', { name: 'Saved tabletop' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Project slips' })).toContainText('Synthetic garden')
})
