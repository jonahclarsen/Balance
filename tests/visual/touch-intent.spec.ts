import { devices, expect, test, type CDPSession, type Locator, type Page } from '@playwright/test'
import { openView } from '../helpers/navigation'

// Chromium's touch input decides between scrolling and dragging here, so the
// phone is emulated whatever the project.
const { defaultBrowserType: _browser, ...phone } = devices['Pixel 7']
test.use(phone)

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'One emulated phone is enough')
  await page.goto('/')
  await page.evaluate(() => {
    const now = new Date().toISOString()
    const names = Array.from({ length: 30 }, (_, index) => `Row ${index + 1}`)
    localStorage.clear()
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      schemaVersion: 1,
      deviceId: 'touch-intent-test',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: now.slice(0, 10),
      templates: [{
        id: 'day_template', name: 'Day', createdAt: now, updatedAt: now,
        items: names.map((text, index) => ({
          id: `day_${index}`, startMinutes: 480 + index * 15, endMinutes: 495 + index * 15, children: [],
          options: [{ id: `day_option_${index}`, text, html: text, probability: 50 }],
        })),
      }],
      plans: [],
      listTemplates: [{
        id: 'list_template', name: 'List', maxExpectedWords: 1000,
        items: names.map((text, index) => ({ id: `list_${index}`, text, html: text, probability: 50, children: [] })),
      }],
      lists: [], metrics: [], metricEntries: [], operations: [],
    }))
  })
  await page.reload()
})

async function centre(locator: Locator) {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width }
}

type Point = { x: number; y: number }
const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', point?: Point) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] })

async function swipe(cdp: CDPSession, from: Point, dx: number, dy: number) {
  await touch(cdp, 'touchStart', from)
  for (let step = 1; step <= 10; step += 1) {
    await touch(cdp, 'touchMove', { x: from.x + (dx * step) / 10, y: from.y + (dy * step) / 10 })
  }
  await touch(cdp, 'touchEnd')
}

// Every scroll position on the page, whichever element does the scrolling.
const scrolled = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('*')].reduce((sum, element) => sum + element.scrollTop, 0))

const settle = (page: Page) => page.waitForTimeout(200)

for (const { view, rows, label } of [
  { view: 'Lists', rows: '[data-list-template-item-id]', label: 'Appearance probability' },
  { view: 'Days', rows: '[data-template-item-id]', label: 'Probability' },
]) {
  test(`${view}: swiping up from a row's controls scrolls without changing anything`, async ({ page }) => {
    await openView(page, view)
    const row = page.locator(rows).nth(5)
    const slider = row.getByLabel(label, { exact: true })
    await expect(slider).toHaveValue('50')
    const cdp = await page.context().newCDPSession(page)
    const order = () => page.locator(rows).evaluateAll((elements) => elements.map((element) => element.textContent))
    const before = await order()

    const controls = [slider, row.locator('.drag-handle')]
    if (view === 'Days') controls.push(row.locator('.time-part').first())
    for (const control of controls) {
      await control.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await settle(page)
      const start = await scrolled(page)
      const from = await centre(control)
      // Start off the thumb, where a press used to jump the value.
      await swipe(cdp, control === slider ? { x: from.x + from.width * 0.3, y: from.y } : from, 4, -180)
      await expect.poll(() => scrolled(page)).toBeGreaterThan(start + 80)
      await expect(slider).toHaveValue('50')
      expect(await order()).toEqual(before)
    }
  })

  test(`${view}: a finger slides the probability from where it was, and a tap sets it`, async ({ page }) => {
    await openView(page, view)
    const slider = page.locator(rows).nth(5).getByLabel(label, { exact: true })
    await slider.evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await settle(page)
    const cdp = await page.context().newCDPSession(page)
    const start = await scrolled(page)
    const from = await centre(slider)

    // Landing well to the right of the thumb must not jump it there first.
    await swipe(cdp, { x: from.x + from.width * 0.4, y: from.y }, -(8 + from.width * 0.2), 0)
    await expect(slider).toHaveValue('30')
    expect(await scrolled(page)).toBe(start)

    await page.touchscreen.tap(from.x + from.width * 0.3, from.y)
    await expect(slider).toHaveValue('80')
  })
}

test('holding a handle picks the row up and keeps the page still', async ({ page }) => {
  await openView(page, 'Lists')
  const rows = page.locator('[data-list-template-item-id]')
  const handle = rows.nth(5).locator('.drag-handle')
  await handle.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await settle(page)
  const start = await scrolled(page)
  const from = await centre(handle)
  const target = (await rows.nth(8).boundingBox())!
  const cdp = await page.context().newCDPSession(page)

  await touch(cdp, 'touchStart', from)
  await expect(handle).toHaveClass(/dragging/)
  const drop = target.y + target.height * 0.9
  for (let step = 1; step <= 8; step += 1) {
    await touch(cdp, 'touchMove', { x: from.x, y: from.y + ((drop - from.y) * step) / 8 })
  }
  await expect(rows.nth(8)).toHaveClass(/drop-after/)
  await touch(cdp, 'touchEnd')

  await expect(rows.nth(8)).toHaveAttribute('data-list-template-item-id', 'list_5')
  expect(await scrolled(page)).toBe(start)
})

test('holding a time pill drags the time', async ({ page }) => {
  await openView(page, 'Days')
  const time = page.locator('[data-template-item-id]').nth(5).locator('.time-part').first()
  await time.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await settle(page)
  const start = await scrolled(page)
  const label = await time.textContent()
  const from = await centre(time)
  const cdp = await page.context().newCDPSession(page)
  await touch(cdp, 'touchStart', from)
  await page.waitForTimeout(350)
  for (let step = 1; step <= 6; step += 1) await touch(cdp, 'touchMove', { x: from.x, y: from.y - step * 10 })
  await touch(cdp, 'touchEnd')
  await expect(time).not.toHaveText(label!)
  expect(await scrolled(page)).toBe(start)
})

test('a touch that stops a scroll leaves the slider alone', async ({ page }) => {
  await openView(page, 'Lists')
  const slider = page.locator('[data-list-template-item-id]').nth(5).getByLabel('Appearance probability')
  await slider.evaluate((element) => {
    element.scrollIntoView({ block: 'center' })
    const box = element.getBoundingClientRect()
    const at = { bubbles: true, isPrimary: true, pointerType: 'touch', pointerId: 5, clientX: box.right - 4, clientY: box.y + box.height / 2 }
    // The scroll event reaches the page first; the finger lands just after it.
    document.dispatchEvent(new Event('scroll'))
    element.dispatchEvent(new PointerEvent('pointerdown', at))
    element.dispatchEvent(new PointerEvent('pointerup', at))
  })
  await expect(slider).toHaveValue('50')
})
