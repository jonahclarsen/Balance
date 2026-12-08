import { expect, test, type Locator, type Page } from '@playwright/test'
import { todayISO } from '../../src/lib/planner'
import { generateDay, hidePrimaryNavigation, openView, primaryNavigation, showPrimaryNavigation, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

const playwrightOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? '5123'}`
const transparent = 'rgba(0, 0, 0, 0)'

test.beforeEach(async ({ page }) => {
  // These interaction fixtures assume a morning plan. Default time insertion
  // deliberately follows the current time later in the day.
  await page.clock.setFixedTime(new Date(`${todayISO()}T08:00:00`))
})

async function selectDeviceThemeForTest(page: Page, themeId: string) {
  await page.evaluate((selectedThemeId) => localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
    version: 1,
    themeId: selectedThemeId,
    randomThemeStartDate: '',
    doneTintColor: '',
    checkboxColor: '',
  })), themeId)
}

async function expectDayRail(
  locator: Locator,
  direction: 'before' | 'current' | 'after',
  mobile: boolean,
) {
  if (mobile) {
    await expect(locator).toHaveCSS('border-right-width', '0px')
    await expect(locator).toHaveCSS('border-left-width', '0px')
    if (direction === 'current') {
      await expect(locator).toHaveCSS('box-shadow', 'none')
    } else {
      await expect(locator).toHaveCSS(
        'box-shadow',
        new RegExp(`${direction === 'before' ? '-6px' : '6px'} 0px 0px 0px inset$`),
      )
    }
    return
  }

  if (direction === 'before') {
    await expect(locator).not.toHaveCSS('border-right-color', transparent)
    await expect(locator).toHaveCSS('border-left-color', transparent)
  } else if (direction === 'after') {
    await expect(locator).toHaveCSS('border-right-color', transparent)
    await expect(locator).not.toHaveCSS('border-left-color', transparent)
  } else {
    await expect(locator).toHaveCSS('border-right-color', transparent)
    await expect(locator).toHaveCSS('border-left-color', transparent)
  }
}

test('the entire app is 10% larger by default without overflowing its viewport', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const contentShell = page.locator('.content-shell')
  await expect.poll(() => contentShell.evaluate((element) => element.currentCSSZoom)).toBeCloseTo(1.1, 5)

  const contentBounds = await contentShell.boundingBox()
  expect(contentBounds).not.toBeNull()
  expect(contentBounds!.x).toBeGreaterThanOrEqual(0)
  expect(contentBounds!.x + contentBounds!.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
  if (testInfo.project.name === 'desktop') {
    expect(contentBounds!.y + contentBounds!.height).toBeCloseTo(await page.evaluate(() => innerHeight), 0)
  }
})

test('day rail points toward today and disappears on today', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }
  const primaryPane = page.getByRole('region', { name: 'Daily plan' })
  await expect(page.locator('.day-pane')).toHaveCount(1)
  const todayDate = await primaryPane.locator('.date-input').inputValue()
  const mobile = testInfo.project.name === 'mobile'
  await expect(page.locator('.workspace')).toHaveClass(/current-day-workspace/)
  await expectDayRail(page.locator('.workspace'), 'current', mobile)
  await expect(primaryPane).toHaveClass(/current-day-pane/)
  await expect(primaryPane).toHaveAttribute('aria-current', 'date')
  await expect(page.locator('.current-day-indicator')).toHaveCount(0)

  await primaryPane.locator('.date-input').fill(addDays(todayDate, -1))
  await expect(page.locator('.workspace')).toHaveClass(/before-current-day-workspace/)
  await expectDayRail(page.locator('.workspace'), 'before', mobile)

  await primaryPane.locator('.date-input').fill(addDays(todayDate, 1))
  await expect(page.locator('.workspace')).toHaveClass(/after-current-day-workspace/)
  await expectDayRail(page.locator('.workspace'), 'after', mobile)

  await primaryPane.locator('.date-input').fill(todayDate)
  await expect(page.locator('.workspace')).toHaveClass(/current-day-workspace/)
  await expectDayRail(page.locator('.workspace'), 'current', mobile)
  await expect(primaryPane).toHaveClass(/current-day-pane/)
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-directional-day-rails.png`,
    fullPage: false,
  })
})

test('a Random day keeps its recorded theme after the 5am rollover', async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date('2026-08-18T04:59:00') })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.evaluate(() => localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
    version: 1,
    themeId: 'random',
    randomThemeStartDate: '',
    doneTintColor: '',
    checkboxColor: '',
  })))
  await page.reload()

  const workspace = page.locator('.workspace')
  const primaryPane = page.getByRole('region', { name: 'Daily plan' })
  await expect(primaryPane.locator('.date-input')).toHaveValue('2026-08-17')
  await expect(workspace).toHaveClass(/current-day-workspace/)
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') ?? 'null')
    return state?.preferences?.['dayTheme/2026-08-17']
  })).toBe('earth')
  const initialTheme = await page.locator('html').getAttribute('data-theme')
  expect(initialTheme).toBe('earth')

  await page.clock.runFor(60_001)

  await expect(workspace).toHaveClass(/before-current-day-workspace/)
  await expectDayRail(workspace, 'before', testInfo.project.name === 'mobile')
  await expect(page.locator('.sidebar-footer button.primary')).toContainText('Generate day')
  await expect(page.locator('html')).toHaveAttribute('data-theme', initialTheme!)
})

test('Random is deterministic for the date across launches', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-18T10:00:00') })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.evaluate(() => localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
    version: 1,
    themeId: 'random',
    randomThemeStartDate: '',
    doneTintColor: '',
    checkboxColor: '',
  })))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
})

test('a synced historical theme temporarily overrides this device theme', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-18T10:00:00') })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) ?? 'null')
    state.preferences['dayTheme/2026-08-17'] = 'pink'
    localStorage.setItem(key, JSON.stringify(state))
  })
  await selectDeviceThemeForTest(page, 'graphite')
  await page.reload()

  const dateInput = page.getByRole('region', { name: 'Daily plan' }).locator('.date-input')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'graphite')
  await dateInput.fill('2026-08-17')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'pink')

  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Settings')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'graphite')
  await page.getByRole('group', { name: 'Color theme' }).getByRole('button', {
    name: 'Orange Clear orange and light apricot',
  }).click()
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Today')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'pink')
  await dateInput.fill('2026-08-18')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'orange')
})

test('appearance can follow the system or stay light or dark on this device', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await selectDeviceThemeForTest(page, 'graphite')
  await page.reload()

  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-color-scheme', 'dark')
  await expect(root).toHaveCSS('color-scheme', 'dark')

  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Settings')

  const appearanceGroup = page.getByRole('group', { name: 'Appearance' })
  const system = appearanceGroup.getByRole('button', { name: 'System Match this device' })
  const light = appearanceGroup.getByRole('button', { name: 'Light Always use light mode' })
  const dark = appearanceGroup.getByRole('button', { name: 'Dark Always use dark mode' })
  await expect(system).toHaveAttribute('aria-pressed', 'true')

  await light.click()
  await expect(root).toHaveAttribute('data-color-scheme', 'light')
  await expect(root).toHaveCSS('color-scheme', 'light')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.colorScheme
  })).toBe('light')
  await page.reload()
  await expect(root).toHaveAttribute('data-color-scheme', 'light')
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Settings')

  await page.emulateMedia({ colorScheme: 'light' })
  await dark.click()
  await expect(root).toHaveAttribute('data-color-scheme', 'dark')
  await expect(root).toHaveCSS('color-scheme', 'dark')

  await system.click()
  await expect(root).toHaveAttribute('data-color-scheme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-color-scheme', 'dark')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.colorScheme
  })).toBe('system')
})

test('the system appearance can be scheduled for the next day boundary', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-18T04:59:00') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Settings')

  const appearanceGroup = page.getByRole('group', { name: 'Appearance' })
  const systemOption = appearanceGroup.getByRole('button', { name: 'System Match this device' })
  await expect(appearanceGroup.getByRole('button', { name: 'Start tomorrow' })).toHaveCount(0)

  await appearanceGroup.getByRole('button', { name: 'Light Always use light mode' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light')
  await expect(systemOption).toHaveAttribute('aria-pressed', 'false')

  const startTomorrow = appearanceGroup.getByRole('button', { name: 'Start tomorrow' })
  await startTomorrow.click()
  const cancelStart = appearanceGroup.getByRole('button', { name: 'Cancel start' })
  await expect(cancelStart).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return [appearance?.colorScheme, appearance?.systemColorSchemeStartDate]
  })).toEqual(['light', '2026-08-18'])

  await cancelStart.click()
  await expect(startTomorrow).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.systemColorSchemeStartDate
  })).toBe('')
  await startTomorrow.click()
  await expect(cancelStart).toHaveAttribute('aria-pressed', 'true')

  // Crossing the 5 a.m. boundary switches back to following the device.
  await page.clock.setFixedTime(new Date('2026-08-18T05:01:00'))
  await page.clock.runFor(61_000)
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark')
  await expect(systemOption).toHaveAttribute('aria-pressed', 'true')
  await expect(appearanceGroup.getByRole('button', { name: 'Start tomorrow' })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return [appearance?.colorScheme, appearance?.systemColorSchemeStartDate]
  })).toEqual(['system', ''])
})

test('a scheduled system appearance applies on launch after its start day', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-19T09:00:00') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
      version: 1,
      colorScheme: 'light',
      systemColorSchemeStartDate: '2026-08-19',
      themeId: 'graphite',
      randomThemeStartDate: '',
      doneTintColor: '',
      checkboxColor: '',
    }))
  })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark')
})

test('random theme can be scheduled for the next day boundary while changing today\'s theme', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-18T04:59:00') })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Settings')

  const themeGroup = page.getByRole('group', { name: 'Color theme' })
  const randomTheme = themeGroup.getByRole('button', {
    name: 'Random Different every day',
  })
  const randomThemeCard = randomTheme.locator('..')
  const initialRandomThemeHeight = (await randomThemeCard.boundingBox())!.height
  const graphiteTheme = themeGroup.getByRole('button', {
    name: 'Graphite Charcoal, silver, and clean gray',
  })
  await graphiteTheme.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'graphite')
  await expect(randomTheme).toHaveAttribute('aria-pressed', 'false')

  const startNextDay = themeGroup.getByRole('button', { name: 'Start tomorrow' })
  const randomThemeCardBox = (await randomThemeCard.boundingBox())!
  const startNextDayBox = (await startNextDay.boundingBox())!
  expect(randomThemeCardBox.height).toBe(initialRandomThemeHeight)
  expect(startNextDayBox.x).toBeGreaterThan(randomThemeCardBox.x + randomThemeCardBox.width / 2)
  await startNextDay.click()
  const cancelSchedule = themeGroup.getByRole('button', { name: 'Cancel start' })
  await expect(cancelSchedule).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'graphite')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.randomThemeStartDate
  })).toBe('2026-08-18')

  await cancelSchedule.click()
  await expect(themeGroup.getByRole('button', { name: 'Start tomorrow' })).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.randomThemeStartDate
  })).toBe('')
  await themeGroup.getByRole('button', { name: 'Start tomorrow' }).click()
  await expect(cancelSchedule).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.randomThemeStartDate
  })).toBe('2026-08-18')

  const orangeTheme = themeGroup.getByRole('button', {
    name: 'Orange Clear orange and light apricot',
  })
  await orangeTheme.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'orange')
  await expect(cancelSchedule).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return [appearance?.themeId, appearance?.randomThemeStartDate]
  })).toEqual(['orange', '2026-08-18'])

  await page.clock.runFor(60_001)

  await expect(randomTheme).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'graphite')
  await expect.poll(() => page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return [appearance?.themeId, appearance?.randomThemeStartDate]
  })).toEqual(['random', ''])
})

test('day navigation buttons live in the fixed mobile header', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const primaryPane = page.getByRole('region', { name: 'Daily plan' })
  const mobileHeader = page.getByLabel('Mobile app header')
  const previousDayButton = mobileHeader.getByRole('button', { name: 'Previous day' })
  const nextDayButton = mobileHeader.getByRole('button', { name: 'Next day' })

  if (testInfo.project.name === 'desktop') {
    await expect(previousDayButton).toHaveCount(0)
    await expect(nextDayButton).toHaveCount(0)
    return
  }

  const initialDate = await primaryPane.locator('.date-input').inputValue()
  await expect(mobileHeader).toHaveCSS('position', 'sticky')
  await expect(primaryPane.getByRole('button', { name: 'Previous day' })).toHaveCount(0)
  await expect(primaryPane.getByRole('button', { name: 'Next day' })).toHaveCount(0)
  await expect(previousDayButton).toBeVisible()
  await expect(nextDayButton).toBeVisible()
  await nextDayButton.click()
  await expect(primaryPane.locator('.date-input')).toHaveValue(addDays(initialDate, 1))
  await previousDayButton.click()
  await expect(primaryPane.locator('.date-input')).toHaveValue(initialDate)
})

test('sidebar has no standalone hide control', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const sidebar = page.getByRole('complementary')
  await expect(page.getByRole('button', { name: 'Hide sidebar', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show sidebar', exact: true })).toHaveCount(0)

  if (testInfo.project.name === 'mobile') return

  await expect(sidebar).toBeVisible()
  const templateSelectBox = await sidebar.getByRole('combobox').boundingBox()
  const generateButtonBox = await sidebar.getByRole('button', { name: 'Generate day' }).boundingBox()
  expect(templateSelectBox).not.toBeNull()
  expect(generateButtonBox).not.toBeNull()
  expect(Math.abs((templateSelectBox?.x ?? 0) - (generateButtonBox?.x ?? 0))).toBeLessThan(1)
  expect(Math.abs((templateSelectBox?.width ?? 0) - (generateButtonBox?.width ?? 0))).toBeLessThan(1)
})

test('macOS window dragging is limited to the top strip without covering sticky controls', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'macOS desktop titlebar behavior')
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const workspace = page.locator('.workspace')
  await expect(workspace).not.toHaveAttribute('data-tauri-drag-region', '')

  const dragRegion = page.locator('.macos-titlebar-drag-region')
  await expect(dragRegion).toHaveAttribute('data-tauri-drag-region', '')
  const dragRegionBox = await dragRegion.boundingBox()
  const viewport = page.viewportSize()
  expect(dragRegionBox).not.toBeNull()
  expect(dragRegionBox?.x).toBeCloseTo(84, 0)
  expect(dragRegionBox?.y).toBeCloseTo(0, 0)
  expect(dragRegionBox?.height).toBeCloseTo(28, 0)
  expect(dragRegionBox?.width).toBeCloseTo((viewport?.width ?? 0) - 84, 0)

  expect(await page.evaluate(() => {
    const sidebarTarget = document.elementFromPoint(100, 14)
    const workspaceTarget = document.elementFromPoint(300, 14)
    return [sidebarTarget?.className, workspaceTarget?.className]
  })).toEqual(['macos-titlebar-drag-region', 'macos-titlebar-drag-region'])

  await openView(page, 'Lists')
  await page.getByRole('button', { name: '+ New list' }).click()
  await page.getByLabel('List name').fill('First list')
  await page.getByRole('button', { name: 'New list', exact: true }).click()
  await page.getByLabel('List name').fill('Second list')

  const addItem = page.getByRole('button', { name: '+ Add list item' })
  for (let index = 0; index < 20; index += 1) await addItem.click()
  await workspace.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)

  const firstTab = page.getByRole('button', { name: 'First list', exact: true })
  const firstTabBox = await firstTab.boundingBox()
  expect(firstTabBox).not.toBeNull()
  const tabCenter = {
    x: (firstTabBox?.x ?? 0) + (firstTabBox?.width ?? 0) / 2,
    y: (firstTabBox?.y ?? 0) + (firstTabBox?.height ?? 0) / 2,
  }
  expect(await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)
    return target?.closest('[data-list-template-tab-id]')?.textContent?.trim()
  }, tabCenter)).toBe('First list')

  await page.mouse.click(tabCenter.x, tabCenter.y)
  await expect(firstTab).toHaveAttribute('aria-current', 'true')
})

test('IMAX mode maximizes Today and restores its surrounding panels', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'IMAX is a desktop feature')
  if (testInfo.project.name === 'desktop') {
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  }
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const primaryPane = page.getByRole('region', { name: 'Daily plan' })
  const imaxButton = primaryPane.getByRole('button', { name: 'Enter IMAX mode' })
  const dateInput = primaryPane.locator('.date-input')
  const goalRhythm = page.getByRole('region', { name: 'Goal history' })

  await expect(imaxButton).toBeVisible()
  await expect(imaxButton).toHaveAttribute('aria-keyshortcuts', 'Alt+I')
  await expect(primaryPane.getByRole('button', { name: 'Previous day' })).toHaveCount(0)
  await expect(primaryPane.getByRole('button', { name: 'Next day' })).toHaveCount(0)
  const imaxBox = await imaxButton.boundingBox()
  const dateBox = await dateInput.boundingBox()
  expect(imaxBox).not.toBeNull()
  expect(dateBox).not.toBeNull()
  expect(imaxBox?.x ?? Number.MAX_SAFE_INTEGER).toBeLessThan(dateBox?.x ?? 0)
  const dateZoom = await dateInput.evaluate((element) => element.currentCSSZoom)
  expect((dateBox?.width ?? Number.MAX_SAFE_INTEGER) / dateZoom).toBeLessThanOrEqual(130)
  await expect(goalRhythm).toBeVisible()

  const imaxCenter = {
    x: (imaxBox?.x ?? 0) + (imaxBox?.width ?? 0) / 2,
    y: (imaxBox?.y ?? 0) + (imaxBox?.height ?? 0) / 2,
  }
  await page.mouse.move(imaxCenter.x, imaxCenter.y)
  await page.mouse.click(imaxCenter.x, imaxCenter.y)
  const exitImaxButton = page.locator('.imax-exit-control').getByRole('button', { name: 'Exit IMAX mode' })
  await expect(exitImaxButton).toHaveAttribute('aria-pressed', 'true')
  await expect(primaryPane.locator('.page-header')).toBeHidden()
  await expect(dateInput).toBeHidden()
  await expect(page.locator('.goal-history-panel')).toBeHidden()
  if (testInfo.project.name === 'desktop') {
    await expect(page.getByRole('complementary')).toBeHidden()
    const clickHandoffBox = await page.locator('.imax-click-handoff').boundingBox()
    expect(clickHandoffBox).not.toBeNull()
    expect(Math.abs((clickHandoffBox?.x ?? 0) - (imaxBox?.x ?? 0))).toBeLessThan(1)
    expect(Math.abs((clickHandoffBox?.y ?? 0) - (imaxBox?.y ?? 0))).toBeLessThan(1)

    await page.mouse.down()
    await page.mouse.up()
  } else {
    await exitImaxButton.click()
  }

  await expect(imaxButton).toHaveAttribute('aria-pressed', 'false')
  await expect(goalRhythm).toBeVisible()
  if (testInfo.project.name === 'desktop') {
    await expect(page.getByRole('complementary')).toBeVisible()

    await goalRhythm.getByRole('searchbox', { name: 'Search goals' }).fill('no matching goal')
    await imaxButton.click()
    await expect(page.locator('.imax-click-handoff')).toHaveCount(1)
    await page.mouse.move(imaxCenter.x + 4, imaxCenter.y)
    await expect(page.locator('.imax-click-handoff')).toHaveCount(0)
    await page.locator('.imax-exit-control').getByRole('button', { name: 'Exit IMAX mode' }).click()
    await expect(goalRhythm.getByRole('searchbox', { name: 'Search goals' })).toHaveValue('')
  }

  await dateInput.focus()
  const originalDate = await dateInput.inputValue()
  await page.keyboard.press('Alt+i')
  await expect(page.locator('.imax-exit-control').getByRole('button', { name: 'Exit IMAX mode' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Alt+i')
  await expect(imaxButton).toHaveAttribute('aria-pressed', 'false')
  await expect(dateInput).toHaveValue(originalDate)
})

test('page shortcuts preserve IMAX between Today and Notes', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'IMAX is desktop-only')
  await page.clock.install()
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const appShell = page.locator('.app-shell')
  const sidebar = page.locator('.sidebar')
  const exitImaxButton = page.locator('.imax-exit-control').getByRole('button', { name: 'Exit IMAX mode' })

  await page.getByRole('region', { name: 'Daily plan' }).getByRole('button', { name: 'Enter IMAX mode' }).click()
  await expect(appShell).toHaveClass(/page-maximized/)
  await expect(page.locator('.imax-click-handoff')).toHaveCount(1)

  await page.keyboard.press('Alt+N')
  await expect(page.locator('.notes-workspace')).toBeVisible()
  await expect(appShell).toHaveClass(/page-maximized/)
  await expect(exitImaxButton).toBeVisible()
  await expect(sidebar).toBeHidden()
  await expect(page.locator('.imax-click-handoff')).toHaveCount(0)

  await page.keyboard.press('Alt+T')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect(appShell).toHaveClass(/page-maximized/)
  await expect(exitImaxButton).toBeVisible()
  await expect(sidebar).toBeHidden()

  await page.keyboard.press('Alt+D')
  await expect(appShell).not.toHaveClass(/page-maximized/)
  await expect(exitImaxButton).toHaveCount(0)
  await expect(sidebar).toBeVisible()

  // Coming back soon restores IMAX; after 20 seconds away it stays off.
  await page.keyboard.press('Alt+T')
  await expect(appShell).toHaveClass(/page-maximized/)
  await page.keyboard.press('Alt+D')
  await expect(appShell).not.toHaveClass(/page-maximized/)
  await page.clock.fastForward(21_000)
  await page.keyboard.press('Alt+T')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect(appShell).not.toHaveClass(/page-maximized/)
})

test('core planner screens render and screenshot cleanly', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
  const generateButton = page.getByRole('complementary').getByRole('button', { name: 'Generate day' })
  await expect(generateButton).toBeVisible()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toHaveClass(/current-day-pane/)

  await generateButton.click()
  await expect(page.locator('[data-plan-text-input]').first()).toBeVisible()
  const renderedDate = await page.locator('.date-input').inputValue()
  await page.keyboard.press('Alt+W')
  await expect(page.locator('.date-input')).toHaveValue(addDays(renderedDate, 1))
  await page.keyboard.press('Alt+Q')
  await expect(page.locator('.date-input')).toHaveValue(renderedDate)
  await expect(page.getByRole('button', { name: 'Drag to move item' }).first()).toBeVisible()
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-today.png`,
    fullPage: true,
  })

  await openView(page, 'Days')
  await expect(page.getByRole('heading', { name: 'Days' })).toBeVisible()
  await expect(page.getByLabel('Template name')).toHaveValue('Default day')
  await expect(page.getByRole('navigation', { name: 'Select day template' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Default day', exact: true })).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: 'Drag to move template item' }).first()).toBeVisible()
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-templates.png`,
    fullPage: true,
  })

  await openView(page, 'Settings')
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Manual export' })).toBeVisible()
  if (testInfo.project.name === 'mobile') {
    await expect(page.getByRole('button', { name: 'Export JSON' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Canonical JSON' })).toHaveCount(0)
  } else {
    await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Database encryption key' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Rotate database key' })).toBeDisabled()
  }
  await expect(page.getByRole('button', { name: 'Export HTML' })).toBeVisible()
  await expect(page.getByText('Browser downloads')).toBeVisible()
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-settings.png`,
    fullPage: true,
  })
})

test('threshold-based launch housekeeping never blocks the app with a maintenance dialog', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    type TestRuntime = typeof globalThis & {
      isTauri: boolean
      __finishDatabaseMaintenance: () => void
      __finishDatabaseStartup: () => void
      __databaseStartupCalls: string[]
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: string }; currentWebview: { label: string } }
        invoke: (command: string) => Promise<unknown>
        transformCallback: () => number
      }
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener: () => void
      }
    }
    const runtime = globalThis as TestRuntime
    let maintenanceComplete = false
    let finishMaintenance: (() => void) | null = null
    let finishStartup: (() => void) | null = null

    Object.defineProperty(navigator, 'platform', { value: 'Linux armv8l', configurable: true })
    Object.defineProperty(navigator, 'userAgent', { value: 'Balance Android CI', configurable: true })
    runtime.isTauri = true
    runtime.__databaseStartupCalls = []
    runtime.__finishDatabaseStartup = () => finishStartup?.()
    runtime.__finishDatabaseMaintenance = () => finishMaintenance?.()
    runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined }
    runtime.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (command: string) => {
        if (command === 'read_app_state_changes' || command === 'plugin:event|listen') {
          runtime.__databaseStartupCalls.push(command)
        }
        switch (command) {
          case 'read_app_state_changes':
            return new Promise((resolve) => {
              finishStartup = () => resolve(null)
            })
          case 'plugin:event|listen':
            // Android may not finish registering this optional listener before
            // startup. Database hydration must proceed independently.
            return new Promise(() => undefined)
          case 'initialize_app_state':
          case 'plugin:event|unlisten':
          case 'complete_database_maintenance_startup':
            return null
          case 'get_recovery_key_status':
            return {
              confirmed: true,
              recoveryKey: null,
              databasePath: '/tmp/balance.sqlite3',
            }
          case 'get_export_settings':
            return {
              exportDirectory: '/tmp',
              defaultExportDirectory: '/tmp',
              usesDefaultExportDirectory: true,
              autoJsonExportEnabled: false,
              autoJsonExportTime: '23:55',
              lastAutoJsonExportDate: null,
              lastAutoJsonExportPath: null,
              lastAutoJsonExportError: null,
              lastAutoJsonExportErrorAt: null,
              autoJsonExportErrorAckAt: null,
            }
          case 'get_sync_settings':
            return { enabled: false, pairingCode: null, relayUrl: '' }
          case 'build_info':
            return { version: 'test', commit: 'test' }
          case 'get_database_maintenance_status':
            return {
              due: !maintenanceComplete,
              lastCompletedAt: maintenanceComplete ? 'unix-ms-2000000000000' : null,
              checkpointCoordinator: true,
              databaseBytes: 80 * 1024 * 1024,
              reclaimableBytes: maintenanceComplete ? 0 : 24 * 1024 * 1024,
              reclaimablePercent: maintenanceComplete ? 0 : 30,
              operationCount: 1,
              operationBytes: 128,
              checkpointRecommended: false,
            }
          case 'run_database_maintenance_if_needed':
            return new Promise((resolve) => {
              finishMaintenance = () => {
                maintenanceComplete = true
                resolve({
                  beforeBytes: 8 * 1024 * 1024,
                  afterBytes: 2 * 1024 * 1024,
                  reclaimedBytes: 6 * 1024 * 1024,
                  operationsRemoved: 0,
                  historyEntriesRemoved: 0,
                  backupPath: '/tmp/balance-daily.sqlite3',
                  checkpointCreated: false,
                })
              }
            })
          default:
            return null
        }
      },
    }
  })

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { __databaseStartupCalls: string[] }
    // Native event registration is independent of database hydration and may
    // start concurrently (Android also receives Situate deep links).
    return runtime.__databaseStartupCalls.filter(command => command === 'read_app_state_changes')
  })).toEqual(['read_app_state_changes'])
  await page.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { __finishDatabaseStartup: () => void }
    runtime.__finishDatabaseStartup()
  })
  await expect(page.getByRole('dialog', { name: /database/i })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { __databaseStartupCalls: string[] }
    return runtime.__databaseStartupCalls[0]
  })).toBe('read_app_state_changes')

  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-background-database-housekeeping.png`,
    fullPage: false,
  })

  await page.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { __finishDatabaseMaintenance: () => void }
    runtime.__finishDatabaseMaintenance()
  })
  await expect(page.getByRole('dialog', { name: /database/i })).toHaveCount(0)
})

test('recovery-key failure surfaces even if state hydration remains blocked', async ({ page }) => {
  await page.addInitScript(() => {
    type TestRuntime = typeof globalThis & {
      isTauri: boolean
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: string }; currentWebview: { label: string } }
        invoke: (command: string) => Promise<unknown>
        transformCallback: () => number
      }
    }
    const runtime = globalThis as TestRuntime
    Object.defineProperty(navigator, 'platform', { value: 'Linux armv8l', configurable: true })
    Object.defineProperty(navigator, 'userAgent', { value: 'Balance Android CI', configurable: true })
    runtime.isTauri = true
    runtime.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (command: string) => {
        if (command === 'read_app_state_changes') return new Promise(() => undefined)
        if (command === 'get_recovery_key_status') {
          throw 'The encrypted Balance database exists, but its recovery key is unavailable.'
        }
        return null
      },
    }
  })

  await page.goto('/')
  await expect(page.getByRole('alertdialog', { name: /couldn.t open your encrypted database/i })).toBeVisible()
  await expect(page.getByText(/recovery key is unavailable/i)).toBeVisible()
})

test('empty days generate from a template button or its Cmd+Shift letter', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  if (await page.getByRole('button', { name: 'Open navigation' }).isVisible()) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
  }
  await openView(page, 'Days')
  await page.getByRole('button', { name: 'New day', exact: true }).click()
  await expect(page.getByLabel('Template name')).toHaveValue('New day')
  await page.getByLabel('Template name').fill('Weekend')
  await page.getByRole('textbox', { name: 'Template item' }).fill('Rest')

  const weekendTab = page.getByRole('button', { name: 'Weekend', exact: true })
  const selectedTemplateId = await weekendTab.getAttribute('data-day-template-tab-id')
  expect(selectedTemplateId).toBeTruthy()
  await expect(page.locator('[data-day-template-tab-id]')).toHaveCount(2)
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('balance:selectedDayTemplateId')))
    .toBe(selectedTemplateId)

  const defaultDayTab = page.getByRole('button', { name: 'Default day', exact: true })
  await page.keyboard.press('Alt+Q')
  await expect(defaultDayTab).toHaveAttribute('aria-current', 'true')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance:selectedDayTemplateId'))).not.toBe(selectedTemplateId)
  await page.keyboard.press('Alt+W')
  await expect(weekendTab).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('balance:selectedDayTemplateId')))
    .toBe(selectedTemplateId)

  if (await page.getByRole('button', { name: 'Open navigation' }).isVisible()) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
  }
  await openView(page, 'Today')
  const firstDay = await page.locator('.date-input').inputValue()
  const choices = page.locator('.empty-state').getByRole('group', { name: 'Day template' })
  await expect(choices.getByRole('button')).toHaveCount(2)
  await expect(choices.getByRole('button', { name: 'Default day' })).toHaveAttribute('aria-keyshortcuts', /(?:Meta|Control)\+Shift\+D/)
  await expect(choices.getByRole('button', { name: 'Weekend' })).toHaveAttribute('aria-keyshortcuts', /(?:Meta|Control)\+Shift\+W/)
  await choices.getByRole('button', { name: 'Weekend' }).click()
  await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Rest' })).toBeVisible()

  await page.locator('.date-input').fill(addDays(firstDay, 1))
  await expect(page.locator('.date-input')).toHaveValue(addDays(firstDay, 1))
  await page.reload()
  await expect(choices.getByRole('button')).toHaveCount(2)
  await page.keyboard.press('Meta+Shift+W')
  await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Rest' })).toBeVisible()
})

test('every sidebar menu item has a left-hand Alt shortcut', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Sidebar shortcut hints are hidden in the mobile drawer')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const shortcuts = [
    { key: 't', label: 'Today' },
    { key: 'x', label: 'Next' },
    { key: 'd', label: 'Days' },
    { key: 'e', label: 'Lists' },
    { key: 'n', label: 'Notes' },
    { key: 'v', label: 'Quizzes' },
    { key: 'g', label: 'Goals' },
    { key: 'p', label: 'Projects' },
    { key: 'b', label: 'Ideas' },
    { key: 'z', label: 'Situate' },
    { key: 's', label: 'Settings' },
  ]

  await expect(page.locator('.primary-nav > [data-nav-view] > .nav-label')).toHaveText(shortcuts.map(({ label }) => label))

  for (const { key, label } of shortcuts) {
    const menuItem = page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: label, exact: true })
    await expect(menuItem).toHaveAttribute('aria-keyshortcuts', `Alt+${key.toUpperCase()}`)
    await expect(menuItem.locator('.nav-shortcut')).toHaveText(new RegExp(`^(?:⌥|Alt\\+)${key.toUpperCase()}$`))
    await page.keyboard.press(`Alt+${key}`)
    await expect(menuItem).toHaveClass(/active/)
  }

  await expect(page.getByRole('button', { name: 'List History', exact: true })).toHaveCount(0)
  await page.keyboard.press('Alt+h')
  const listHistory = page.getByRole('navigation', { name: 'Primary' })
    .getByRole('button', { name: 'List History', exact: true })
  await expect(listHistory).toBeVisible()
  await expect(listHistory).toHaveAttribute('aria-keyshortcuts', 'Alt+H')
  await expect(listHistory.locator('.nav-shortcut')).toHaveText(/^(?:⌥|Alt\+)H$/)
  await expect(listHistory).toHaveClass(/active/)

  const search = page.locator('.sidebar-search-button')
  await expect(search).toHaveAccessibleName('Search')
  await expect(search).not.toContainText('Search')
  await expect(search).toHaveAttribute('aria-keyshortcuts', 'Alt+C')
  await expect(search.locator('.nav-shortcut')).toHaveText(/^(?:⌥|Alt\+)C$/)
  await page.keyboard.press('Alt+c')
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toBeVisible()

  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+t')
  const dateInput = page.getByRole('region', { name: 'Daily plan' }).locator('.date-input')
  const originalDate = await dateInput.inputValue()
  await dateInput.focus()
  await page.keyboard.press('Alt+n')
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Notes', exact: true })).toHaveClass(/active/)
  await page.keyboard.press('Alt+t')
  await expect(dateInput).toHaveValue(originalDate)
})

test('Next shows the first unfinished task of today under its unfinished parents', async ({ page }) => {
  await seedPlanTree(page, [
    { id: 'finished', text: 'Finished', done: true, children: [] },
    {
      id: 'project',
      text: 'Project',
      children: [
        { id: 'finished-step', text: 'Finished step', done: true, children: [] },
        {
          id: 'outline',
          text: 'Outline',
          children: [
            { id: 'intro', text: 'Write intro', children: [] },
            { id: 'body', text: 'Write body', children: [] },
          ],
        },
      ],
    },
    { id: 'afterwards', text: 'Afterwards', children: [] },
  ], todayISO())
  await page.evaluate((date) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const timestamp = new Date().toISOString()
    state.goals = [{
      id: 'goal_writing',
      name: 'Writing',
      nameHtml: 'Writing',
      cadenceDays: 1,
      matchTerms: ['outline'],
      matchTermsHtml: 'outline',
      hue: 200,
      lightness: 50,
      activityPeriods: [{ startDate: date, endDate: null }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, todayISO())
  await page.reload()
  await page.keyboard.press('Alt+x')

  const panel = page.getByRole('region', { name: 'Next task' })
  await expect(panel.locator('[data-next-task-id="outline"] .plan-goal-badge')).toHaveText('Writing')
  const rows = panel.locator('.next-task-row')
  await expect(rows.locator('.next-task-text')).toHaveText(['Project', 'Outline', 'Write intro'])
  await expect(panel.locator('.next-task-row.selected .next-task-text')).toHaveText('Write intro')
  await expect(page.locator('.goal-history-panel')).toBeHidden()

  await panel.getByRole('checkbox', { name: 'Complete Write intro' }).click()
  await expect(panel.locator('.next-task-row.selected .next-task-text')).toHaveText('Write body')

  // Finishing the last subtask finishes its parents, as on Today.
  await page.keyboard.press('ControlOrMeta+d')
  await expect(rows.locator('.next-task-text')).toHaveText(['Afterwards'])

  await page.keyboard.press('ControlOrMeta+z')
  await expect(panel.locator('.next-task-row.selected .next-task-text')).toHaveText('Write body')
  await expect(page.getByRole('region', { name: 'Daily plan' })).toHaveCount(0)

  // Completing a parent completes its unfinished subtasks too.
  await panel.getByRole('checkbox', { name: 'Complete Project' }).click()
  await expect(rows.locator('.next-task-text')).toHaveText(['Afterwards'])

  await page.keyboard.press('ControlOrMeta+z')
  await panel.locator('[data-next-task-id="outline"] .plan-goal-badge').click()
  await expect(page.locator('.goal-card-focus')).toHaveCount(1)
})

async function seedNextTaskPlan(page: Page) {
  await seedPlanTree(page, [
    { id: 'finished', text: 'Finished', done: true, children: [] },
    {
      id: 'project',
      text: 'Project',
      children: [
        { id: 'finished-step', text: 'Finished step', done: true, children: [] },
        { id: 'outline', text: 'Outline', children: [{ id: 'intro', text: 'Write intro', children: [] }] },
      ],
    },
    { id: 'afterwards', text: 'Afterwards', children: [] },
  ])
  await page.reload()
}

function planTextInput(page: Page, id: string) {
  return page.locator(`[data-plan-text-focus-target-id="${id}"]`)
}

test('Today opens at the next unchecked task and choosing it again returns there', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile scrolls to the task without focusing it')
  await seedNextTaskPlan(page)
  await expect(planTextInput(page, 'intro')).toBeFocused()

  await page.locator('[data-plan-item-id="intro"]').getByRole('checkbox', { name: 'Complete item' }).click()
  await planTextInput(page, 'finished').click()
  await page.keyboard.press('Alt+t')
  await expect(planTextInput(page, 'afterwards')).toBeFocused()

  await planTextInput(page, 'finished').click()
  await openView(page, 'Today')
  await expect(planTextInput(page, 'afterwards')).toBeFocused()
})

test('Today keeps a remembered task across pages and relaunches', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile scrolls to the task without focusing it')
  await seedNextTaskPlan(page)
  await expect(planTextInput(page, 'intro')).toBeFocused()

  await planTextInput(page, 'afterwards').click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance:todayItemPositions'))).toContain('"afterwards"')
  await page.keyboard.press('Alt+n')
  await expect(page.locator('.notes-workspace')).toBeVisible()
  await page.keyboard.press('Alt+t')
  await expect(planTextInput(page, 'afterwards')).toBeFocused()

  const selectedRows = page.locator('[data-plan-item-id].selected')
  await planTextInput(page, 'finished').click()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(selectedRows).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance:todayItemPositions'))).toContain('selectedItemIds')
  await page.reload()
  await expect(selectedRows).toHaveCount(2)
  await expect(planTextInput(page, 'intro')).not.toBeFocused()

  // A long absence forgets the remembered place. Leaving records the
  // departure, so the stale timestamp is planted as the next load begins.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('balance-test:stale-visit')) return
    sessionStorage.setItem('balance-test:stale-visit', '1')
    localStorage.setItem('balance:lastVisibleAt', String(Date.now() - 7 * 60 * 60 * 1000))
  })
  await page.reload()
  await expect(planTextInput(page, 'intro')).toBeFocused()
  await expect(selectedRows).toHaveCount(0)
})

test('List History is an obvious contextual child of Lists', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  const primaryNav = page.getByRole('navigation', { name: 'Primary' })
  const listHistory = primaryNav.getByRole('button', { name: 'List History', exact: true })

  await expect(listHistory).toHaveCount(0)
  await openView(page, 'Lists')
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'View List History' }).click()

  await expect(page.getByRole('heading', { name: 'List History', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back to Lists' })).toBeVisible()
  await showPrimaryNavigation(page)
  await expect(listHistory).toBeVisible()
  await expect(listHistory).toHaveClass(/nav-child/)
  await expect(listHistory).toHaveClass(/active/)

  await openView(page, 'Notes')
  await showPrimaryNavigation(page)
  await expect(listHistory).toBeVisible()
  await expect(listHistory).not.toHaveClass(/active/)

  await openView(page, 'List History')
  await expect(page.getByRole('heading', { name: 'List History', exact: true })).toBeVisible()
  await openView(page, 'Lists')
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible()
  await expect(listHistory).toHaveCount(0)

  await page.getByRole('button', { name: 'View List History' }).click()
  await page.getByRole('button', { name: 'Back to Lists' }).click()
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible()
  await expect(listHistory).toHaveCount(0)
})

test('Cmd or Ctrl+F searches the current document instead of opening overall search', async ({ page }) => {
  await seedPlanItems(page, ['Daily plan'])

  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  await expect(find).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toHaveCount(0)

  const findInput = find.getByLabel('Find text')
  await findInput.pressSequentially('Daily plan', { delay: 25 })
  await expect(findInput).toHaveValue('Daily plan')
  await expect(find.locator('.find-status')).toHaveText('1/1')
  await expect(findInput).toBeFocused()
  await expect.poll(() => findInput.evaluate((input) => (input as HTMLInputElement).selectionStart)).toBe('Daily plan'.length)
  await expect.poll(() => page.evaluate(() => {
    const highlight = CSS.highlights.get('balance-document-find-match')
    return highlight
      ? Array.from(highlight, (range) => range instanceof Range ? range.toString().toLowerCase() : '').join('')
      : ''
  })).toBe('daily plan')

  await page.keyboard.type('s')
  await expect(findInput).toHaveValue('Daily plans')

  await page.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('balance-document-find-match'))).toBe(false)
})

test('Cmd or Ctrl+F scrolls an off-screen Today match into view', async ({ page }) => {
  await seedPlanItems(
    page,
    Array.from({ length: 40 }, (_, index) =>
      index === 38 ? 'Hidden target phrase' : `Filler task ${index + 1}`,
    ),
  )

  const target = page
    .getByRole('listitem', { name: 'Plan item: Hidden target phrase' })
    .locator('[data-plan-text-input]')
  await expect(target).not.toBeInViewport()

  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  const findInput = find.getByLabel('Find text')
  await findInput.fill('hidden target')

  await expect(find.locator('.find-status')).toHaveText('1/1')
  await expect(target).toBeInViewport()
  await expect(findInput).toBeFocused()
  await expect.poll(() => page.evaluate(() => {
    const highlight = CSS.highlights.get('balance-document-find-match')
    return highlight
      ? Array.from(highlight, (range) => range instanceof Range ? range.toString().toLowerCase() : '').join('')
      : ''
  })).toBe('hidden target')
})

test('Cmd or Ctrl+F reports match position and wraps in both directions', async ({ page }) => {
  await seedPlanItems(
    page,
    Array.from({ length: 40 }, (_, index) => {
      if (index === 0) return 'Cycle target at the start'
      if (index === 38) return 'Cycle target at the end'
      return `Filler task ${index + 1}`
    }),
  )

  const firstTarget = page.getByRole('listitem', { name: 'Plan item: Cycle target at the start' })
  const lastTarget = page.getByRole('listitem', { name: 'Plan item: Cycle target at the end' })
  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  const status = find.locator('.find-status')
  const findInput = find.getByLabel('Find text')
  await findInput.fill('cycle target')

  await expect(status).toHaveText('1/2')
  await expect(status).toBeVisible()
  await expect(firstTarget).toBeInViewport()

  await findInput.press('Enter')
  await expect(status).toHaveText('2/2')
  await expect(lastTarget).toBeInViewport()

  await findInput.press('Enter')
  await expect(status).toHaveText('1/2')
  await expect(firstTarget).toBeInViewport()

  await findInput.press('Shift+Enter')
  await expect(status).toHaveText('2/2')
  await expect(lastTarget).toBeInViewport()
})

test('Cmd or Ctrl+F clears stale highlights the way older WebKit can repaint', async ({ page }) => {
  await seedPlanItems(page, ['Cycle target one', 'Cycle target two', 'Unrelated'])
  // Safari/WKWebView 26 only repaints a highlight when its ranges change, so
  // dropping or replacing a lit Highlight leaves its paint behind.
  await page.evaluate(() => {
    const registry = Object.getPrototypeOf(CSS.highlights) as { set: Function; delete: Function }
    const { set, delete: remove } = registry
    const violations: string[] = []
    ;(window as unknown as { highlightViolations: string[] }).highlightViolations = violations
    registry.set = function (this: HighlightRegistry, name: string, value: Highlight) {
      const previous = this.get(name)
      if (previous && previous !== value && previous.size) violations.push(`replaced ${name}`)
      return set.call(this, name, value)
    }
    registry.delete = function (this: HighlightRegistry, name: string) {
      if (this.get(name)?.size) violations.push(`deleted ${name}`)
      return remove.call(this, name)
    }
  })
  const lit = () => page.evaluate(() => ['balance-document-find-all', 'balance-document-find-match']
    .map((name) => CSS.highlights.get(name)?.size ?? 0))

  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  const findInput = find.getByLabel('Find text')
  await findInput.pressSequentially('cycle', { delay: 20 })
  await expect(find.locator('.find-status')).toHaveText('1/2')
  await findInput.press('Enter')
  await expect(find.locator('.find-status')).toHaveText('2/2')
  await findInput.pressSequentially('zz', { delay: 20 })
  await expect(find.locator('.find-status')).toHaveText('0/0')
  expect(await lit()).toEqual([0, 0])
  await findInput.fill('target')
  await expect(find.locator('.find-status')).toHaveText('1/2')
  expect(await lit()).toEqual([2, 1])
  await page.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  expect(await lit()).toEqual([0, 0])
  expect(await page.evaluate(() => (window as unknown as { highlightViolations: string[] }).highlightViolations)).toEqual([])
})

test('Cmd or Ctrl+F reopens with the last query and seeds it from selected text', async ({ page }) => {
  await seedPlanItems(page, ['Water the orchid', 'Orchid repotting', 'Buy soil'])
  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  const findInput = find.getByLabel('Find text')
  await findInput.fill('orchid')
  await expect(find.locator('.find-status')).toHaveText('1/2')
  await page.keyboard.press('Escape')
  await expect(find).toHaveCount(0)

  await page.keyboard.press('Meta+f')
  await expect(findInput).toHaveValue('orchid')
  await expect(find.locator('.find-status')).toHaveText('1/2')
  expect(await findInput.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 6])
  await page.keyboard.press('Escape')

  const soil = page.getByRole('listitem', { name: 'Plan item: Buy soil' }).locator('[data-plan-text-input]')
  await soil.click()
  await soil.evaluate((element) => {
    const text = element.firstChild ?? element
    const range = document.createRange()
    range.setStart(text, 4)
    range.setEnd(text, 8)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
  })
  await page.keyboard.press('Meta+f')
  await expect(findInput).toHaveValue('soil')
  await expect(find.locator('.find-status')).toHaveText('1/1')
})

test('Cmd or Ctrl+F starts from the first match on screen', async ({ page }) => {
  await seedPlanItems(page, Array.from({ length: 40 }, (_, index) =>
    index === 0 || index === 38 ? `Cycle target ${index}` : `Filler task ${index + 1}`))
  const lastTarget = page.getByRole('listitem', { name: 'Plan item: Cycle target 38' })
  await lastTarget.scrollIntoViewIfNeeded()
  await expect(page.getByRole('listitem', { name: 'Plan item: Cycle target 0' })).not.toBeInViewport()
  await page.keyboard.press('Meta+f')
  const find = page.getByRole('search', { name: 'Find in current view' })
  await find.getByLabel('Find text').fill('cycle target')
  await expect(find.locator('.find-status')).toHaveText('2/2')
  await expect(lastTarget).toBeInViewport()
})

test('Cmd or Ctrl+F focuses goal search on the Goals page', async ({ page, isMobile }) => {
  await page.goto('/')
  if (isMobile) await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
  await openView(page, 'Goals')

  const goalSearch = page.locator('.goal-search-input')
  await expect(goalSearch).toHaveAttribute('placeholder', /Search goals… \((?:⌘F|Ctrl\+F)\)/)
  await page.getByLabel('New goal name').focus()
  await page.keyboard.press('Meta+f')

  await expect(goalSearch).toBeFocused()
  await expect(page.getByRole('search', { name: 'Find in current view' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Search Balance' })).toHaveCount(0)
})

test('daily reminder edits the selected day and future days inherit it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await generateDay(page)
  const currentDate = await page.locator('.date-input').inputValue()
  const nextDate = addDays(currentDate, 1)

  await page.getByRole('button', { name: /This shouldn't be aspirational/ }).click()
  await page.getByLabel('Edit daily reminder').fill('Keep it concrete')

  await expect
    .poll(async () =>
      page.evaluate((date) => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.plans?.find((plan: { date: string }) => plan.date === date)?.dailyReminder
      }, currentDate),
    )
    .toBe('Keep it concrete')

  await page.locator('.date-input').fill(nextDate)
  await generateDay(page)

  await expect(page.getByRole('button', { name: /Keep it concrete/ })).toBeVisible()
  await expect
    .poll(async () =>
      page.evaluate(
        ({ currentDate, nextDate }) => {
          const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
          return {
            current: state.plans?.find((plan: { date: string }) => plan.date === currentDate)?.dailyReminder,
            next: state.plans?.find((plan: { date: string }) => plan.date === nextDate)?.dailyReminder,
          }
        },
        { currentDate, nextDate },
      ),
    )
    .toEqual({ current: 'Keep it concrete', next: 'Keep it concrete' })
})

test('checking the final item celebrates the completed day', async ({ page }) => {
  await seedPlanItems(page, ['First win', 'Final win'])

  const first = page.getByRole('listitem', { name: 'Plan item: First win' }).getByRole('checkbox')
  const final = page.getByRole('listitem', { name: 'Plan item: Final win' }).getByRole('checkbox')

  await first.check()
  await expect(page.getByRole('status', { name: 'Day finished' })).toHaveCount(0)
  await page.mouse.move(0, 0)
  await expect
    .poll(() =>
      first.evaluate((checkbox) => {
        const style = getComputedStyle(checkbox)
        return (
          style.appearance === 'none' &&
          style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          style.backgroundColor !== 'transparent' &&
          style.backgroundImage !== 'none'
        )
      }),
    )
    .toBe(true)

  await final.check()
  await expect(page.getByRole('status', { name: 'Day finished' })).toBeAttached()
  await expect(page.locator('.celebration-banner')).toHaveCount(0)
  await expect(page.locator('.celebration-canvas')).toHaveAttribute('width', /\d+/)
  await expect(page.locator('.list-celebration')).toHaveCount(0)

  await final.uncheck()
  await expect(page.getByRole('status', { name: 'Day finished' })).toHaveCount(0)

  await final.check()
  await expect(page.getByRole('status', { name: 'Day finished' })).toBeAttached()
})

test('checking the final list item celebrates the completed list', async ({ page }) => {
  await seedListItems(page, ['First errand', 'Final errand'])
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'View List History' }).click()

  const first = page.getByRole('listitem', { name: 'Plan item: First errand' }).getByRole('checkbox')
  const final = page.getByRole('listitem', { name: 'Plan item: Final errand' }).getByRole('checkbox')

  await first.check()
  await expect(page.getByRole('status', { name: 'List finished' })).toHaveCount(0)

  await final.check()
  await expect(page.getByRole('status', { name: 'List finished' })).toBeVisible()
  await expect(page.getByRole('status', { name: 'Day finished' })).toHaveCount(0)
  await expect(page.locator('.list-celebration')).toBeVisible()
  await expect(page.locator('.completed-list-card')).toBeVisible()

  await final.uncheck()
  await expect(page.getByRole('status', { name: 'List finished' })).toHaveCount(0)
  await expect(page.locator('.list-celebration')).toHaveCount(0)

  await final.check()
  await expect(page.getByRole('status', { name: 'List finished' })).toBeVisible()
})

test('checking a parent list item leaves its children unchecked', async ({ page }, testInfo) => {
  await seedListItems(page, ['Parent item', 'Child item'])
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const [parent, child] = state.lists[0].items
    state.lists[0].items = [{ ...parent, children: [child] }]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await openSidebarPage(page, 'Lists', testInfo.project.name === 'mobile')
  await page.getByRole('button', { name: 'View List History' }).click()

  const checkbox = (text: string) =>
    page
      .getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
      .getByRole('checkbox', { name: 'Complete item' })
      .first()

  await checkbox('Parent item').check()

  await expect(checkbox('Parent item')).toBeChecked()
  await expect(checkbox('Child item')).not.toBeChecked()
})

test('completing a linked list celebrates after its overlay closes', async ({ page }) => {
  await seedListItems(page, ['Pack charger', 'Pack snacks'])
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    state.plans = [
      {
        id: 'plan_with_list',
        date: state.activePlanDate,
        title: '',
        dailyReminder: '',
        items: [
          {
            id: 'list_opener',
            text: '[[Victory list]]',
            html: '[[Victory list]]',
            done: false,
            startMinutes: null,
            endMinutes: null,
            children: [],
          },
          {
            id: 'unfinished_day_item',
            text: 'Keep the day open',
            html: 'Keep the day open',
            done: false,
            startMinutes: null,
            endMinutes: null,
            children: [],
          },
        ],
      },
    ]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  await page.getByRole('link', { name: 'Victory list' }).click()
  const overlay = page.getByRole('dialog', { name: 'Victory list' })
  await expect(overlay).toBeVisible()

  await overlay.getByRole('listitem', { name: 'Plan item: Pack charger' }).getByRole('checkbox').check()
  await overlay.getByRole('listitem', { name: 'Plan item: Pack snacks' }).getByRole('checkbox').click()

  await expect(overlay).toHaveCount(0)
  await expect(page.getByRole('status', { name: 'List finished' })).toBeVisible()
  await expect(page.locator('.list-celebration')).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Plan item: [[Victory list]]' }).getByRole('checkbox')).toBeChecked()
})

test('checkbox color can be changed in settings and persists', async ({ page }, testInfo) => {
  await seedPlanItems(page, ['Custom checkbox'])

  const planCheckbox = page.getByRole('listitem', { name: 'Plan item: Custom checkbox' }).getByRole('checkbox')
  await planCheckbox.check()
  await openView(page, 'Settings')

  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Checked checkbox color', exact: true }).click()
  const colorPicker = page.getByLabel(testInfo.project.name === 'mobile' ? 'Checked checkbox color picker' : 'Checked checkbox color', { exact: true })
  await colorPicker.focus()
  await colorPicker.press('Shift+ArrowRight')
  await colorPicker.press('Shift+ArrowDown')
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Save color', exact: true }).click()
  const selectedColor = await page.evaluate(() => {
    const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
    return appearance?.checkboxColor ?? null
  })
  expect(selectedColor).toMatch(/^#[0-9a-f]{6}$/)
  await expect
    .poll(() => page.evaluate(() => {
      const appearance = JSON.parse(localStorage.getItem('balance:deviceAppearance.v1') ?? 'null')
      return appearance?.checkboxColor ?? null
    }))
    .toBe(selectedColor)
  await openView(page, 'Today')
  await expect(planCheckbox).toBeChecked()
  // Hover and color transitions change the rendered RGB value; the chosen
  // device color must reach the actual planner control and survive reload.
  await expect.poll(() => planCheckbox.evaluate(
    (checkbox) => getComputedStyle(checkbox).getPropertyValue('--checkbox-checked').trim(),
  )).toBe(selectedColor)

  await page.reload()
  await openView(page, 'Settings')
  await expect(page.getByLabel('Checked checkbox hex code')).toHaveValue(selectedColor!)
})

test('iridescent sidebar gradient starts at a random phase on each page', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await selectDeviceThemeForTest(page, 'iridescent')
  await page.reload()
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  const activeSidebarButton = page.locator('.sidebar nav button.active')
  const navigateAtVisibleProgress = (
    name: 'Today' | 'Days',
    visibleProgress: number,
    reverse: boolean,
  ) => page.evaluate(async ({ name, visibleProgress, reverse }) => {
    const originalRandom = Math.random
    const randomValues = [visibleProgress, reverse ? 0.75 : 0.25]
    try {
      Math.random = () => randomValues.shift() ?? 0.5
      const button = [...document.querySelectorAll<HTMLButtonElement>('.primary-nav > button')]
        .find((candidate) => candidate.textContent?.includes(name))
      button?.click()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

      const activeButton = document.querySelector<HTMLElement>('.sidebar nav button.active')!
      const styles = getComputedStyle(activeButton)
      return {
        animationDelay: Number.parseFloat(styles.animationDelay),
        backgroundPosition: Number.parseFloat(styles.backgroundPosition),
      }
    } finally {
      Math.random = originalRandom
    }
  }, { name, visibleProgress, reverse })

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  const quarterPhase = await navigateAtVisibleProgress('Days', 0.25, false)
  const middleReversePhase = await navigateAtVisibleProgress('Today', 0.5, true)
  const threeQuarterPhase = await navigateAtVisibleProgress('Days', 0.75, false)

  expect(quarterPhase.animationDelay).toBeGreaterThan(-12)
  expect(middleReversePhase.animationDelay).toBeLessThan(-12)
  expect(middleReversePhase.animationDelay).toBeGreaterThan(-24)
  expect(threeQuarterPhase.animationDelay).toBeGreaterThan(-12)
  expect(quarterPhase.backgroundPosition).toBeGreaterThan(22)
  expect(quarterPhase.backgroundPosition).toBeLessThan(28)
  expect(middleReversePhase.backgroundPosition).toBeGreaterThan(47)
  expect(middleReversePhase.backgroundPosition).toBeLessThan(53)
  expect(threeQuarterPhase.backgroundPosition).toBeGreaterThan(72)
  expect(threeQuarterPhase.backgroundPosition).toBeLessThan(78)
  await expect(activeSidebarButton).toHaveText(/Days/)

  const rapidReturnAnimationTime = await page.evaluate(async () => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.primary-nav > button')]
    const todayButton = buttons.find((button) => button.textContent?.includes('Today'))!
    const templatesButton = buttons.find((button) => button.textContent?.includes('Days'))!
    const currentAnimation = document.querySelector<HTMLElement>('.sidebar nav button.active')?.getAnimations()[0]
    if (currentAnimation) currentAnimation.currentTime = 5_000

    const originalRandom = Math.random
    const randomValues = [0.4, 0.25, 0.8, 0.25]
    try {
      Math.random = () => randomValues.shift() ?? 0.5
      todayButton.click()
      await Promise.resolve()
      templatesButton.click()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      return Number(document.querySelector<HTMLElement>('.sidebar nav button.active')?.getAnimations()[0]?.currentTime)
    } finally {
      Math.random = originalRandom
    }
  })
  expect(rapidReturnAnimationTime).toBeLessThan(500)
})

test('iridescent template tabs randomize and restart on rapid selection', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await selectDeviceThemeForTest(page, 'iridescent')
  await page.reload()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.primary-nav button').filter({ hasText: 'Days' }).evaluate((button) => button.click())
  await page.getByRole('button', { name: 'New day', exact: true }).click()

  const selectAtVisibleProgress = (name: 'Default day' | 'New day', visibleProgress: number) => page.evaluate(
    async ({ name, visibleProgress }) => {
      const originalRandom = Math.random
      const randomValues = [visibleProgress, 0.25]
      try {
        Math.random = () => randomValues.shift() ?? 0.5
        const tab = [...document.querySelectorAll<HTMLButtonElement>('[data-day-template-tab-id]')]
          .find((candidate) => candidate.textContent?.includes(name))!
        tab.click()
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const activeTab = document.querySelector<HTMLElement>('[data-day-template-tab-id].active')!
        return Number.parseFloat(getComputedStyle(activeTab).backgroundPosition)
      } finally {
        Math.random = originalRandom
      }
    },
    { name, visibleProgress },
  )

  const quarterPhase = await selectAtVisibleProgress('Default day', 0.25)
  const threeQuarterPhase = await selectAtVisibleProgress('New day', 0.75)
  expect(quarterPhase).toBeGreaterThan(22)
  expect(quarterPhase).toBeLessThan(28)
  expect(threeQuarterPhase).toBeGreaterThan(72)
  expect(threeQuarterPhase).toBeLessThan(78)

  const rapidReturnAnimationTime = await page.evaluate(async () => {
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-day-template-tab-id]')]
    const defaultTab = tabs.find((tab) => tab.textContent?.includes('Default day'))!
    const newTab = tabs.find((tab) => tab.textContent?.includes('New day'))!
    const currentAnimation = newTab.getAnimations()[0]
    if (currentAnimation) currentAnimation.currentTime = 5_000

    const originalRandom = Math.random
    const randomValues = [0.4, 0.25, 0.8, 0.25]
    try {
      Math.random = () => randomValues.shift() ?? 0.5
      defaultTab.click()
      await Promise.resolve()
      newTab.click()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      return Number(newTab.getAnimations()[0]?.currentTime)
    } finally {
      Math.random = originalRandom
    }
  })
  expect(rapidReturnAnimationTime).toBeLessThan(500)
})

test('theme selection changes the preview, persists, and follows system appearance', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  const openSettings = async () => {
    const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
    if (await menu.isVisible()) await menu.click()
    await openView(page, 'Settings')
  }
  await openSettings()
  const root = page.locator('html')
  const themes = page.getByRole('group', { name: 'Color theme' })
  const pink = themes.getByRole('button', { name: /^Pink / })
  const before = await root.getAttribute('data-theme')
  await pink.hover()
  await expect(root).toHaveAttribute('data-theme', before!)
  await pink.click()
  await expect(root).toHaveAttribute('data-theme', 'pink')
  await expect(pink).toHaveAttribute('aria-pressed', 'true')
  const preview = page.locator('[data-plan-item-id="theme-preview-completed"] .check')
  const lightColor = await preview.evaluate(element => getComputedStyle(element).backgroundColor)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-color-scheme', 'dark')
  await expect.poll(() => preview.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(lightColor)
  await page.reload()
  await openSettings()
  await expect(root).toHaveAttribute('data-theme', 'pink')
  await expect(pink).toHaveAttribute('aria-pressed', 'true')
})

test('animated themes keep animation off the root and respect reduced motion on borders', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await selectDeviceThemeForTest(page, 'iridescent')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'iridescent')
  await expect(page.locator('html')).toHaveCSS('animation-name', 'none')
  await expect(page.locator('body')).toHaveCSS('animation-name', 'none')
  const borderAnimation = () => primaryNavigation(page).locator('button.active').evaluate(element =>
    getComputedStyle(element, '::after').animationName)
  // On mobile the drawer has to be open for its decorated navigation to render.
  const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
  if (await menu.isVisible()) await menu.click()
  await expect.poll(borderAnimation).not.toBe('none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(borderAnimation).toBe('none')
})

test('color theme settings show live Today task previews', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await openView(page, 'Settings')

  const taskPreview = page.locator('.theme-task-preview')
  const completedPreviewRow = taskPreview.locator('[data-plan-item-id="theme-preview-completed"]')
  const timedPreviewRow = taskPreview.locator('[data-plan-item-id="theme-preview-timed"]')
  await expect(taskPreview.locator('.plan-row')).toHaveCount(2)
  await expect(taskPreview.locator('.plan-row').first()).toHaveClass(/done/)
  await expect(timedPreviewRow.locator('.mobile-time-start-side, .time-start-side')).toContainText('9am')
  await expect(timedPreviewRow.locator('.mobile-time-end-side, .time-end-side')).toContainText('9:30am')
  await expect(completedPreviewRow).toHaveClass(/done/)
  await expect(completedPreviewRow.locator('.check')).toBeChecked()
  await expect(completedPreviewRow.locator('.item-text')).toHaveClass(/done/)

  const pinkTheme = page.getByRole('group', { name: 'Color theme' }).getByRole('button', {
    name: 'Pink Bright pink and petal white',
  })
  await pinkTheme.click()
  await expect(completedPreviewRow.locator('.check')).toHaveCSS('background-color', 'rgb(211, 79, 137)')

  await taskPreview.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: `artifacts/visual-smoke/${testInfo.project.name}-theme-task-preview.png`,
    fullPage: false,
  })
})

test('database opening messages can be customized and restored', async ({ page }) => {
  const defaultMessages = [
    'Good things come to those who briefly wait.',
    'Pretend this is an intentional mindfulness exercise.',
    'Fun fact: this message has no fun fact.',
  ]
  const customMessages = ['Reticulating splines.', 'Counting backwards from purple.']

  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Settings')

  const messagesEditor = page.getByLabel('Database opening messages')
  await expect(messagesEditor).toHaveValue(defaultMessages.join('\n'))

  await messagesEditor.fill(customMessages.join('\n'))
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).preferences.databaseLoadingMessages))
    .toEqual(customMessages)

  await page.reload()
  await openView(page, 'Settings')
  await expect(messagesEditor).toHaveValue(customMessages.join('\n'))

  await messagesEditor.fill('')
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).preferences.databaseLoadingMessages))
    .toEqual([])

  await page.getByRole('button', { name: 'Restore defaults' }).click()
  await expect(messagesEditor).toHaveValue(defaultMessages.join('\n'))
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).preferences.databaseLoadingMessages))
    .toEqual(defaultMessages)
})

test('plan items can be nested and un-nested with the drag handle', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const wakeRow = page.getByRole('listitem', { name: /Plan item: Wake up/ })
  const workRow = page.getByRole('listitem', { name: /Plan item: Work block/ })

  await pointerDrag(
    page,
    wakeRow.getByRole('button', { name: 'Drag to move item' }),
    workRow,
    'inside',
  )

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        return Boolean(work?.children?.some((item: { text: string }) => item.text === 'Wake up'))
      }),
    )
    .toBe(true)

  const nestedWakeRow = page.getByRole('listitem', { name: /Plan item: Wake up/ })
  await pointerDrag(
    page,
    nestedWakeRow.getByRole('button', { name: 'Drag to move item' }),
    workRow,
    'before',
  )

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const wakeIsTopLevel = plan?.items?.some((item: { text: string }) => item.text === 'Wake up')
        const wakeIsChild = work?.children?.some((item: { text: string }) => item.text === 'Wake up')
        return Boolean(wakeIsTopLevel && !wakeIsChild)
      }),
    )
    .toBe(true)
})

test('template items can be nested and un-nested with the drag handle', async ({ page }, testInfo) => {
  // Keep both template rows on-screen; auto-scroll has separate touch coverage.
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 393, height: 1600 })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const wakeRow = page.getByRole('listitem', { name: /Template item: Wake up/ })
  const workRow = page.getByRole('listitem', { name: /Template item: Work block/ })

  await pointerDrag(
    page,
    wakeRow.getByRole('button', { name: 'Drag to move template item' }),
    workRow,
    'inside',
  )

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const template = state.templates?.[0]
        const work = template?.items?.find((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text === 'Work block')
        return Boolean(work?.children?.some((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text === 'Wake up'))
      }),
    )
    .toBe(true)

  const nestedWakeRow = page.getByRole('listitem', { name: /Template item: Wake up/ })
  await pointerDrag(
    page,
    nestedWakeRow.getByRole('button', { name: 'Drag to move template item' }),
    workRow,
    'before',
  )

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const template = state.templates?.[0]
        const work = template?.items?.find((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text === 'Work block')
        const wakeIsTopLevel = template?.items?.some((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text === 'Wake up')
        const wakeIsChild = work?.children?.some((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text === 'Wake up')
        return Boolean(wakeIsTopLevel && !wakeIsChild)
      }),
    )
    .toBe(true)
})

test('tab indents a plan item only one level after a nested sibling', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const plan = state.plans?.[0]
    if (!plan) return

    plan.items.push({
      id: 'plan_item_later',
      text: 'Later',
      html: 'Later',
      done: false,
      startMinutes: null,
      endMinutes: null,
      children: [],
    })
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  const topLevelBeforeIndent = await topLevelTexts(page)
  expect(topLevelBeforeIndent).toContain('Later')

  await focusInputByValue(page, 'Later')
  await setCaretOffsetInFocusedEditor(page, 2)
  await page.keyboard.press('Tab')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const nestedWrite = work?.children?.find((item: { text: string }) => item.text === 'Write down next action')

        return {
          topLevel: plan?.items?.map((item: { text: string }) => item.text) ?? [],
          workChildren: work?.children?.map((item: { text: string }) => item.text) ?? [],
          writeChildren: nestedWrite?.children?.map((item: { text: string }) => item.text) ?? [],
        }
      }),
    )
    .toEqual({
      topLevel: topLevelBeforeIndent.filter((text) => text !== 'Later'),
      workChildren: ['Pick the first useful task', 'Write down next action', 'Later'],
      writeChildren: [],
    })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(2)
})

test('a Today task can hide and show its subtasks', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)

  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const plan = state.plans?.[0]
    if (!plan) return

    const workIndex = plan.items.findIndex((item: { text: string }) => item.text === 'Work block')
    plan.items.splice(workIndex + 1, 0, {
      id: 'plan_item_later',
      text: 'Later',
      html: 'Later',
      done: false,
      startMinutes: null,
      endMinutes: null,
      children: [],
    })
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  const workRow = page.locator('.plan-row').filter({ has: page.locator('[data-plan-text-focus-target]', { hasText: /^Work block$/ }) })
  const child = page.locator('[data-plan-text-focus-target]', { hasText: 'Pick the first useful task' })
  await expect(child).toBeVisible()
  await expect(page.locator('.plan-row', { hasText: 'Pick the first useful task' }).getByRole('button', { name: /subtasks/ })).toHaveCount(0)

  await workRow.getByRole('button', { name: 'Hide subtasks' }).click()
  await expect(child).toHaveCount(0)
  await expect(page.locator('.hidden-children-bar')).toBeVisible()

  await page.reload()
  await expect(child).toHaveCount(0)
  await workRow.getByRole('button', { name: 'Show 2 hidden subtasks' }).click()
  await expect(child).toBeVisible()
  await expect(page.locator('.hidden-children-bar')).toHaveCount(0)

  // Cmd+R toggles the focused task's subtasks, or folds a subtask's parent.
  await focusInputByValue(page, 'Work block')
  await page.keyboard.press('ControlOrMeta+R')
  await expect(child).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+R')
  await expect(child).toBeVisible()
  await focusInputByValue(page, 'Pick the first useful task')
  await page.keyboard.press('ControlOrMeta+R')
  await expect(child).toHaveCount(0)
  await expect(page.locator('[data-plan-text-input]', { hasText: /^Work block$/ })).toBeFocused()
  await page.keyboard.press('ControlOrMeta+R')
  await expect(child).toBeVisible()

  // A task indented under a collapsed parent reveals the subtasks so it stays visible.
  await workRow.getByRole('button', { name: 'Hide subtasks' }).click()
  await focusInputByValue(page, 'Later')
  await page.keyboard.press('Tab')
  await expect(child).toBeVisible()
  await expect(page.locator('[data-plan-text-input]', { hasText: 'Later' })).toBeFocused()
})

test('Cmd+R hides and shows the subtasks of every selected Today task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard selection is desktop-only')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const plan = state.plans?.[0]
    if (!plan) return

    const workIndex = plan.items.findIndex((item: { text: string }) => item.text === 'Work block')
    const item = (id: string, text: string, children: unknown[] = []) => ({
      id,
      text,
      html: text,
      done: false,
      startMinutes: null,
      endMinutes: null,
      children,
    })
    plan.items.splice(
      workIndex + 1,
      0,
      item('plan_item_plain', 'Plain'),
      item('plan_item_later', 'Later', [item('plan_item_later_child', 'Later child')]),
    )
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  const workChild = page.locator('[data-plan-text-focus-target]', { hasText: 'Pick the first useful task' })
  const laterChild = page.locator('[data-plan-text-focus-target]', { hasText: 'Later child' })
  const laterRow = page.locator('.plan-row').filter({ has: page.locator('[data-plan-text-focus-target]', { hasText: /^Later$/ }) })

  // Hide one parent first: a mixed selection hides every selected parent, and
  // selected subtasks without subtasks of their own are left alone.
  await laterRow.getByRole('button', { name: 'Hide subtasks' }).click()
  await expect(laterChild).toHaveCount(0)

  await focusInputByValue(page, 'Work block')
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(5)

  await page.keyboard.press('ControlOrMeta+R')
  await expect(workChild).toHaveCount(0)
  await expect(laterChild).toHaveCount(0)
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(3)

  await page.keyboard.press('ControlOrMeta+R')
  await expect(workChild).toBeVisible()
  await expect(laterChild).toBeVisible()
})

test('tab indents a template item only one level after a nested sibling', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const template = state.templates?.[0]
    if (!template) return

    template.items.push({
      id: 'template_item_later',
      startMinutes: null,
      endMinutes: null,
      options: [
        {
          id: 'option_later',
          text: 'Later',
          html: 'Later',
          probability: 100,
        },
      ],
      children: [],
    })
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await openView(page, 'Days')
  const topLevelBeforeIndent = await topLevelTemplateOptionTexts(page)
  expect(topLevelBeforeIndent).toContain('Later')

  await focusTemplateOptionByValue(page, 'Later')
  await setCaretOffsetInFocusedEditor(page, 2)
  await page.keyboard.press('Tab')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const template = state.templates?.[0]
        const itemText = (item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text ?? ''
        const work = template?.items?.find((item: { options?: Array<{ text: string }> }) => itemText(item) === 'Work block')
        const nestedWrite = work?.children?.find(
          (item: { options?: Array<{ text: string }> }) => itemText(item) === 'Write down next action',
        )

        return {
          topLevel: template?.items?.map(itemText) ?? [],
          workChildren: work?.children?.map(itemText) ?? [],
          writeChildren: nestedWrite?.children?.map(itemText) ?? [],
        }
      }),
    )
    .toEqual({
      topLevel: topLevelBeforeIndent.filter((text) => text !== 'Later'),
      workChildren: ['Pick the first useful task', 'Write down next action', 'Later'],
      writeChildren: [],
    })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(2)
})

test('shift-tab outdents a plan item without jumping below following siblings', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const topLevelBeforeOutdent = await topLevelTexts(page)
  const workIndex = topLevelBeforeOutdent.indexOf('Work block')
  expect(workIndex).toBeGreaterThanOrEqual(0)

  await focusInputByValue(page, 'Pick the first useful task')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.press('Shift+Tab')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const promoted = plan?.items?.find((item: { text: string }) => item.text === 'Pick the first useful task')

        return {
          topLevel: plan?.items?.map((item: { text: string }) => item.text) ?? [],
          workChildren: work?.children?.map((item: { text: string }) => item.text) ?? [],
          promotedChildren: promoted?.children?.map((item: { text: string }) => item.text) ?? [],
        }
      }),
    )
    .toEqual({
      topLevel: [
        ...topLevelBeforeOutdent.slice(0, workIndex + 1),
        'Pick the first useful task',
        ...topLevelBeforeOutdent.slice(workIndex + 1),
      ],
      workChildren: [],
      promotedChildren: ['Write down next action'],
    })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(4)
})

test('shift-tab outdents a template item without jumping below following siblings', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const topLevelBeforeOutdent = await topLevelTemplateOptionTexts(page)
  const workIndex = topLevelBeforeOutdent.indexOf('Work block')
  expect(workIndex).toBeGreaterThanOrEqual(0)

  await focusTemplateOptionByValue(page, 'Pick the first useful task')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.press('Shift+Tab')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const template = state.templates?.[0]
        const itemText = (item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text ?? ''
        const work = template?.items?.find((item: { options?: Array<{ text: string }> }) => itemText(item) === 'Work block')
        const promoted = template?.items?.find(
          (item: { options?: Array<{ text: string }> }) => itemText(item) === 'Pick the first useful task',
        )

        return {
          topLevel: template?.items?.map(itemText) ?? [],
          workChildren: work?.children?.map(itemText) ?? [],
          promotedChildren: promoted?.children?.map(itemText) ?? [],
        }
      }),
    )
    .toEqual({
      topLevel: [
        ...topLevelBeforeOutdent.slice(0, workIndex + 1),
        'Pick the first useful task',
        ...topLevelBeforeOutdent.slice(workIndex + 1),
      ],
      workChildren: [],
      promotedChildren: ['Write down next action'],
    })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(4)
})

test('adding plan time starts with a shallower timed item and after a same-level item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  for (const text of ['Wake up', 'Pick the first useful task', 'Write down next action']) {
    await focusInputByValue(page, text)
    await page.keyboard.press('Alt+Shift+t')
  }

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const pick = work?.children?.find((item: { text: string }) => item.text === 'Pick the first useful task')
        const write = work?.children?.find((item: { text: string }) => item.text === 'Write down next action')

        return {
          pick: [pick?.startMinutes, pick?.endMinutes],
          write: [write?.startMinutes, write?.endMinutes],
        }
      }),
    )
    .toEqual({
      pick: [540, 600],
      write: [600, 660],
    })
})

test('keyboard shortcuts add, adjust, and remove time while editing a plan item', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2030-01-15T08:00:00'))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)
  await expect(page.getByRole('heading', { name: 'Some Shortcuts' })).toHaveCount(0)

  await focusInputByValue(page, 'Pick the first useful task')

  await page.keyboard.press('t')
  await expect.poll(async () => activeInputValue(page)).toBe('tPick the first useful task')
  await page.keyboard.press('Backspace')
  await expect.poll(async () => activeInputValue(page)).toBe('Pick the first useful task')

  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])
  await expect.poll(async () => activeInputValue(page)).toBe('Pick the first useful task')

  await page.keyboard.press('Alt+[')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 600])

  await page.keyboard.press('ControlOrMeta+Shift+]')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 615])

  await page.keyboard.press('ControlOrMeta+Shift+[')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 600])

  await page.keyboard.press('ControlOrMeta+]')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 615])

  await page.keyboard.press('Alt+Shift+]')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 630])

  await page.keyboard.press('ControlOrMeta+[')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 615])

  await page.keyboard.press('Alt+Shift+[')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 600])

  await page.keyboard.press('Alt+]')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])

  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => planItemStoredTime(page, 'Pick the first useful task')).toEqual({
    startMinutes: null,
    endMinutes: null,
    timeHidden: null,
    hasTimeHiddenField: true,
  })
  await expect
    .poll(async () => planItemStoredTime(page, 'Wake up'))
    .toEqual({ startMinutes: null, endMinutes: null, timeHidden: null, hasTimeHiddenField: false })

  await page.reload()
  await focusInputByValue(page, 'Pick the first useful task')
  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])

  await page.keyboard.press('Alt+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts.getByText('Add fresh time / clear time from selected items', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Move selected start earlier / later', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Move selected end earlier / later', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Add fresh task time / clear time', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Move task start earlier / later', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Move task end earlier / later', { exact: true })).toBeVisible()
  await expect(shortcuts.getByText('Shift task time earlier / later', { exact: true })).toBeVisible()
})

test('time adjustment shortcuts on an untimed subtask adjust the nearest timed parent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard time shortcuts are desktop-only')
  await page.clock.setFixedTime(new Date('2030-01-15T08:00:00'))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Work block')
  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => (await planItemTimeRange(page, 'Work block'))?.[0]).toEqual(expect.any(Number))
  const [start, end] = (await planItemTimeRange(page, 'Work block')) as number[]

  await focusInputByValue(page, 'Pick the first useful task')
  await page.keyboard.press('Alt+Shift+]')
  await expect.poll(async () => planItemTimeRange(page, 'Work block')).toEqual([start + 15, end + 15])
  await page.keyboard.press('ControlOrMeta+]')
  await expect.poll(async () => planItemTimeRange(page, 'Work block')).toEqual([start + 15, end + 30])
  await expect
    .poll(async () => planItemStoredTime(page, 'Pick the first useful task'))
    .toMatchObject({ startMinutes: null, endMinutes: null })
})

test('removing time clears stored values, supports undo, and re-adds a fresh range', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2030-01-15T08:00:00'))
  test.skip(testInfo.project.name === 'mobile', 'The desktop alarm button is replaced by the mobile task menu')

  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Pick the first useful task')
  await page.keyboard.press('Alt+Shift+t')
  await page.keyboard.press('Alt+Shift+]')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([555, 615])

  await page.keyboard.press('Alt+Shift+t')
  const clearedTime = { startMinutes: null, endMinutes: null, timeHidden: null, hasTimeHiddenField: true }
  await expect.poll(async () => planItemStoredTime(page, 'Pick the first useful task')).toEqual(clearedTime)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([555, 615])
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(async () => planItemStoredTime(page, 'Pick the first useful task')).toEqual(clearedTime)
  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])

  await page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
    .getByTitle('Remove time', { exact: true }).click()
  await expect.poll(async () => planItemStoredTime(page, 'Pick the first useful task')).toEqual(clearedTime)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(async () => planItemStoredTime(page, 'Pick the first useful task')).toEqual(clearedTime)
  await page
    .getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
    .getByRole('button', { name: 'Add time range' })
    .click()
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])
})

test('day-template caret shortcuts change probability until the item has a time pill', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await focusTemplateOptionByValue(page, 'Pick the first useful task')
  const row = page.locator('[data-template-item-id]').filter({ has: page.getByRole('textbox', { name: 'Template item', exact: true }).filter({ hasText: 'Pick the first useful task' }) }).last()
  const probability = row.locator('input[type="range"]').first()
  for (const modifier of ['Alt+', 'Alt+Shift+', 'Meta+', 'Meta+Shift+']) {
    await page.keyboard.press(`${modifier}[`)
    await expect(probability).toHaveValue('95')
    await page.keyboard.press(`${modifier}]`)
    await expect(probability).toHaveValue('100')
  }
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([null, null])

  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])
  await page.keyboard.press('Alt+[')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 600])
  await page.keyboard.press('Meta+]')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([525, 615])
  await page.keyboard.press('Alt+Shift+]')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 630])
  await expect(probability).toHaveValue('100')

  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([null, null])
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 630])
  await page.getByRole('listitem', { name: /Template item: Pick the first useful task/ })
    .getByTitle('Remove time', { exact: true }).click()
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([null, null])
  await page.reload()
  await openView(page, 'Days')
  await focusTemplateOptionByValue(page, 'Pick the first useful task')
  await page.keyboard.press('Alt+Shift+t')
  await expect.poll(async () => templateItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])
})

test('selected timed day-template items move their time pills together', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const pickRow = page.getByRole('listitem', { name: /Template item: Pick the first useful task/ })
  const writeRow = page.getByRole('listitem', { name: /Template item: Write down next action/ })
  await pickRow.getByRole('button', { name: 'Add time range' }).click()
  await writeRow.getByRole('button', { name: 'Add time range' }).click()
  await expect.poll(async () => templateItemTimeRange(page, 'Write down next action')).toEqual([600, 660])

  await pickRow.getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.down('Shift')
  try {
    await writeRow.getByRole('button', { name: 'Select item' }).click()
  } finally {
    await page.keyboard.up('Shift')
  }

  await verticalDrag(page, pickRow.getByRole('button', { name: '10am' }), -20)
  await expect.poll(async () => [
    await templateItemTimeRange(page, 'Pick the first useful task'),
    await templateItemTimeRange(page, 'Write down next action'),
  ]).toEqual([[570, 630], [630, 690]])

  const probability = pickRow.locator('.option-stack > .option-row:first-child input[type="range"]')
  await page.keyboard.press(']')
  await expect.poll(async () => templateItemTimeRange(page, 'Write down next action')).toEqual([645, 690])
  await page.keyboard.press('Shift+[')
  await expect.poll(async () => templateItemTimeRange(page, 'Write down next action')).toEqual([645, 675])
  await expect(probability).toHaveValue('100')
})

test('adding time to deeper descendants reuses the previous timed task start', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    localStorage.clear()
    const date = new Date().toISOString().slice(0, 10)
    const item = (id: string, text: string, children: unknown[] = []) => ({
      id,
      text,
      html: text,
      done: false,
      startMinutes: null,
      endMinutes: null,
      children,
    })
    const state = {
      schemaVersion: 1,
      deviceId: 'test-device',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: date,
      templates: [],
      plans: [
        {
          id: 'plan_nested_time',
          date,
          dailyReminder: '',
          items: [
            item('parent', 'Parent', [
              item('child', 'Child', [item('grandchild', 'Grandchild')]),
              item('next_child', 'Next child'),
            ]),
          ],
        },
      ],
      goals: [],
      goalCompletions: [],
      operations: [],
    }

    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  for (const text of ['Parent', 'Child', 'Grandchild', 'Next child']) {
    await focusInputByValue(page, text)
    await page.keyboard.press('Alt+Shift+t')
  }

  await expect
    .poll(async () => ({
      parent: await planItemTimeRange(page, 'Parent'),
      child: await planItemTimeRange(page, 'Child'),
      grandchild: await planItemTimeRange(page, 'Grandchild'),
      nextChild: await planItemTimeRange(page, 'Next child'),
    }))
    .toEqual({
      parent: [540, 600],
      child: [540, 600],
      grandchild: [540, 600],
      nextChild: [600, 660],
    })
})

for (const side of ['start', 'end'] as const) {
  test(`dragging a time pill ${side} past the upper limit stays on the quarter-hour grid`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
    await page.goto('/')
    await page.evaluate((date) => {
      localStorage.clear()
      localStorage.setItem('balance.appState.v1', JSON.stringify({
        schemaVersion: 1,
        deviceId: 'test-device',
        localSequence: 0,
        historyRevision: 0,
        activePlanDate: date,
        templates: [],
        plans: [{
          id: 'plan_time_boundary', date, dailyReminder: '',
          items: [{ id: 'boundary-task', text: 'Boundary task', html: 'Boundary task', done: false,
            startMinutes: 2100, endMinutes: 2145, children: [] }],
        }],
        goals: [], goalCompletions: [], operations: [],
      }))
    }, todayISO())
    await page.reload()

    const row = page.getByRole('listitem', { name: /Plan item: Boundary task/ })
    await verticalDrag(page, row.locator(`.time-${side}-side .time-part`), -40)
    const expected = side === 'start' ? [2115, 2160] : [2100, 2160]
    await expect.poll(() => planItemTimeRange(page, 'Boundary task')).toEqual(expected)
    await expect(row.locator('.time-end-side .time-part')).toHaveText('12pm')
    await page.reload()
    await expect.poll(() => planItemTimeRange(page, 'Boundary task')).toEqual(expected)
  })
}

for (const mode of ['start', 'alt-start', 'end', 'selected-end'] as const) {
  test(`dragging ${mode} snaps off-grid times to the active modifier grid`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
    await page.goto('/')
    await page.evaluate((date) => {
      localStorage.clear()
      localStorage.setItem('balance.appState.v1', JSON.stringify({
        schemaVersion: 1, deviceId: 'test-device', localSequence: 0, historyRevision: 0,
        activePlanDate: date, templates: [],
        plans: [{ id: 'plan_grid_time', date, dailyReminder: '', items: [
          { id: 'grid-task', text: 'Grid task', html: 'Grid task', done: false,
            startMinutes: 545, endMinutes: 605, children: [] },
          { id: 'other-grid-task', text: 'Other grid task', html: 'Other grid task', done: false,
            startMinutes: 665, endMinutes: 725, children: [] },
        ] }],
        goals: [], goalCompletions: [], operations: [],
      }))
    }, todayISO())
    await page.reload()

    const row = page.getByRole('listitem', { name: /^Plan item: Grid task/ })
    if (mode === 'selected-end') {
      await row.getByRole('button', { name: 'Select item' }).click()
      await page.keyboard.down('Shift')
      await page.getByRole('listitem', { name: /^Plan item: Other grid task/ })
        .getByRole('button', { name: 'Select item' }).click()
      await page.keyboard.up('Shift')
    }
    const source = row.locator(`.time-${mode.endsWith('end') ? 'end' : 'start'}-side .time-part`)
    const box = await source.boundingBox()
    if (!box) throw new Error('Missing drag geometry')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (mode === 'alt-start') await page.keyboard.down('Alt')
    try {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y - 10)
      const ordinary = mode === 'start' || mode === 'selected-end' ? [555, 615]
        : mode === 'alt-start' ? [555, 605] : [545, 615]
      await expect.poll(() => planItemTimeRange(page, 'Grid task')).toEqual(ordinary)

      await page.keyboard.down('Shift')
      await page.mouse.move(x, y - 20)
      const fine = mode === 'start' || mode === 'selected-end' ? [555, 615]
        : mode === 'alt-start' ? [555, 605] : [545, 615]
      await expect.poll(() => planItemTimeRange(page, 'Grid task')).toEqual(fine)
      await page.mouse.move(x, y - 30)
      const fineNext = mode === 'start' || mode === 'selected-end' ? [560, 620]
        : mode === 'alt-start' ? [560, 605] : [545, 620]
      await expect.poll(() => planItemTimeRange(page, 'Grid task')).toEqual(fineNext)

      await page.keyboard.up('Shift')
      await page.mouse.move(x, y - 40)
      const coarse = mode === 'start' || mode === 'selected-end' ? [600, 660]
        : mode === 'alt-start' ? [585, 605] : [545, 660]
      await expect.poll(() => planItemTimeRange(page, 'Grid task')).toEqual(coarse)
      await page.mouse.up()
      if (mode === 'selected-end') {
        await expect.poll(() => planItemTimeRange(page, 'Other grid task')).toEqual([720, 780])
      }
      await page.reload()
      await expect.poll(() => planItemTimeRange(page, 'Grid task')).toEqual(coarse)
    } finally {
      await page.mouse.up()
      await page.keyboard.up('Shift')
      if (mode === 'alt-start') await page.keyboard.up('Alt')
    }
  })
}

for (const shift of [false, true]) {
  for (const side of ['start', 'end'] as const) {
    test(`dragging the ${side} time enforces a ${shift ? 5 : 15}-minute minimum`, async ({ page, isMobile }) => {
      test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
      await page.goto('/')
      await page.evaluate((date) => {
        localStorage.clear()
        localStorage.setItem('balance.appState.v1', JSON.stringify({
          schemaVersion: 1, deviceId: 'test-device', localSequence: 0, historyRevision: 0,
          activePlanDate: date, templates: [],
          plans: [{ id: 'plan_minimum_time', date, dailyReminder: '', items: [{
            id: 'minimum-task', text: 'Minimum task', html: 'Minimum task', done: false,
            startMinutes: 540, endMinutes: 570, children: [],
          }] }],
          goals: [], goalCompletions: [], operations: [],
        }))
      }, todayISO())
      await page.reload()

      const row = page.getByRole('listitem', { name: /Plan item: Minimum task/ })
      const source = row.locator(`.time-${side}-side .time-part`)
      const minimum = shift ? 5 : 15
      if (shift) await page.keyboard.down('Shift')
      try {
        const drag = (distance: number) => side === 'start'
          ? altVerticalDrag(page, source, -distance)
          : verticalDrag(page, source, distance)
        await drag(shift ? 50 : 10)
        const expected = side === 'start' ? [570 - minimum, 570] : [540, 540 + minimum]
        await expect.poll(() => planItemTimeRange(page, 'Minimum task')).toEqual(expected)

        // Crossing the minimum keeps the start fixed for Alt-drag, and moves
        // the whole minimum-duration block when dragging the end.
        await drag(10)
        const crossed = side === 'start' ? expected : [540 - minimum, 540]
        await expect.poll(() => planItemTimeRange(page, 'Minimum task')).toEqual(crossed)
        await page.reload()
        await expect.poll(() => planItemTimeRange(page, 'Minimum task')).toEqual(crossed)
      } finally {
        if (shift) await page.keyboard.up('Shift')
      }
    })
  }
}

test('modifiers pressed mid-drag apply without restarting the drag', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
  await page.goto('/')
  await page.evaluate((date) => {
    localStorage.clear()
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      schemaVersion: 1, deviceId: 'test-device', localSequence: 0, historyRevision: 0,
      activePlanDate: date, templates: [],
      plans: [{ id: 'plan_live_modifiers', date, dailyReminder: '', items: [
        { id: 'live-task', text: 'Live task', html: 'Live task', done: false,
          startMinutes: 540, endMinutes: 600, children: [] },
        { id: 'other-live-task', text: 'Other live task', html: 'Other live task', done: false,
          startMinutes: 660, endMinutes: 720, children: [] },
      ] }],
      goals: [], goalCompletions: [], operations: [],
    }))
  }, todayISO())
  await page.reload()

  const row = page.getByRole('listitem', { name: /^Plan item: Live task/ })
  await row.getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.down('Shift')
  await page.getByRole('listitem', { name: /^Plan item: Other live task/ })
    .getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.up('Shift')

  const box = await row.locator('.time-start-side .time-part').boundingBox()
  if (!box) throw new Error('Missing drag geometry')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  try {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 20)
    await expect.poll(() => planItemTimeRange(page, 'Live task')).toEqual([570, 630])
    await expect.poll(() => planItemTimeRange(page, 'Other live task')).toEqual([690, 750])

    // Alt without moving: only this start changes, and the rest of the
    // selection returns to where the drag began.
    await page.keyboard.down('Alt')
    await expect.poll(() => planItemTimeRange(page, 'Live task')).toEqual([570, 600])
    await expect.poll(() => planItemTimeRange(page, 'Other live task')).toEqual([660, 720])

    // Shift without moving switches to the 5-minute grid.
    await page.keyboard.down('Shift')
    await expect.poll(() => planItemTimeRange(page, 'Live task')).toEqual([550, 600])

    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await expect.poll(() => planItemTimeRange(page, 'Live task')).toEqual([570, 630])
    await expect.poll(() => planItemTimeRange(page, 'Other live task')).toEqual([690, 750])
    await page.mouse.up()
  } finally {
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
  }
})

test('alt-dragging a plan start time changes only the start time', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const pickRow = page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
  await pickRow.getByRole('button', { name: 'Add time range' }).click()

  await altVerticalDrag(page, pickRow.getByRole('button', { name: '9am' }), -20)

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const pick = work?.children?.find((item: { text: string }) => item.text === 'Pick the first useful task')

        return [pick?.startMinutes, pick?.endMinutes]
      }),
    )
    .toEqual([570, 600])
})

test('clicking and dragging a desktop time request native haptics', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Desktop time controls are replaced by the mobile time editor')

  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const pickRow = page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
  await pickRow.getByRole('button', { name: 'Add time range' }).click()
  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      isTauri?: boolean
      balanceNativeHaptics?: string[]
      __TAURI_INTERNALS__?: {
        metadata: { currentWindow: { label: string }; currentWebview: { label: string } }
        invoke: (command: string) => Promise<unknown>
      }
    }
    testWindow.isTauri = true
    testWindow.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: async (command) => {
        testWindow.balanceNativeHaptics = [...(testWindow.balanceNativeHaptics ?? []), command]
        return command === 'begin_haptic_drag' || command === 'perform_alignment_haptic'
      },
    }
  })

  const startTime = pickRow.getByRole('button', { name: '9am' })
  await startTime.click()

  await expect.poll(() => page.evaluate(
    () => (window as typeof window & { balanceNativeHaptics?: string[] }).balanceNativeHaptics ?? [],
  )).toEqual(['begin_haptic_drag', 'perform_alignment_haptic', 'end_haptic_drag'])

  await page.evaluate(() => {
    (window as typeof window & { balanceNativeHaptics?: string[] }).balanceNativeHaptics = []
  })
  await verticalDrag(page, startTime, -10)

  await expect.poll(() => page.evaluate(
    () => (window as typeof window & { balanceNativeHaptics?: string[] }).balanceNativeHaptics ?? [],
  )).toEqual([
    'begin_haptic_drag',
    'perform_alignment_haptic',
    'perform_alignment_haptic',
    'end_haptic_drag',
  ])
})

test('clicking a desktop time leaves already-enabled system haptics unchanged', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Desktop time controls are replaced by the mobile time editor')

  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const pickRow = page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
  await pickRow.getByRole('button', { name: 'Add time range' }).click()
  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      isTauri?: boolean
      balanceNativeHaptics?: string[]
      __TAURI_INTERNALS__?: {
        metadata: { currentWindow: { label: string }; currentWebview: { label: string } }
        invoke: (command: string) => Promise<unknown>
      }
    }
    testWindow.isTauri = true
    testWindow.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: async (command) => {
        testWindow.balanceNativeHaptics = [...(testWindow.balanceNativeHaptics ?? []), command]
        return command === 'perform_alignment_haptic'
      },
    }
  })

  await pickRow.getByRole('button', { name: '9am' }).click()

  await expect.poll(() => page.evaluate(
    () => (window as typeof window & { balanceNativeHaptics?: string[] }).balanceNativeHaptics ?? [],
  )).toEqual(['begin_haptic_drag', 'perform_alignment_haptic'])
})

test('dragging app sliders requests native haptics except for notes writing space', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'This verifies macOS-style desktop slider feedback')

  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      isTauri?: boolean
      balanceNativeHaptics?: string[]
      __TAURI_INTERNALS__?: {
        metadata: { currentWindow: { label: string }; currentWebview: { label: string } }
        invoke: (command: string) => Promise<unknown>
      }
    }
    testWindow.isTauri = true
    testWindow.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: async (command) => {
        if (command === 'perform_alignment_haptic') {
          testWindow.balanceNativeHaptics = [...(testWindow.balanceNativeHaptics ?? []), command]
          return true
        }
        return null
      },
    }
  })

  const hapticCount = () => page.evaluate(
    () => (window as typeof window & { balanceNativeHaptics?: string[] }).balanceNativeHaptics?.length ?? 0,
  )

  await openView(page, 'Days')
  await dragRangeToRatio(page, page.getByLabel('Probability', { exact: true }).first(), 0.45)
  await expect.poll(hapticCount).toBeGreaterThan(0)
  const dayTemplateHaptics = await hapticCount()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await dragRangeToRatio(page, page.getByLabel('Appearance probability').first(), 0.5)
  await expect.poll(hapticCount).toBeGreaterThan(dayTemplateHaptics)

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  const editor = page.locator('.lexical-note-editor .note-text').first()
  await editor.fill(Array.from({ length: 80 }, (_, index) => `Long note line ${index + 1}`).join('\n'))
  await page.locator('.workspace').evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  const notesSlider = page.getByLabel('Bottom writing space')
  await expect(notesSlider).toBeVisible()
  const hapticsBeforeNotesDrag = await hapticCount()
  await dragRangeToRatio(page, notesSlider, 0.8)
  expect(await hapticCount()).toBe(hapticsBeforeNotesDrag)
})

test('quick repeated plan time drags undo as one entry', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const pickRow = page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
  await pickRow.getByRole('button', { name: 'Add time range' }).click()

  await verticalDrag(page, pickRow.getByRole('button', { name: '9am' }), -10)
  await verticalDrag(page, pickRow.getByRole('button', { name: '9:15am' }), -10)

  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([570, 630])

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([540, 600])

  await page.keyboard.press('Meta+Shift+Z')
  await expect.poll(async () => planItemTimeRange(page, 'Pick the first useful task')).toEqual([570, 630])
})

test('dragging a selected plan end time shifts selected timed tasks together', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mobile uses a time editor rather than desktop time dragging')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const pickRow = page.getByRole('listitem', { name: /Plan item: Pick the first useful task/ })
  const writeRow = page.getByRole('listitem', { name: /Plan item: Write down next action/ })

  await pickRow.getByRole('button', { name: 'Add time range' }).click()
  await writeRow.getByRole('button', { name: 'Add time range' }).click()

  await pickRow.getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.down('Shift')
  try {
    await writeRow.getByRole('button', { name: 'Select item' }).click()
  } finally {
    await page.keyboard.up('Shift')
  }

  await verticalDrag(page, pickRow.getByRole('button', { name: '10am' }), -20)

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const work = plan?.items?.find((item: { text: string }) => item.text === 'Work block')
        const pick = work?.children?.find((item: { text: string }) => item.text === 'Pick the first useful task')
        const write = work?.children?.find((item: { text: string }) => item.text === 'Write down next action')

        return {
          pick: [pick?.startMinutes, pick?.endMinutes],
          write: [write?.startMinutes, write?.endMinutes],
        }
      }),
    )
    .toEqual({
      pick: [570, 630],
      write: [630, 690],
    })
})

test('adding template time starts with the nearest shallower timed item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await page.getByRole('listitem', { name: /Template item: Wake up/ }).getByRole('button', { name: 'Add time range' }).click()
  await page
    .getByRole('listitem', { name: /Template item: Pick the first useful task/ })
    .getByRole('button', { name: 'Add time range' })
    .click()

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const template = state.templates?.[0]
        const itemText = (item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text ?? ''
        const work = template?.items?.find((item: { options?: Array<{ text: string }> }) => itemText(item) === 'Work block')
        const pick = work?.children?.find((item: { options?: Array<{ text: string }> }) => itemText(item) === 'Pick the first useful task')

        return {
          pick: [pick?.startMinutes, pick?.endMinutes],
        }
      }),
    )
    .toEqual({
      pick: [540, 600],
    })
})

test('template time warnings cover sibling overlaps and ancestor boundaries', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    localStorage.clear()
    const now = new Date().toISOString()
    const option = (id: string, text: string) => ({ id, text, html: text, probability: 100 })
    const item = (
      id: string,
      text: string,
      startMinutes: number,
      endMinutes: number,
      children: unknown[] = [],
    ) => ({
      id,
      startMinutes,
      endMinutes,
      options: [option(`option_${id}`, text)],
      children,
    })

    const state = {
      schemaVersion: 1,
      deviceId: 'test-device',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: new Date().toISOString().slice(0, 10),
      templates: [
        {
          id: 'template_overlap',
          name: 'Overlap rules',
          createdAt: now,
          updatedAt: now,
          items: [
            item('parent', 'Parent', 540, 720, [
              item('early_child', 'Child starting early', 480, 510),
              item('child', 'Child', 600, 660, [item('deep', 'Deep child ending late', 630, 750)]),
              item('late_child', 'Child ending late', 660, 750),
            ]),
            item('overlap', 'Overlapping sibling', 690, 750),
            item('later', 'Later sibling', 780, 840),
            item('uneven', 'Uneven time width', 1320, 1350),
            item('uneven_next', 'Overlapping uneven sibling', 1335, 1395),
          ],
        },
      ],
      plans: [],
      goals: [],
      goalCompletions: [],
      operations: [],
    }

    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await openView(page, 'Days')

  const childTime = page.getByRole('listitem', { name: 'Template item: Child', exact: true }).getByLabel('Time range')
  const earlyChildTime = page
    .getByRole('listitem', { name: 'Template item: Child starting early', exact: true })
    .getByLabel('Time range')
  const parentTime = page.getByRole('listitem', { name: 'Template item: Parent', exact: true }).getByLabel('Time range')
  const deepTime = page
    .getByRole('listitem', { name: 'Template item: Deep child ending late', exact: true })
    .getByLabel('Time range')
  const lateChildTime = page
    .getByRole('listitem', { name: 'Template item: Child ending late', exact: true })
    .getByLabel('Time range')
  const overlapTime = page
    .getByRole('listitem', { name: 'Template item: Overlapping sibling', exact: true })
    .getByLabel('Time range')
  const laterTime = page
    .getByRole('listitem', { name: 'Template item: Later sibling', exact: true })
    .getByLabel('Time range')
  const unevenTime = page
    .getByRole('listitem', { name: 'Template item: Uneven time width', exact: true })
    .getByLabel('Time range')

  await expect(parentTime.getByRole('button', { name: '9am' })).not.toHaveClass(/warning/)
  await expect(parentTime.getByRole('button', { name: '12pm' })).toHaveClass(/warning/)
  await expect(parentTime).toHaveClass(/warning-end/)
  await expect(parentTime).not.toHaveClass(/warning-start/)
  await expect(parentTime).toHaveAttribute('title', 'This time ends after the next timed item starts')
  await expect(childTime.locator('.time-part.warning')).toHaveCount(0)
  await expect(earlyChildTime.getByRole('button', { name: '8am' })).toHaveClass(/warning/)
  await expect(earlyChildTime.getByRole('button', { name: '8:30am' })).not.toHaveClass(/warning/)
  await expect(earlyChildTime).toHaveClass(/warning-start/)
  await expect(earlyChildTime).not.toHaveClass(/warning-end/)
  await expect(earlyChildTime).toHaveAttribute('title', 'This time starts before a parent or ancestor starts')
  await expect(deepTime.getByRole('button', { name: '10:30am' })).not.toHaveClass(/warning/)
  await expect(deepTime.getByRole('button', { name: '12:30pm' })).toHaveClass(/warning/)
  await expect(deepTime).toHaveAttribute('title', 'This time ends after a parent or ancestor ends')
  await expect(lateChildTime.getByRole('button', { name: '11am' })).not.toHaveClass(/warning/)
  await expect(lateChildTime.getByRole('button', { name: '12:30pm' })).toHaveClass(/warning/)
  await expect(lateChildTime).toHaveAttribute('title', 'This time ends after a parent or ancestor ends')
  await expect(overlapTime.getByRole('button', { name: '11:30am' })).toHaveClass(/warning/)
  await expect(overlapTime.getByRole('button', { name: '12:30pm' })).not.toHaveClass(/warning/)
  await expect(overlapTime).toHaveClass(/warning-start/)
  await expect(overlapTime).not.toHaveClass(/warning-end/)
  await expect(overlapTime).toHaveAttribute('title', 'This time starts before the previous timed item ends')
  await expect(laterTime.locator('.time-part.warning')).toHaveCount(0)
  await expect(unevenTime).toHaveClass(/warning-end/)
  await expect(unevenTime).not.toHaveClass(/warning-start/)
})

test('plan item text fields support arrow focus and option-arrow sibling moves', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('ArrowDown')

  const focusedAfterDown = await activeInputValue(page)
  expect(focusedAfterDown).not.toBe('Wake up')

  await page.keyboard.press('ArrowUp')
  expect(await activeInputValue(page)).toBe('Wake up')

  await page.keyboard.press('Alt+ArrowDown')
  expect(await activeInputValue(page)).toBe('Wake up')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.plans?.[0]?.items?.[1]?.text
      }),
    )
    .toBe('Wake up')

  await focusInputByValue(page, 'Work block')
  await page.keyboard.press('Alt+ArrowUp')
  expect(await activeInputValue(page)).toBe('Work block')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.[0]
        const workIndex = plan?.items?.findIndex((item: { text: string }) => item.text === 'Work block')
        const work = plan?.items?.[workIndex]
        return {
          workIndex,
          childCount: work?.children?.length,
        }
      }),
    )
    .toEqual({ workIndex: 1, childCount: 2 })
})

test('holding option-arrow rapidly moves a task and option-up pauses once before checked siblings', async ({ page }) => {
  await seedPlanTree(page, [
    { id: 'done_1', text: 'Earlier done', done: true, children: [] },
    { id: 'done_2', text: 'Latest done', done: true, children: [] },
    { id: 'next_1', text: 'Next one', children: [] },
    { id: 'next_2', text: 'Next two', children: [] },
    { id: 'moving', text: 'Just completed', children: [] },
  ])
  await focusInputByValue(page, 'Just completed')

  await page.keyboard.down('Alt')
  await page.keyboard.down('ArrowUp')
  await page.keyboard.down('ArrowUp')
  await page.keyboard.down('ArrowUp')

  await expect.poll(() => topLevelPlanItemTexts(page)).toEqual([
    'Earlier done',
    'Latest done',
    'Just completed',
    'Next one',
    'Next two',
  ])

  await page.keyboard.up('ArrowUp')
  await page.keyboard.down('ArrowUp')
  await page.keyboard.down('ArrowUp')
  await page.keyboard.up('ArrowUp')
  await page.keyboard.up('Alt')

  await expect.poll(() => topLevelPlanItemTexts(page)).toEqual([
    'Just completed',
    'Earlier done',
    'Latest done',
    'Next one',
    'Next two',
  ])

  await page.keyboard.down('Alt')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.up('ArrowDown')
  await page.keyboard.up('Alt')

  await expect.poll(() => topLevelPlanItemTexts(page)).toEqual([
    'Earlier done',
    'Latest done',
    'Next one',
    'Next two',
    'Just completed',
  ])
})

test('option-arrow keeps a moved item and two surrounding rows visible', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Desktop workspace scrolling is covered separately from window scrolling')

  const texts = Array.from({ length: 20 }, (_, index) => `Move row ${index + 1}`)
  await seedPlanItems(page, texts)
  await focusInputByValue(page, texts[0])

  for (let index = 0; index < 10; index += 1) await page.keyboard.press('Alt+ArrowDown')

  await expect.poll(async () => activeInputValue(page)).toBe(texts[0])
  await expect
    .poll(() =>
      page.evaluate((movedText) => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-plan-item-id]'))
        const movedIndex = rows.findIndex((row) => row.textContent?.includes(movedText))
        const workspace = document.querySelector<HTMLElement>('.workspace')
        if (movedIndex < 2 || movedIndex + 2 >= rows.length || !workspace) return null

        const viewport = workspace.getBoundingClientRect()
        return {
          scrolled: workspace.scrollTop > 0,
          twoAboveVisible: rows[movedIndex - 2].getBoundingClientRect().top >= viewport.top - 1,
          twoBelowVisible: rows[movedIndex + 2].getBoundingClientRect().bottom <= viewport.bottom + 1,
        }
      }, texts[0]),
    )
    .toEqual({ scrolled: true, twoAboveVisible: true, twoBelowVisible: true })
})

test('today scroll position survives a reload', async ({ page }) => {
  const texts = Array.from({ length: 50 }, (_, index) => `Reload row ${index + 1}`)
  await seedPlanItems(page, texts)

  const scrollTop = () =>
    page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>('.workspace')
      return window.innerWidth <= 760 ? window.scrollY : (workspace?.scrollTop ?? 0)
    })
  const targetScrollTop = await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('.workspace')
    const target = 620
    if (window.innerWidth <= 760) {
      const top = Math.min(target, document.documentElement.scrollHeight - window.innerHeight)
      window.scrollTo(0, top)
      return top
    }
    if (!workspace) return 0
    const top = Math.min(target, workspace.scrollHeight - workspace.clientHeight)
    workspace.scrollTop = top
    return top
  })
  expect(targetScrollTop).toBeGreaterThan(0)
  await expect.poll(scrollTop).toBe(targetScrollTop)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance:workspaceViewState') || 'null')
        const todayEntry = Object.entries(state?.scrollPositionsByPage ?? {}).find(([key]) => key.startsWith('today:'))
        return todayEntry?.[1] ?? null
      }),
    )
    .toBe(targetScrollTop)

  await page.reload()

  await expect(page.locator('[data-plan-text-input]').first()).toBeVisible()
  await expect.poll(scrollTop).toBe(targetScrollTop)
})

test('returning to Today keeps the selected day and its scroll position', async ({ page }, testInfo) => {
  const texts = Array.from({ length: 50 }, (_, index) => `Return row ${index + 1}`)
  await seedPlanItems(page, texts)

  const currentDate = await page.locator('.today-date-input').inputValue()
  const selectedDate = addDays(currentDate, -1)
  // Wait for the opening task focus to be saved so it can be dropped below.
  // Mobile only scrolls to the task, so it has no focus to save.
  if (testInfo.project.name !== 'mobile') {
    await expect.poll(() => page.evaluate(() => localStorage.getItem('balance:todayItemPositions'))).not.toBeNull()
  }
  await page.evaluate((date) => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) || '{}')
    state.activePlanDate = date
    state.plans[0].date = date
    localStorage.setItem(key, JSON.stringify(state))
    // The moved plan keeps its id, so drop the task focused when it was today.
    localStorage.removeItem('balance:todayItemPositions')
  }, selectedDate)
  await page.reload()
  await expect(page.locator('.today-date-input')).toHaveValue(selectedDate)

  const scrollTop = () =>
    page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>('.workspace')
      return window.innerWidth <= 760 ? window.scrollY : (workspace?.scrollTop ?? 0)
    })
  const targetScrollTop = await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('.workspace')
    const target = 620
    if (window.innerWidth <= 760) {
      const top = Math.min(target, document.documentElement.scrollHeight - window.innerHeight)
      window.scrollTo(0, top)
      return top
    }
    if (!workspace) return 0
    const top = Math.min(target, workspace.scrollHeight - workspace.clientHeight)
    workspace.scrollTop = top
    return top
  })
  expect(targetScrollTop).toBeGreaterThan(0)
  await expect.poll(scrollTop).toBe(targetScrollTop)

  await page.keyboard.press('Alt+N')
  await expect(page.getByRole('heading', { name: 'Notes', exact: true }).first()).toBeVisible()

  await page.keyboard.press('Alt+T')
  await expect(page.locator('.today-date-input')).toHaveValue(selectedDate)
  await expect.poll(scrollTop).toBe(targetScrollTop)

  await page.keyboard.press('Alt+T')
  await expect(page.locator('.today-date-input')).toHaveValue(currentDate)
})

test('returning to Today keeps its scroll position when the caret is off screen', async ({ page }) => {
  const texts = Array.from({ length: 50 }, (_, index) => `Caret row ${index + 1}`)
  await seedPlanItems(page, texts)

  await focusInputByValue(page, 'Caret row 1')
  await setCaretOffsetInFocusedEditor(page, 3)

  const scrollTop = () =>
    page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>('.workspace')
      return window.innerWidth <= 760 ? window.scrollY : (workspace?.scrollTop ?? 0)
    })
  const targetScrollTop = await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('.workspace')
    if (window.innerWidth <= 760) {
      const top = document.documentElement.scrollHeight - window.innerHeight
      window.scrollTo(0, top)
      return top
    }
    if (!workspace) return 0
    const top = workspace.scrollHeight - workspace.clientHeight
    workspace.scrollTop = top
    return top
  })
  expect(targetScrollTop).toBeGreaterThan(400)
  await expect.poll(scrollTop).toBe(targetScrollTop)

  await page.keyboard.press('Alt+N')
  await expect(page.getByRole('heading', { name: 'Notes', exact: true }).first()).toBeVisible()
  await page.keyboard.press('Alt+T')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'Caret row 1', caretOffset: 3 })
  await page.waitForTimeout(200)
  expect(await scrollTop()).toBe(targetScrollTop)
})

test('plan item text fields support left and right boundary focus', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const topLevel = await topLevelTexts(page)
  await focusInputByValue(page, topLevel[0])
  await setCaretOffsetInFocusedEditor(page, topLevel[0].length)
  await page.keyboard.press('ArrowRight')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: topLevel[1], caretOffset: 0 })

  await page.keyboard.press('ArrowLeft')
  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: topLevel[0], caretOffset: topLevel[0].length })

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 'Work block'.length)
  await page.keyboard.press('ArrowRight')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'Pick the first useful task', caretOffset: 0 })

  await page.keyboard.press('ArrowLeft')
  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'Work block', caretOffset: 'Work block'.length })
})

test('vertical arrow keeps navigating after arrowing into an adjacent item', async ({ page }) => {
  // Regression: arrowing into an item places the caret at an element boundary
  // (selectNodeContents + collapse), whose getBoundingClientRect reports an
  // empty rect. That broke the boundary-line check, so the very next vertical
  // arrow in the opposite direction did nothing until Left/Right nudged the
  // caret back into a text node.
  await seedPlanItems(page, ['Alpha', 'Bravo', 'Charlie'])

  // Arrow UP into the previous item, then DOWN must return to where we started.
  await focusInputByValue(page, 'Bravo')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('ArrowUp')
  expect(await activeInputValue(page)).toBe('Alpha')
  await page.keyboard.press('ArrowDown')
  expect(await activeInputValue(page)).toBe('Bravo')

  // And the mirror image: arrow DOWN into the next item, then UP returns.
  await focusInputByValue(page, 'Bravo')
  await setCaretOffsetInFocusedEditor(page, 'Bravo'.length)
  await page.keyboard.press('ArrowDown')
  expect(await activeInputValue(page)).toBe('Charlie')
  await page.keyboard.press('ArrowUp')
  expect(await activeInputValue(page)).toBe('Bravo')
})

test('ArrowUp stays within a multi-line plan item when the caret is on a blank line', async ({ page }) => {
  await seedPlanItems(page, ['Previous', 'TopBottom', 'Next'])

  await focusInputByValue(page, 'TopBottom')
  await page.evaluate(() => {
    const editor = document.activeElement
    if (!(editor instanceof HTMLDivElement)) throw new Error('Expected a focused plan item editor')

    editor.innerHTML = 'Top<br><br>Bottom'
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))

    const range = document.createRange()
    range.setStart(editor, 2)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })

  await page.keyboard.press('ArrowUp')

  expect(await activeInputValue(page)).toBe('TopBottom')

  await page.keyboard.press('ArrowUp')
  expect(await activeInputValue(page)).toBe('Previous')
})

test('shift vertical arrows select multiline plan text until the caret reaches an edge line', async ({ page }) => {
  await seedPlanItems(page, ['Previous', 'TopMiddleBottom', 'Next'])

  await focusInputByValue(page, 'TopMiddleBottom')
  await page.evaluate(() => {
    const editor = document.activeElement
    if (!(editor instanceof HTMLDivElement)) throw new Error('Expected a focused plan item editor')
    editor.innerHTML = 'Top<br>Middle<br>Bottom'
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  })

  // Shift+Up/Down on the middle line retain native contenteditable selection.
  for (const key of ['Shift+ArrowUp', 'Shift+ArrowDown']) {
    await setCaretOffsetInFocusedEditor(page, 6)
    await page.keyboard.press(key)
    await expect.poll(async () => selectedText(page)).toMatch(/\S/)
    await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(0)
  }

  // Once the caret is on the last/first visual line, the same shortcuts retain
  // their whole-task selection behavior.
  await setCaretOffsetInFocusedEditor(page, 11)
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Escape')
  await focusInputByValue(page, 'TopMiddleBottom')
  await setCaretOffsetInFocusedEditor(page, 2)
  await page.keyboard.press('Shift+ArrowUp')
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(2)
})

test('holding command-shift keeps extending whole-item selection in either direction', async ({ page }) => {
  const texts = ['First', 'Second', 'Third', 'Fourth']
  await seedPlanItems(page, texts)

  await focusInputByValue(page, texts[0])
  await page.keyboard.down('Meta')
  await page.keyboard.down('Shift')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.up('Shift')
  await page.keyboard.up('Meta')
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(4)

  await page.keyboard.press('Escape')
  await focusInputByValue(page, texts[3])
  await page.keyboard.down('Meta')
  await page.keyboard.down('Shift')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.up('Shift')
  await page.keyboard.up('Meta')
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(4)
})

test('shift-clicking a task extends an existing whole-item selection to it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Shift-click selection is a desktop interaction')
  const texts = ['First', 'Second', 'Third', 'Fourth', 'Fifth']
  await seedPlanItems(page, texts)
  const selectedRows = page.locator('[data-plan-item-id].selected')

  await focusInputByValue(page, texts[2])
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Shift+ArrowUp')
  await expect(selectedRows).toHaveCount(2)

  await page.locator('[data-rich-text-input]').filter({ hasText: texts[4] }).click({ modifiers: ['Shift'] })
  await expect(selectedRows).toHaveCount(4)
  await expect(page.locator('[data-plan-item-id].selected [data-rich-text-input]')).toHaveText(texts.slice(1))
})

test('shift vertical arrows scroll the moving end of a whole-item selection into view', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Whole-item keyboard range selection is a desktop interaction')
  const texts = Array.from({ length: 30 }, (_, index) => `Task ${index + 1}`)
  await page.setViewportSize({ width: 1000, height: 500 })
  await seedPlanItems(page, texts)

  const workspace = page.locator('.workspace')
  const firstRow = page.locator('[data-plan-item-id="item_0"]')
  const lastRow = page.locator('[data-plan-item-id="item_29"]')
  await expect(lastRow).not.toBeInViewport()

  await focusInputByValue(page, texts[0])
  await page.keyboard.down('Shift')
  for (let index = 1; index < texts.length; index += 1) await page.keyboard.press('ArrowDown')
  await page.keyboard.up('Shift')

  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(texts.length)
  await expect(lastRow).toBeInViewport()
  await expect.poll(() => workspace.evaluate((element) =>
    Math.abs(element.scrollTop - (element.scrollHeight - element.clientHeight)) <= 1,
  )).toBe(true)

  await page.keyboard.press('Escape')
  await focusInputByValue(page, texts.at(-1)!)
  await page.keyboard.down('Shift')
  for (let index = texts.length - 1; index > 0; index -= 1) await page.keyboard.press('ArrowUp')
  await page.keyboard.up('Shift')

  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(texts.length)
  await expect(firstRow).toBeInViewport()
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0)
})

test('shift down extends a selection from the penultimate soft-wrapped line to the item end', async ({ page }) => {
  const text = Array.from({ length: 34 }, (_, index) => `word${index + 1}`).join(' ')
  await seedPlanItems(page, ['Previous', text, 'Next'])
  await focusInputByValue(page, text)

  const layout = await page.evaluate(() => {
    const editor = document.activeElement
    const textNode = editor?.firstChild
    if (!(editor instanceof HTMLDivElement) || !(textNode instanceof Text)) {
      throw new Error('Expected a focused plain-text plan item editor')
    }

    editor.style.width = '220px'
    editor.style.flex = '0 0 220px'

    const lines = new Map<number, { offsets: number[]; left: number; right: number }>()
    for (let offset = 0; offset < textNode.length; offset += 1) {
      const probe = document.createRange()
      probe.setStart(textNode, offset)
      probe.setEnd(textNode, offset + 1)
      const rect = probe.getBoundingClientRect()
      const top = Math.round(rect.top)
      const line = lines.get(top) ?? { offsets: [], left: rect.left, right: rect.right }
      line.offsets.push(offset)
      line.left = Math.min(line.left, rect.left)
      line.right = Math.max(line.right, rect.right)
      lines.set(top, line)
    }

    const visualLines = Array.from(lines.values())
    if (visualLines.length < 5) throw new Error(`Expected at least five visual lines, got ${visualLines.length}`)
    const penultimate = visualLines[visualLines.length - 2]
    const last = visualLines[visualLines.length - 1]
    const caretOffset = penultimate.offsets[Math.floor(penultimate.offsets.length / 2)]

    const caret = document.createRange()
    caret.setStart(textNode, caretOffset)
    caret.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(caret)

    return {
      caretOffset,
      lineCount: visualLines.length,
      penultimateWidth: penultimate.right - penultimate.left,
      lastWidth: last.right - last.left,
    }
  })

  expect(layout.lineCount).toBeGreaterThanOrEqual(5)
  expect(layout.penultimateWidth).toBeGreaterThan(layout.lastWidth)

  await page.keyboard.press('Meta+Shift+ArrowRight')
  const lineSelection = await selectedText(page)
  expect(lineSelection.length).toBeGreaterThan(0)
  expect(lineSelection.length).toBeLessThan(text.length - layout.caretOffset)

  await page.keyboard.press('Shift+ArrowDown')

  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(0)
  await expect.poll(async () => selectedText(page)).toBe(text.slice(layout.caretOffset))
})

test('template item text fields support arrow focus and option-arrow sibling moves', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await focusTemplateOptionByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 'Wake up'.length)
  await page.keyboard.press('ArrowDown')

  const focusedAfterDown = await activeTemplateOptionValue(page)
  expect(focusedAfterDown).not.toBe('Wake up')

  await page.keyboard.press('ArrowUp')
  expect(await activeTemplateOptionValue(page)).toBe('Wake up')

  const initialOrder = await topLevelTemplateOptionTexts(page)
  const movedOrder = [initialOrder[1], initialOrder[0], ...initialOrder.slice(2)]

  await page.keyboard.press('Alt+ArrowDown')
  expect(await activeTemplateOptionValue(page)).toBe('Wake up')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual(movedOrder)

  await page.keyboard.press('Alt+ArrowUp')
  expect(await activeTemplateOptionValue(page)).toBe('Wake up')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual(initialOrder)
})

test('checking a plan item moves the desktop caret to the task beneath it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile checkbox taps deliberately dismiss task editing')
  await seedPlanItems(page, ['First task', 'Second task', 'Third task'])
  const firstCheckbox = page.getByRole('listitem', { name: 'Plan item: First task' }).getByRole('checkbox')
  const secondCheckbox = page.getByRole('listitem', { name: 'Plan item: Second task' }).getByRole('checkbox')

  await firstCheckbox.check()

  await expect(firstCheckbox).toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')

  await page.keyboard.press('Meta+D')

  await expect(secondCheckbox).toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('Third task')
})

test('checking a parent moves the desktop caret past all of its descendants', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile checkbox taps deliberately dismiss task editing')
  await seedPlanTree(page, [
    {
      id: 'parent',
      text: 'Parent task',
      children: [
        {
          id: 'child-group',
          text: 'Child group',
          children: [{ id: 'grandchild', text: 'Grandchild', children: [] }],
        },
        { id: 'direct-child', text: 'Direct child', children: [] },
      ],
    },
    { id: 'task-below', text: 'Task below parent', children: [] },
  ])

  await page
    .getByRole('listitem', { name: 'Plan item: Parent task', exact: true })
    .getByRole('checkbox')
    .check()

  await expect.poll(async () => activeInputValue(page)).toBe('Task below parent')
})

test('unchecking a plan item keeps the desktop caret on that task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile checkbox taps deliberately dismiss task editing')
  await seedPlanItems(page, ['First task', 'Second task'])
  const firstCheckbox = page.getByRole('listitem', { name: 'Plan item: First task' }).getByRole('checkbox')
  await firstCheckbox.check()
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')

  await focusInputByValue(page, 'First task')

  await page.keyboard.press('Meta+D')
  await expect(firstCheckbox).not.toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('First task')
})

test('bulk completion preserves selection for repeated toggles', async ({ page }) => {
  await seedPlanItems(page, ['First task', 'Second task', 'Third task'])
  const firstRow = page.getByRole('listitem', { name: 'Plan item: First task' })
  const secondRow = page.getByRole('listitem', { name: 'Plan item: Second task' })

  await focusInputByValue(page, 'First task')
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+D')

  await expect(firstRow.getByRole('checkbox')).toBeChecked()
  await expect(secondRow.getByRole('checkbox')).toBeChecked()
  await expect(firstRow).toHaveClass(/selected/)
  await expect(secondRow).toHaveClass(/selected/)
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Meta+D')

  await expect(firstRow.getByRole('checkbox')).not.toBeChecked()
  await expect(secondRow.getByRole('checkbox')).not.toBeChecked()
  await expect(firstRow).toHaveClass(/selected/)
  await expect(secondRow).toHaveClass(/selected/)
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)
  await expect(page.getByRole('listitem', { name: 'Plan item: Third task' }).getByRole('checkbox')).not.toBeChecked()
})

test('dragging one selected task carries the whole selection and undoes as one step', async ({ page }, testInfo) => {
  await seedPlanTree(page, [
    { id: 'first', text: 'First task', children: [] },
    { id: 'second', text: 'Second task', children: [{ id: 'child', text: 'Child task', children: [] }] },
    { id: 'third', text: 'Third task', children: [] },
    { id: 'fourth', text: 'Fourth task', children: [] },
  ])
  const firstRow = page.getByRole('listitem', { name: 'Plan item: First task', exact: true })
  const secondRow = page.getByRole('listitem', { name: 'Plan item: Second task', exact: true })
  const fourthRow = page.getByRole('listitem', { name: 'Plan item: Fourth task', exact: true })
  const topLevelIds = () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return (state.plans?.[0]?.items ?? []).map((item: { id: string; children: { id: string }[] }) =>
      item.children.length ? `${item.id}(${item.children.map((child) => child.id).join(',')})` : item.id)
  })

  if (testInfo.project.name === 'mobile') {
    await firstRow.getByRole('button', { name: 'Task options for First task' }).click()
    await page.getByRole('menuitem', { name: 'Select tasks' }).click()
    await secondRow.getByRole('button', { name: 'Select Second task', exact: true }).click()
  } else {
    await firstRow.getByRole('button', { name: 'Select item' }).click()
    await secondRow.getByRole('button', { name: 'Select item' }).click({ modifiers: ['Meta'] })
  }
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)

  // Dropping onto the selection itself changes nothing.
  await pointerDrag(page, firstRow.getByRole('button', { name: 'Drag to move item' }), secondRow, 'inside')
  expect(await topLevelIds()).toEqual(['first', 'second(child)', 'third', 'fourth'])

  await pointerDrag(page, firstRow.getByRole('button', { name: 'Drag to move item' }), fourthRow, 'after')
  await expect.poll(topLevelIds).toEqual(['third', 'fourth', 'first', 'second(child)'])

  if (testInfo.project.name === 'mobile') {
    await page.locator('.mobile-app-header').getByRole('button', { name: 'Undo' }).click()
  } else {
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+Z')
  }
  await expect.poll(topLevelIds).toEqual(['first', 'second(child)', 'third', 'fourth'])
})

test('the Today page returns to the current day after six hours away', async ({ page }) => {
  const yesterday = addDays(todayISO(), -1)
  await seedPlanTree(page, [{ id: 'old', text: 'Yesterday task', children: [] }], yesterday)
  await expect(page.locator('.today-date-input')).toHaveValue(yesterday)

  // A short break keeps the day that was open.
  await page.evaluate(() => localStorage.setItem('balance:lastVisibleAt', String(Date.now() - 2 * 60 * 60 * 1000)))
  await page.reload()
  await expect(page.locator('.today-date-input')).toHaveValue(yesterday)

  // Leaving the page records the departure, so the stale timestamp has to be
  // planted as the next load begins.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('balance-test:stale-visit')) return
    sessionStorage.setItem('balance-test:stale-visit', '1')
    localStorage.setItem('balance:lastVisibleAt', String(Date.now() - 7 * 60 * 60 * 1000))
  })
  await page.reload()
  await expect(page.locator('.today-date-input')).toHaveValue(todayISO())
  await expect.poll(() => page.evaluate(() => Date.now() - Number(localStorage.getItem('balance:lastVisibleAt'))))
    .toBeLessThan(60 * 60 * 1000)
})

test('a desktop window left open in the background returns to today when focused again', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Desktop windows stay visible behind other apps')
  const yesterday = addDays(todayISO(), -1)
  await seedPlanTree(page, [{ id: 'old', text: 'Yesterday task', children: [] }], yesterday)
  await expect(page.locator('.today-date-input')).toHaveValue(yesterday)

  // Another app takes focus; the still-visible window must not count as use.
  await page.evaluate(() => {
    document.hasFocus = () => false
    window.dispatchEvent(new Event('blur'))
    localStorage.setItem('balance:lastVisibleAt', String(Date.now() - 7 * 60 * 60 * 1000))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.locator('.today-date-input')).toHaveValue(yesterday)
  expect(await page.evaluate(() => Date.now() - Number(localStorage.getItem('balance:lastVisibleAt'))))
    .toBeGreaterThan(6 * 60 * 60 * 1000)

  await page.evaluate(() => {
    document.hasFocus = () => true
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.locator('.today-date-input')).toHaveValue(todayISO())
})

for (const initial of [
  { name: 'unchecked', firstDone: false, secondDone: false },
  { name: 'checked', firstDone: true, secondDone: true },
  { name: 'mixed', firstDone: true, secondDone: false },
]) {
  test(`clicking a selected checkbox toggles the ${initial.name} group and preserves selection`, async ({ page }, testInfo) => {
    await seedPlanTree(page, [
      { id: 'first', text: 'First task', done: initial.firstDone, children: [] },
      { id: 'parent', text: 'Parent task', children: [
        { id: 'second', text: 'Second task', done: initial.secondDone, children: [] },
        { id: 'sibling', text: 'Sibling task', children: [] },
      ] },
      { id: 'third', text: 'Third task', children: [] },
    ])
    const firstRow = page.getByRole('listitem', { name: 'Plan item: First task', exact: true })
    const secondRow = page.getByRole('listitem', { name: 'Plan item: Second task', exact: true })
    const firstCheckbox = firstRow.getByRole('checkbox')
    const secondCheckbox = secondRow.getByRole('checkbox')

    if (testInfo.project.name === 'mobile') {
      await firstRow.getByRole('button', { name: 'Task options for First task' }).click()
      await page.getByRole('menuitem', { name: 'Select tasks' }).click()
      await secondRow.getByRole('button', { name: 'Select Second task', exact: true }).click()
    } else {
      await firstRow.getByRole('button', { name: 'Select item' }).click()
      await secondRow.getByRole('button', { name: 'Select item' }).click({ modifiers: ['Meta'] })
    }
    // Let the pointer-selection focus guard expire before focusing the checkbox.
    await page.waitForTimeout(350)
    if (testInfo.project.name === 'mobile') await firstCheckbox.tap()
    else await firstCheckbox.click()

    const done = !(initial.firstDone && initial.secondDone)
    await expect(firstCheckbox).toBeChecked({ checked: done })
    await expect(secondCheckbox).toBeChecked({ checked: done })
    await expect(firstRow).toHaveClass(/selected/)
    await expect(secondRow).toHaveClass(/selected/)
    await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)

    if (testInfo.project.name === 'mobile') await secondCheckbox.tap()
    else await secondCheckbox.click()

    await expect(firstCheckbox).toBeChecked({ checked: !done })
    await expect(secondCheckbox).toBeChecked({ checked: !done })
    await expect(firstRow).toHaveClass(/selected/)
    await expect(secondRow).toHaveClass(/selected/)
    await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)
    await expect(page.locator('[data-plan-item-id="parent"] > .check-target input')).not.toBeChecked()
    await expect(page.getByRole('listitem', { name: 'Plan item: Sibling task' }).getByRole('checkbox')).not.toBeChecked()
    await expect(page.getByRole('listitem', { name: 'Plan item: Third task' }).getByRole('checkbox')).not.toBeChecked()
  })
}

test('clicking an unselected checkbox only completes that task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Tapping an unselected mobile row extends the selection')
  await seedPlanItems(page, ['First task', 'Second task', 'Third task'])
  const firstRow = page.getByRole('listitem', { name: 'Plan item: First task' })
  const secondRow = page.getByRole('listitem', { name: 'Plan item: Second task' })
  const thirdRow = page.getByRole('listitem', { name: 'Plan item: Third task' })
  await firstRow.getByRole('button', { name: 'Select item' }).click()
  await secondRow.getByRole('button', { name: 'Select item' }).click({ modifiers: ['Meta'] })
  await thirdRow.getByRole('checkbox').click()
  await expect(thirdRow.getByRole('checkbox')).toBeChecked()
  await expect(firstRow.getByRole('checkbox')).not.toBeChecked()
  await expect(secondRow.getByRole('checkbox')).not.toBeChecked()
})

test('undo returns the untouched completion caret to the unchecked task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile checkbox taps deliberately dismiss task editing')
  await seedPlanItems(page, ['First task', 'Second task'])
  const firstCheckbox = page.getByRole('listitem', { name: 'Plan item: First task' }).getByRole('checkbox')

  await focusInputByValue(page, 'First task')
  await setCaretOffsetInFocusedEditor(page, 3)
  await firstCheckbox.check()
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')
  await page.keyboard.press('Meta+Z')

  await expect(firstCheckbox).not.toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('First task')
  await expect.poll(async () => activeInputCaretOffset(page)).toBe(3)
})

test('undo restores the pre-completion caret offset after cmd d', async ({ page }) => {
  await seedPlanItems(page, ['First task', 'Second task'])
  const firstCheckbox = page.getByRole('listitem', { name: 'Plan item: First task' }).getByRole('checkbox')

  await focusInputByValue(page, 'First task')
  await setCaretOffsetInFocusedEditor(page, 6)
  await page.keyboard.press('Meta+D')
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')
  await page.keyboard.press('Meta+Z')

  await expect(firstCheckbox).not.toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('First task')
  await expect.poll(async () => activeInputCaretOffset(page)).toBe(6)
})

test('undo leaves a deliberately moved completion caret in place', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile checkbox taps deliberately dismiss task editing')
  await seedPlanItems(page, ['First task', 'Second task'])
  const firstCheckbox = page.getByRole('listitem', { name: 'Plan item: First task' }).getByRole('checkbox')

  await firstCheckbox.check()
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Meta+Z')

  await expect(firstCheckbox).not.toBeChecked()
  await expect.poll(async () => activeInputValue(page)).toBe('Second task')
})

test('checking the final child completes each satisfied parent task', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'parent',
      text: 'Parent task',
      children: [
        {
          id: 'child-group',
          text: 'Child group',
          children: [
            { id: 'first-child', text: 'First child', children: [] },
            { id: 'final-child', text: 'Final child', children: [] },
          ],
        },
        { id: 'direct-child', text: 'Direct child', children: [] },
      ],
    },
    { id: 'remaining-task', text: 'Remaining task', children: [] },
  ])

  const checkbox = (text: string) =>
    page
      .getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
      .getByRole('checkbox', { name: 'Complete item' })
      .first()
  const parent = checkbox('Parent task')
  const childGroup = checkbox('Child group')
  const finalChild = checkbox('Final child')

  await checkbox('First child').check()
  await checkbox('Direct child').check()
  await expect(childGroup).not.toBeChecked()
  await expect(parent).not.toBeChecked()

  await finalChild.check()
  await expect(childGroup).toBeChecked()
  await expect(parent).toBeChecked()
  await expect.poll(async () =>
    page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
      const parentTask = state.plans?.[0]?.items?.find((item: { id: string }) => item.id === 'parent')
      return {
        parent: parentTask?.done,
        childGroup: parentTask?.children?.find((item: { id: string }) => item.id === 'child-group')?.done,
      }
    }),
  ).toEqual({ parent: true, childGroup: true })

  await finalChild.uncheck()
  await expect(childGroup).toBeChecked()
  await expect(parent).toBeChecked()
})

test('checking a parent completes all of its descendants', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'parent',
      text: 'Parent task',
      children: [
        {
          id: 'child-group',
          text: 'Child group',
          children: [{ id: 'grandchild', text: 'Grandchild', children: [] }],
        },
        { id: 'direct-child', text: 'Direct child', children: [] },
      ],
    },
    { id: 'unrelated-task', text: 'Unrelated task', children: [] },
  ])

  const checkbox = (text: string) =>
    page
      .getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
      .getByRole('checkbox', { name: 'Complete item' })
      .first()

  await checkbox('Parent task').check()

  await expect(checkbox('Parent task')).toBeChecked()
  await expect(checkbox('Child group')).toBeChecked()
  await expect(checkbox('Grandchild')).toBeChecked()
  await expect(checkbox('Direct child')).toBeChecked()
  await expect(checkbox('Unrelated task')).not.toBeChecked()

  await page.keyboard.press('Meta+Z')
  await expect(checkbox('Parent task')).not.toBeChecked()
  await expect(checkbox('Child group')).not.toBeChecked()
  await expect(checkbox('Grandchild')).not.toBeChecked()
  await expect(checkbox('Direct child')).not.toBeChecked()
})

test('deleting the final incomplete child completes each satisfied parent task', async ({ page }, testInfo) => {
  await seedPlanTree(page, [
    {
      id: 'parent',
      text: 'Parent task',
      children: [
        {
          id: 'child-group',
          text: 'Child group',
          children: [
            { id: 'completed-child', text: 'Completed child', done: true, children: [] },
            { id: 'incomplete-child', text: 'Incomplete child', children: [] },
          ],
        },
        { id: 'completed-direct-child', text: 'Completed direct child', done: true, children: [] },
      ],
    },
  ])

  const checkbox = (text: string) =>
    page
      .getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
      .getByRole('checkbox', { name: 'Complete item' })
      .first()
  const incompleteChild = page.getByRole('listitem', { name: 'Plan item: Incomplete child', exact: true })

  if (testInfo.project.name === 'mobile') {
    await incompleteChild.getByRole('button', { name: 'Task options for Incomplete child' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
  } else {
    await incompleteChild.getByRole('button', { name: 'Select item' }).click()
    await page.keyboard.press('Backspace')
  }

  await expect(incompleteChild).toHaveCount(0)
  await expect(checkbox('Child group')).toBeChecked()
  await expect(checkbox('Parent task')).toBeChecked()

  await page.keyboard.press('Meta+Z')
  await expect(incompleteChild).toBeVisible()
  await expect(checkbox('Child group')).not.toBeChecked()
  await expect(checkbox('Parent task')).not.toBeChecked()
})

test('enter splits plan items and shift-enter inserts a line break', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile Enter inserts a line break except on an empty last line')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') await hidePrimaryNavigation(page)

  await focusInputByValue(page, 'Wake up')
  await setFocusedEditorHTML(page, 'AlphaBeta')
  await setCaretOffsetInFocusedEditor(page, 5)
  await page.keyboard.press('Enter')

  await expect.poll(async () => topLevelTexts(page).then((texts) => texts.slice(0, 2))).toEqual(['Alpha', 'Beta'])
  await expect.poll(async () => activeInputValue(page)).toBe('Beta')
  await expect.poll(async () => topLevelTexts(page).then((texts) => texts.length)).toBe(4)

  await page.keyboard.press('Shift+Enter')
  await expect.poll(async () => storedHTMLForFocusedItem(page)).toContain('<br>')
  await expect.poll(async () => topLevelTexts(page).then((texts) => texts.length)).toBe(4)
})

test('a trailing soft line break restores its caret after tabbing away', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }

  await focusInputByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 'Wake up'.length)
  await page.keyboard.press('Shift+Enter')
  await expect.poll(async () => storedHTMLForFocusedItem(page)).toBe('Wake up<br>')
  await expect.poll(async () => lineBreaksBeforeFocusedCaret(page)).toBe(1)

  await page.evaluate(async () => {
    const input = document.activeElement
    if (!(input instanceof HTMLElement) || !input.matches('[data-plan-text-input]')) return

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))

    input.blur()
    await new Promise((resolve) => window.setTimeout(resolve, 25))
    window.dispatchEvent(new FocusEvent('blur'))

    input.focus()
    selection?.removeAllRanges()
    selection?.addRange(range)
    window.dispatchEvent(new FocusEvent('focus'))
  })

  await expect.poll(async () => storedHTMLForFocusedItem(page)).toBe('Wake up<br>')
  await expect.poll(async () => lineBreaksBeforeFocusedCaret(page)).toBe(1)
})

test('enter on an empty plan item focuses a new blank sibling below it', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }
  await page.getByRole('button', { name: 'Add item' }).click()

  const original = page.locator('[data-plan-text-input]').last()
  const originalId = await original.getAttribute('data-plan-text-input-id')
  expect(originalId).not.toBeNull()
  await original.focus()
  await page.keyboard.press('Enter')

  await expect
    .poll(async () =>
      page.evaluate((sourceId) => {
        const inputs = Array.from(document.querySelectorAll<HTMLElement>('[data-plan-text-input-id]'))
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const sourceIndex = inputs.findIndex((input) => input.dataset.planTextInputId === sourceId)
        const activeIndex = active ? inputs.indexOf(active) : -1

        return {
          sourcePresent: sourceIndex >= 0,
          activeFollowsSource: activeIndex === sourceIndex + 1,
          activeIsNew: active?.dataset.planTextInputId !== sourceId,
          activeText: active?.textContent ?? null,
        }
      }, originalId),
    )
    .toEqual({
      sourcePresent: true,
      activeFollowsSource: true,
      activeIsNew: true,
      activeText: '',
    })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(0)
})

test('enter at the start of a parent plan item inserts a blank sibling above it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items =
          state.plans?.[0]?.items?.map((item: { text: string; children?: Array<{ text: string }> }) => ({
            text: item.text,
            children: item.children?.map((child) => child.text) ?? [],
          })) ?? []
        const workIndex = items.findIndex((item: { text: string }) => item.text === 'Work block')

        return {
          activeText: document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
          blankBefore: workIndex > 0 ? items[workIndex - 1] : null,
          workChildren: workIndex >= 0 ? items[workIndex].children : null,
        }
      }),
    )
    .toEqual({
      activeText: '',
      blankBefore: { text: '', children: [] },
      workChildren: ['Pick the first useful task', 'Write down next action'],
    })
})

test('enter in the middle of a parent plan item moves children to the second split item', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile Enter inserts a line break except on an empty last line')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') await hidePrimaryNavigation(page)

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.press('Enter')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items =
          state.plans?.[0]?.items?.map((item: { text: string; children?: Array<{ text: string }> }) => ({
            text: item.text,
            children: item.children?.map((child) => child.text) ?? [],
          })) ?? []
        const firstIndex = items.findIndex((item: { text: string }) => item.text === 'Work')

        return {
          activeText: document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
          first: firstIndex >= 0 ? items[firstIndex] : null,
          second: firstIndex >= 0 ? items[firstIndex + 1] : null,
        }
      }),
    )
    .toEqual({
      activeText: ' block',
      first: { text: 'Work', children: [] },
      second: { text: ' block', children: ['Pick the first useful task', 'Write down next action'] },
    })
})

test('enter at the end of a parent plan item moves children to the new blank sibling', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile Enter inserts a line break except on an empty final line')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 'Work block'.length)
  await page.keyboard.press('Enter')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items =
          state.plans?.[0]?.items?.map((item: { text: string; children?: Array<{ text: string }> }) => ({
            text: item.text,
            children: item.children?.map((child) => child.text) ?? [],
          })) ?? []
        const workIndex = items.findIndex((item: { text: string }) => item.text === 'Work block')

        return {
          activeText: document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
          first: workIndex >= 0 ? items[workIndex] : null,
          second: workIndex >= 0 ? items[workIndex + 1] : null,
        }
      }),
    )
    .toEqual({
      activeText: '',
      first: { text: 'Work block', children: [] },
      second: { text: '', children: ['Pick the first useful task', 'Write down next action'] },
    })
})

test('enter at the end of a collapsed parent keeps children and focuses a new sibling', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Mobile Enter inserts a line break except on an empty final line')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await page.getByRole('button', { name: 'Hide subtasks', exact: true }).click()
  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 'Work block'.length)
  await page.keyboard.press('Enter')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items =
          state.plans?.[0]?.items?.map((item: { text: string; children?: Array<{ text: string }> }) => ({
            text: item.text,
            children: item.children?.map((child) => child.text) ?? [],
          })) ?? []
        const workIndex = items.findIndex((item: { text: string }) => item.text === 'Work block')

        return {
          activeText: document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
          first: workIndex >= 0 ? items[workIndex] : null,
          second: workIndex >= 0 ? items[workIndex + 1] : null,
        }
      }),
    )
    .toEqual({
      activeText: '',
      first: { text: 'Work block', children: ['Pick the first useful task', 'Write down next action'] },
      second: { text: '', children: [] },
    })
  await expect(page.getByRole('button', { name: 'Show 2 hidden subtasks', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-plan-text-input]').filter({ hasText: 'Pick the first useful task' })).toHaveCount(0)
})

test('backspace at the start of a plan item removes an empty item above it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')
  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Backspace')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items =
          state.plans?.[0]?.items?.map((item: { text: string; children?: Array<{ text: string }> }) => ({
            text: item.text,
            children: item.children?.map((child) => child.text) ?? [],
          })) ?? []
        const workIndex = items.findIndex((item: { text: string }) => item.text === 'Work block')

        return {
          activeText: document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
          caretOffset: caretOffsetFromDOM(),
          blankBefore: workIndex > 0 ? items[workIndex - 1] : null,
          workChildren: workIndex >= 0 ? items[workIndex].children : null,
        }

        function caretOffsetFromDOM() {
          const active = document.activeElement
          const selection = document.getSelection()
          if (!(active instanceof HTMLElement) || !selection || selection.rangeCount === 0) return null
          const range = selection.getRangeAt(0).cloneRange()
          range.selectNodeContents(active)
          range.setEnd(selection.anchorNode ?? active, selection.anchorOffset)
          return range.toString().length
        }
      }),
    )
    .toEqual({
      activeText: 'Work block',
      caretOffset: 0,
      blankBefore: expect.not.objectContaining({ text: '' }),
      workChildren: ['Pick the first useful task', 'Write down next action'],
    })
})

test('backspace on a blank task below a blank timed task preserves the timed task and supports undo', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Today')
  await seedPlanTree(page, [
    { id: 'item_0', text: '', children: [] },
    { id: 'item_1', text: '', children: [] },
  ])
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    Object.assign(state.plans[0].items[0], { startMinutes: 540, endMinutes: 600 })
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  const timedInput = planTextInput(page, 'item_0')
  const blankInput = planTextInput(page, 'item_1')
  const timePill = page.locator('[data-plan-item-id="item_0"] :is(.time-range, .mobile-time-summary)')
  await expect(timePill).toBeVisible()
  await blankInput.click()
  await page.keyboard.press('Backspace')

  await expect(blankInput).toHaveCount(0)
  await expect(timedInput).toBeFocused()
  await expect(timePill).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    return state.plans[0].items.map(({ id, startMinutes, endMinutes }: { id: string; startMinutes: number; endMinutes: number }) =>
      ({ id, startMinutes, endMinutes }))
  })).toEqual([{ id: 'item_0', startMinutes: 540, endMinutes: 600 }])

  await page.keyboard.press('ControlOrMeta+z')
  await expect(blankInput).toBeVisible()
  await expect(timePill).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(blankInput).toHaveCount(0)
  await expect(timePill).toBeVisible()
  await page.reload()
  await expect(blankInput).toHaveCount(0)
  await expect(timePill).toBeVisible()
})

test('backspace after a leading blank line removes the newline without merging tasks', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[1])
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Shift+Enter')
  await expect.poll(async () => page.evaluate(() => document.activeElement?.innerHTML)).toContain('<br>')
  await page.keyboard.press('Backspace')

  await expect.poll(async () => ({
    texts: await topLevelTexts(page),
    activeText: await activeInputValue(page),
    caretOffset: await caretOffsetInFocusedEditor(page),
    hasBreak: await page.evaluate(() => !!document.activeElement?.querySelector('br')),
  })).toEqual({ texts: before, activeText: before[1], caretOffset: 0, hasBreak: false })
})

test('backspace at the start of a plan item merges it into the item above', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[1])
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Backspace')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
      texts: await topLevelTexts(page),
    }))
    .toEqual({
      activeText: `${before[0]}${before[1]}`,
      caretOffset: before[0].length,
      texts: [`${before[0]}${before[1]}`, ...before.slice(2)],
    })
})

test('cmd backspace at the end of a plan item deletes the whole task', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[1])
  await setCaretOffsetInFocusedEditor(page, before[1].length)
  await page.keyboard.press('Meta+Backspace')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      texts: await topLevelTexts(page),
    }))
    .toEqual({
      activeText: before[0],
      texts: [before[0], ...before.slice(2)],
    })
})

test('cmd backspace preserves child indentation by reparenting children to the item above', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'root',
      text: 'Root',
      children: [
        {
          id: 'previous',
          text: 'Previous sibling',
          children: [{ id: 'existing', text: 'Existing child', children: [] }],
        },
        {
          id: 'deleted',
          text: 'Delete me',
          children: [
            {
              id: 'preserved',
              text: 'Preserved child',
              children: [{ id: 'grandchild', text: 'Preserved grandchild', children: [] }],
            },
          ],
        },
      ],
    },
  ])

  await focusInputByValue(page, 'Delete me')
  await setCaretOffsetInFocusedEditor(page, 'Delete me'.length)
  await page.keyboard.press('Meta+Backspace')

  await expect
    .poll(() => planTreeAndDepths(page))
    .toEqual({
      tree: [
        {
          id: 'root',
          children: [
            {
              id: 'previous',
              children: [
                { id: 'existing', children: [] },
                {
                  id: 'preserved',
                  children: [{ id: 'grandchild', children: [] }],
                },
              ],
            },
          ],
        },
      ],
      depths: { root: 0, previous: 1, existing: 2, preserved: 2, grandchild: 3 },
    })
})

test('cmd backspace outdents children once when there is no preceding sibling', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'root',
      text: 'Root',
      children: [
        {
          id: 'deleted',
          text: 'Delete me',
          children: [
            { id: 'first-preserved', text: 'First preserved child', children: [] },
            { id: 'second-preserved', text: 'Second preserved child', children: [] },
          ],
        },
        { id: 'later', text: 'Later sibling', children: [] },
      ],
    },
  ])

  await focusInputByValue(page, 'Delete me')
  await setCaretOffsetInFocusedEditor(page, 'Delete me'.length)
  await page.keyboard.press('Meta+Backspace')

  await expect
    .poll(() => planTreeAndDepths(page))
    .toEqual({
      tree: [
        {
          id: 'root',
          children: [
            { id: 'first-preserved', children: [] },
            { id: 'second-preserved', children: [] },
            { id: 'later', children: [] },
          ],
        },
      ],
      depths: { root: 0, 'first-preserved': 1, 'second-preserved': 1, later: 1 },
    })
})

test('adding an item focuses its editor at the caret', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }

  await page.getByRole('button', { name: '+ Add item' }).click()

  await expect.poll(() => page.evaluate(() => {
    const editor = document.activeElement
    const selection = document.getSelection()
    return {
      id: editor instanceof HTMLElement ? editor.dataset.planTextInputId : null,
      text: editor?.textContent ?? null,
      caretAtStart: selection?.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).startOffset === 0,
    }
  })).toEqual({
    id: await page.locator('[data-plan-text-input]').last().getAttribute('data-plan-text-input-id'),
    text: '',
    caretAtStart: true,
  })
})

test('option backspace clears freshly typed new plan items without leaving newline-only content', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'This regression covers desktop Enter splitting; mobile Enter inserts a line break')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const attempts: Array<{ source: 'add-button' | 'enter-split'; text: string; preflight?: () => Promise<void> }> = []
  // Repeat both creation paths to catch stale editor state without a 60-item stress loop.
  for (let index = 0; index < 3; index += 1) {
    attempts.push({ source: 'add-button', text: `draft${index}` })
    attempts.push({
      source: 'enter-split',
      text: `split${index}`,
      preflight: async () => {
        await focusInputByValue(page, 'Work block')
        await setCaretOffsetInFocusedEditor(page, 'Work block'.length)
        await page.keyboard.press('Enter')
      },
    })
  }

  for (const attempt of attempts) {
    if (attempt.preflight) {
      await attempt.preflight()
    } else {
      await page.getByRole('button', { name: '+ Add item' }).click()
      await page.locator('[data-plan-text-input]').last().focus()
    }

    await expect.poll(async () => activeInputValue(page)).toBe('')
    await page.keyboard.type(attempt.text)
    await expect.poll(async () => activeInputValue(page)).toBe(attempt.text)
    await page.keyboard.press('Alt+Backspace')

    await expect
      .poll(async () => activeItemRichTextState(page))
      .toEqual({
        domText: '',
        innerHTML: '',
        storedText: '',
        storedHTML: '',
        isNewlineOnly: false,
      })

    await page.keyboard.type(`next-${attempt.text}`)
    await expect.poll(async () => activeInputValue(page)).toBe(`next-${attempt.text}`)
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    await expect.poll(async () => activeInputValue(page)).toBe('')
  }
})

test('backspacing bold multi-line content to empty leaves no phantom newline', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.locator('[data-plan-text-input]').last().focus()
  await expect.poll(async () => activeInputValue(page)).toBe('')

  // Bold text with a soft line break: deleting the last formatted line makes
  // the browser keep the caret placeholder inside the wrapper (`<b><br></b>`),
  // which used to survive sanitization and persist as a newline-only item.
  await page.keyboard.press('Meta+B')
  await page.keyboard.type('ab')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('cd')
  await expect.poll(async () => activeInputValue(page)).toBe('abcd')

  for (let press = 0; press < 5; press += 1) {
    await page.keyboard.press('Backspace')
  }

  await expect
    .poll(async () => activeItemRichTextState(page))
    .toEqual({
      domText: '',
      innerHTML: '',
      storedText: '',
      storedHTML: '',
      isNewlineOnly: false,
    })

  // One more backspace merges into the previous item; the phantom wrapper used
  // to be concatenated onto it (`…<strong><br></strong>`).
  await page.keyboard.press('Backspace')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        type Item = { text: string; html: string; children?: Item[] }
        const flatten = (items: Item[]): Item[] =>
          items.flatMap((item) => [item, ...flatten((item.children ?? []) as Item[])])
        return flatten(state.plans?.[0]?.items ?? []).filter(
          (item) => /<(strong|em|u)>(<br>)*<\/\1>/.test(item.html) || (item.html.length > 0 && item.html.replace(/<br>/g, '').trim() === ''),
        )
      }),
    )
    .toEqual([])
})

test('cmd shift a selects the focused plan item instead of its text', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Meta+Shift+A')

  const row = page.getByRole('listitem', { name: /Plan item: Wake up/ })
  await expect(row).toHaveClass(/selected/)
  await expect.poll(async () => selectedText(page)).toBe('')
  await expect.poll(async () => page.evaluate(() => document.activeElement?.matches('[data-plan-text-input]'))).toBe(false)
})

test('a page restores its selected task after visiting another page', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Meta+Shift+A')
  const row = page.getByRole('listitem', { name: /Plan item: Wake up/ })
  await expect(row).toHaveClass(/selected/)

  await openSidebarPage(page, 'Days', testInfo.project.name === 'mobile')
  await expect(page.getByRole('heading', { name: 'Days' })).toBeVisible()
  await openSidebarPage(page, 'Today', testInfo.project.name === 'mobile')

  await expect(row).toHaveClass(/selected/)
  await expect.poll(async () => page.evaluate(() => document.activeElement?.matches('[data-plan-text-input]'))).toBe(false)
})

test('a page restores its task caret after visiting another page', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await generateDay(page)
  if (testInfo.project.name === 'mobile') {
    await hidePrimaryNavigation(page)
  }

  await focusInputByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 4)
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(4)

  await openSidebarPage(page, 'Days', testInfo.project.name === 'mobile')
  await expect(page.getByRole('heading', { name: 'Days' })).toBeVisible()
  await openSidebarPage(page, 'Today', testInfo.project.name === 'mobile')

  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'Wake up', caretOffset: 4 })
})

test('arrow keys enter a selected plan item at the matching text boundary', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const text = 'Wake up'
  for (const [key, caretOffset] of [
    ['ArrowUp', 0],
    ['ArrowLeft', 0],
    ['ArrowDown', text.length],
    ['ArrowRight', text.length],
  ] as const) {
    await focusInputByValue(page, text)
    await page.keyboard.press('Meta+Shift+A')
    await page.keyboard.press(key)

    await expect
      .poll(async () => ({
        activeText: await activeInputValue(page),
        caretOffset: await caretOffsetInFocusedEditor(page),
      }))
      .toEqual({ activeText: text, caretOffset })
  }
})

test('Enter after a selected plan item adds and focuses a sibling below its subtree', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'selected-parent',
      text: 'Selected parent',
      children: [{ id: 'existing-child', text: 'Existing child', children: [] }],
    },
    { id: 'following-task', text: 'Following task', children: [] },
  ])

  await focusInputByValue(page, 'Selected parent')
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Enter')

  await expect.poll(async () => topLevelTexts(page)).toEqual([
    'Selected parent',
    '',
    'Following task',
  ])
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(0)
  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: '', caretOffset: 0 })
})

test('Enter after selected plan items uses the final task indentation and clears the selection', async ({ page }) => {
  await seedPlanTree(page, [
    {
      id: 'parent',
      text: 'Parent task',
      children: [
        { id: 'first-child', text: 'First child', children: [] },
        { id: 'final-child', text: 'Final child', children: [] },
      ],
    },
    { id: 'following-root', text: 'Following root', children: [] },
  ])

  await focusInputByValue(page, 'First child')
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Enter')

  const rows = page.locator('[data-plan-item-id]')
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(0)).toContainText('Parent task')
  await expect(rows.nth(1)).toContainText('First child')
  await expect(rows.nth(2)).toContainText('Final child')
  await expect(rows.nth(2)).toHaveAttribute('data-plan-item-depth', '1')
  await expect(rows.nth(3)).toHaveAttribute('data-plan-item-depth', '1')
  await expect(rows.nth(4)).toContainText('Following root')
  await expect(rows.nth(4)).toHaveAttribute('data-plan-item-depth', '0')
  await expect(page.locator('[data-plan-item-id].selected')).toHaveCount(0)
  await expect
    .poll(async () => ({
      activeId: await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.planTextInputId),
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({
      activeId: await rows.nth(3).getAttribute('data-plan-item-id'),
      activeText: '',
      caretOffset: 0,
    })

  await page.keyboard.press('Alt+/')
  await expect(
    page.getByRole('dialog', { name: 'Keyboard shortcuts' }).getByText(
      'Add a task after the selection on Today',
      { exact: true },
    ),
  ).toBeVisible()
})

test('cutting a whole plan item focuses the item below it at the start', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[0])
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Meta+X')

  await expect.poll(async () => topLevelTexts(page)).toEqual(before.slice(1))
  await expect
    .poll(async () => ({
      activeText: await activeInputValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: before[1], caretOffset: 0 })
})

test('pasting plan items into an empty focused item replaces it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[0])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+C')

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')
  await expect.poll(async () => topLevelTexts(page)).toEqual([...before.slice(0, 2), '', ...before.slice(2)])

  await page.keyboard.press('Meta+V')

  await expect.poll(async () => topLevelTexts(page)).toEqual([...before.slice(0, 2), ...before.slice(0, 2), ...before.slice(2)])
})

test('pasting a plan item at caret offset zero inserts it above the focused item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[0])
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Meta+C')

  await focusInputByValue(page, before[1])
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Meta+V')

  await expect.poll(async () => topLevelTexts(page)).toEqual([
    before[0],
    before[0],
    ...before.slice(1),
  ])
})

test('clicking a paste target immediately after whole-item copy honors the clicked task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'This regression exercises the desktop whole-item selection handle')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  const copiedRow = page.getByRole('listitem', { name: 'Plan item: Work block' })
  await copiedRow.getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('Meta+C')

  // Whole-item pointer selection briefly suppresses focus caused by that same
  // gesture. A distinct pointer-down on an editor must end that protection or
  // this click is ignored and paste incorrectly targets the copied subtree.
  await page.locator('[data-plan-text-input-id]').filter({ hasText: before[0] }).click()
  await expect.poll(async () => activeInputValue(page)).toBe(before[0])
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => topLevelTexts(page))
    .toEqual([before[0], before[2], before[1], before[2]])
})

test('Paste and Match Style inserts copied item text into the focused item instead of creating a row', async ({ page, browserName }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'This regression exercises the desktop whole-item selection handle')
  test.skip(browserName !== 'chromium', 'Clipboard permissions are only configured for Chromium in this regression test')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  const copiedText = before[0]
  await page.getByRole('listitem', { name: `Plan item: ${copiedText}` }).getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('Meta+C')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(copiedText)

  await page.locator('[data-plan-text-input-id]').filter({ hasText: before[1] }).click()
  await expect.poll(async () => activeInputValue(page)).toBe(before[1])
  await setCaretOffsetInFocusedEditor(page, before[1].length)
  await page.keyboard.press('Meta+Alt+Shift+V')

  await expect.poll(async () => topLevelTexts(page)).toEqual([
    before[0],
    `${before[1]}${copiedText}`,
    ...before.slice(2),
  ])
})

test('replacing the system clipboard prevents stale structured task paste', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions are only configured for Chromium in this regression test')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[0])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+C')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`<balance>\n${before.slice(0, 2).map((text) => `- ${text}`).join('\n')}\n</balance>`)

  await focusInputByValue(page, 'Work block')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')
  await page.evaluate(() => navigator.clipboard.writeText('Current clipboard value'))
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => topLevelTexts(page))
    .toEqual([...before.slice(0, 2), 'Current clipboard value', ...before.slice(2)])
})

test('pasting a moved group again keeps it as structured task items', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  // Make the default plan three adjacent leaf tasks so the scenario stays below
  // the cross-day review threshold and exercises the cut clipboard directly.
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const plan = state.plans?.find((candidate: { date: string }) => candidate.date === state.activePlanDate)
    if (plan) plan.items = plan.items.map((item: object) => ({ ...item, children: [] }))
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()

  const movedItems = await activePlanTopLevelTexts(page)
  await focusInputByValue(page, movedItems[0])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+X')
  await expect.poll(async () => activePlanTopLevelTexts(page)).toEqual([])

  await page.keyboard.press('Alt+KeyW')
  await generateDay(page)
  const priorDayItems = await activePlanTopLevelTexts(page)
  await focusInputByValue(page, priorDayItems.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, priorDayItems.at(-1)!.length)
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => activePlanTopLevelTexts(page)).toEqual([...priorDayItems, ...movedItems])

  // Move the same three tasks back to the source day.
  await page.keyboard.press('Meta+X')
  await expect.poll(async () => activePlanTopLevelTexts(page)).toEqual(priorDayItems)
  await page.keyboard.press('Alt+KeyQ')
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => activePlanTopLevelTexts(page)).toEqual(movedItems)

  // A second paste must still use the internal structured clipboard. Previously it
  // fell through to native rich-text paste and merged the three lines into one task.
  await focusInputByValue(page, movedItems.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, movedItems.at(-1)!.length)
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => activePlanTopLevelTexts(page)).toEqual([...movedItems, ...movedItems])
})

test('pasting four items on the day they were copied bypasses review', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  // Move + Work block (including Work block's two children) is four reviewable items.
  await focusInputByValue(page, before[1])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+C')

  await page.keyboard.press('Escape')
  await focusInputByValue(page, before.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, before.at(-1)!.length)
  await page.keyboard.press('Meta+V')

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(async () => topLevelTexts(page)).toEqual([...before, ...before.slice(1)])
})

test('pasting three items onto a different day bypasses review', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const sourceItems = await topLevelTexts(page)
  // Work block and its two children is exactly three reviewable items.
  await focusInputByValue(page, sourceItems[2])
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Meta+C')

  await page.keyboard.press('Alt+KeyW')
  await generateDay(page)
  const targetItems = await topLevelTexts(page)
  await page.keyboard.press('Escape')
  await focusInputByValue(page, targetItems.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, targetItems.at(-1)!.length)
  await page.keyboard.press('Meta+V')

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(async () => topLevelTexts(page)).toEqual([...targetItems, sourceItems[2]])
})

test('pasting four or more items onto a different day sorts them like ideas', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)

  // Move + Work block (including Work block's two children) is four pasted items.
  await focusInputByValue(page, before[1])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+C')

  await page.keyboard.press('Alt+KeyW')
  await generateDay(page)
  const targetItems = await topLevelTexts(page)

  await page.keyboard.press('Escape')
  await focusInputByValue(page, targetItems.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, targetItems.at(-1)!.length)
  await page.keyboard.press('Meta+V')

  // One card per pasted item, children riding along as its checklist.
  const sorter = page.getByRole('dialog', { name: 'Sort pasted items' })
  const card = sorter.locator('.idea-sort-card')
  const addToDay = sorter.getByRole('button', { name: 'Add to day (D)' })
  await expect(sorter).toBeVisible()
  await expect(card).toContainText(before[1])

  // Yes answers at once, but every choice after it waits until the card has been read.
  await page.keyboard.press('y')
  await expect(addToDay).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('d')
  await expect(card).toContainText(before[1])
  await expect(addToDay).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('d')
  await expect(card).toContainText(before[2])
  await expect(card.locator('.idea-sort-children li')).toHaveCount(2)

  // Back undoes the reservation.
  await page.keyboard.press('b')
  await expect(card).toContainText(before[1])
  await page.keyboard.press('y')
  await expect(addToDay).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('d')
  await expect(card).toContainText(before[2])
  await page.keyboard.press('n')
  await expect(sorter.getByRole('button', { name: /^Trash/ })).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('t')

  await expect(sorter).toBeHidden()
  await expect.poll(async () => topLevelTexts(page)).toEqual([...targetItems, before[1]])
})

test('closing the pasted-item sort keeps the rest in Proposition Party', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  const before = await topLevelTexts(page)
  await focusInputByValue(page, before[1])
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+C')

  await page.keyboard.press('Alt+KeyW')
  await generateDay(page)
  const targetItems = await topLevelTexts(page)
  await page.keyboard.press('Escape')
  await focusInputByValue(page, targetItems.at(-1) as string)
  await setCaretOffsetInFocusedEditor(page, targetItems.at(-1)!.length)
  await page.keyboard.press('Meta+V')

  const sorter = page.getByRole('dialog', { name: 'Sort pasted items' })
  await expect(sorter).toBeVisible()
  await page.keyboard.press('y')
  await expect(sorter.getByRole('button', { name: 'Add to day (D)' })).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('d')
  await expect(sorter.locator('.idea-sort-card')).toContainText(before[2])
  await page.keyboard.press('Escape')

  await expect(sorter).toBeHidden()
  await expect.poll(async () => topLevelTexts(page)).toEqual([...targetItems, before[1]])
  await expect.poll(() => page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let value: any
    plannerStore.subscribe((state: any) => { value = state })()
    return value.ideaBuckets.find((group: any) => group.kind === 'proposition')?.items.map((item: any) => item.text)
  })).toEqual([before[2]])
})

test('plan item rich text preserves paste formatting and supports shortcuts', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions are only configured for Chromium in this smoke test')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.evaluate(async () => {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob(['<strong>Bold</strong> <em>Italic</em> <a href="https://example.com">Link</a>'], {
          type: 'text/html',
        }),
        'text/plain': new Blob(['Bold Italic Link'], { type: 'text/plain' }),
      }),
    ])
  })
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => richHTMLForFocusedItem(page))
    .toContain('<strong>Bold</strong> <em>Italic</em> <a href="https://example.com/" target="_blank" rel="noreferrer">Link</a>')

  await setFocusedEditorHTML(page, 'Shortcut')
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+B')
  await expect.poll(async () => richHTMLForFocusedItem(page)).toContain('<b>')
  await expect.poll(async () => storedHTMLForFocusedItem(page)).toContain('<strong>')
  await expect.poll(async () => selectedText(page)).toBe('Shortcut')

  await setFocusedEditorHTML(page, 'Shortcut')
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+I')
  await expect.poll(async () => richHTMLForFocusedItem(page)).toContain('<i>')
  await expect.poll(async () => storedHTMLForFocusedItem(page)).toContain('<em>')
  await expect.poll(async () => page.evaluate(() => {
    const italic = document.querySelector<HTMLElement>('[data-plan-text-input] i, [data-plan-text-input] em')
    return italic ? {
      fontStyle: getComputedStyle(italic).fontStyle,
      fontSynthesis: getComputedStyle(italic).fontSynthesis,
    } : null
  })).toEqual({ fontStyle: 'italic', fontSynthesis: 'style' })
  await expect.poll(async () => selectedText(page)).toBe('Shortcut')

  await page.evaluate(async () => {
    await navigator.clipboard.writeText('https://balance.local')
  })
  await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>('[data-plan-text-input]')
    if (!editor?.firstChild) return

    const range = document.createRange()
    range.selectNodeContents(editor.firstChild)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => richHTMLForFocusedItem(page))
    .toContain('<a href="https://balance.local">')
  await expect
    .poll(async () => storedHTMLForFocusedItem(page))
    .toContain('<a href="https://balance.local" target="_blank" rel="noreferrer">')

  await setFocusedEditorHTML(page, '')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('https://pasted.local/docs')
  })
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => richHTMLForFocusedItem(page))
    .toContain('<a href="https://pasted.local/docs" target="_blank" rel="noreferrer">https://pasted.local/docs</a>')
  await expect
    .poll(async () => storedHTMLForFocusedItem(page))
    .toContain('<a href="https://pasted.local/docs" target="_blank" rel="noreferrer">https://pasted.local/docs</a>')

  await page.evaluate(() => {
    window.open = (url, target, features) => {
      ;(window as unknown as { openedLink: { url: string; target?: string; features?: string } }).openedLink = {
        url: String(url),
        target: target ?? undefined,
        features: features ?? undefined,
      }
      return null
    }
  })
  await page.locator('[data-plan-text-input] a[href="https://pasted.local/docs"]').click()
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { openedLink?: { url: string; target?: string; features?: string } }).openedLink),
    )
    .toEqual({
      url: 'https://pasted.local/docs',
      target: '_blank',
      features: 'noopener,noreferrer',
    })

  await setFocusedEditorHTML(page, '')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('Read https://pasted.local/guide, then continue.')
  })
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => richHTMLForFocusedItem(page))
    .toContain('Read <a href="https://pasted.local/guide" target="_blank" rel="noreferrer">https://pasted.local/guide</a>, then continue.')
  await expect
    .poll(async () => storedHTMLForFocusedItem(page))
    .toContain('Read <a href="https://pasted.local/guide" target="_blank" rel="noreferrer">https://pasted.local/guide</a>, then continue.')
})

test('template options use rich text formatting and generate formatted plan items', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions are only configured for Chromium in this smoke test')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await focusTemplateOptionByValue(page, 'Wake up')
  await page.evaluate(async () => {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob(['<strong>Template</strong> <em>Link</em> <a href="https://example.com">Site</a>'], {
          type: 'text/html',
        }),
        'text/plain': new Blob(['Template Link Site'], { type: 'text/plain' }),
      }),
    ])
  })
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+V')

  await expect
    .poll(async () => richHTMLForFocusedTemplateOption(page))
    .toContain('<strong>Template</strong> <em>Link</em> <a href="https://example.com/" target="_blank" rel="noreferrer">Site</a>')
  await expect
    .poll(async () => storedHTMLForFocusedTemplateOption(page))
    .toContain('<strong>Template</strong> <em>Link</em>')

  await generateDay(page)
  await expect(page.locator('[data-plan-text-input]').first()).toBeVisible()
  await expect.poll(async () => firstPlanItemHTML(page)).toContain('<strong>Template</strong> <em>Link</em>')
})

test('day template probabilities snap to five-percent increments', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
  if (await menu.isVisible()) await menu.click()
  await openView(page, 'Days')

  const probability = page.getByLabel('Probability percent').first()
  await probability.fill('73')
  await probability.blur()

  await expect(probability).toHaveValue('75')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.templates?.[0]?.items?.[0]?.options?.[0]?.probability
      }),
    )
    .toBe(75)
})

test('template splits preserve probability for text and default empty items to 100%', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await openView(page, 'Days')

  const dayProbability = page.getByLabel('Probability percent').first()
  await dayProbability.fill('65')
  await dayProbability.blur()
  await focusTemplateOptionByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.press('Enter')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.templates?.[0]?.items?.slice(0, 2).map((item: {
      options?: Array<{ text: string; probability: number }>
    }) => ({ text: item.options?.[0]?.text, probability: item.options?.[0]?.probability }))
  })).toEqual([
    { text: 'Wake', probability: 65 },
    { text: ' up', probability: 65 },
  ])

  await focusTemplateOptionByValue(page, 'Wake')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.press('Enter')
  await focusTemplateOptionByValue(page, ' up')
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.templates?.[0]?.items?.slice(0, 4).map((item: {
      options?: Array<{ text: string; probability: number }>
    }) => ({ text: item.options?.[0]?.text, probability: item.options?.[0]?.probability }))
  })).toEqual([
    { text: 'Wake', probability: 65 },
    { text: '', probability: 100 },
    { text: '', probability: 100 },
    { text: ' up', probability: 65 },
  ])

  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible()) await openNavigation.click()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('Appearance probability').first().fill('40')
  const listItem = page.locator('[data-list-template-text-input]').first()
  await listItem.focus()
  await setCaretOffsetInFocusedEditor(page, 5)
  await page.keyboard.press('Enter')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.listTemplates?.[0]?.items?.slice(0, 2).map((item: {
      text: string
      probability: number
    }) => ({ text: item.text, probability: item.probability }))
  })).toEqual([
    { text: 'First', probability: 40 },
    { text: ' item', probability: 40 },
  ])

  await listItem.focus()
  await setCaretOffsetInFocusedEditor(page, 5)
  await page.keyboard.press('Enter')
  const trailingListItem = page.locator('[data-list-template-text-input]').filter({ hasText: 'item' })
  await trailingListItem.focus()
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Enter')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.listTemplates?.[0]?.items?.slice(0, 4).map((item: {
      text: string
      probability: number
    }) => ({ text: item.text, probability: item.probability }))
  })).toEqual([
    { text: 'First', probability: 40 },
    { text: '', probability: 100 },
    { text: '', probability: 100 },
    { text: ' item', probability: 40 },
  ])
})

test('dragging a selected day-template probability applies it to every selected row', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const original = await topLevelTemplateOptionTexts(page)
  await focusTemplateOptionByValue(page, original[0])
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')

  const selectedRows = page.locator('[data-template-item-id].selected')
  await expect(selectedRows).toHaveCount(2)
  const probabilities = selectedRows.locator('.option-stack > .option-row:first-child input[type="range"]')
  await expect(probabilities).toHaveCount(2)

  await dragRangeToRatio(page, probabilities.first(), 0.25)
  await expect.poll(async () => inputValues(probabilities)).toEqual(['25', '25'])
  await expect(selectedRows).toHaveCount(2)

  for (const modifier of ['Alt+', 'Alt+Shift+', 'Meta+', 'Meta+Shift+', '', 'Shift+']) {
    await page.keyboard.press(`${modifier}]`)
    await expect.poll(async () => inputValues(probabilities)).toEqual(['30', '30'])
    await page.keyboard.press(`${modifier}[`)
    await expect.poll(async () => inputValues(probabilities)).toEqual(['25', '25'])
  }
  await expect(selectedRows).toHaveCount(2)
})

test('generating from a future date uses the selected date and latest template edits', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await page.locator('input[type="date"]').fill('2030-01-15')
  await showPrimaryNavigation(page)
  await expect(page.getByRole('complementary', { name: 'Primary navigation drawer' }).getByRole('button', { name: 'Generate day', exact: true })).toBeVisible()

  await openView(page, 'Days')
  await focusTemplateOptionByValue(page, 'Wake up')
  await page.keyboard.press('Meta+A')
  await page.keyboard.type('Future plan item')
  await expect.poll(async () => storedTextForFocusedTemplateOption(page)).toBe('Future plan item')

  await generateDay(page)

  await expect(page.locator('input[type="date"]')).toHaveValue('2030-01-15')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const plan = state.plans?.find((candidate: { date: string }) => candidate.date === '2030-01-15')
        return plan?.items?.[0]?.text ?? null
      }),
    )
    .toBe('Future plan item')
})


test('blank template options show skip placeholder and skip generated plan item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const wakeRow = page.getByRole('listitem', { name: /Template item: Wake up/ })
  await wakeRow.getByRole('button', { name: '±' }).click()
  await expect
    .poll(async () =>
      wakeRow.locator('[data-template-option-text-input]').nth(1).evaluate((input) => input.getAttribute('data-placeholder')),
    )
    .toBe('(Skip)')

  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const firstItem = state.templates?.[0]?.items?.[0]
    const firstOption = firstItem?.options?.[0]
    if (!firstItem || !firstOption) return

    firstItem.options = [
      {
        ...firstOption,
        text: '',
        html: '',
        probability: 100,
      },
    ]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await generateDay(page)

  await expect.poll(async () => topLevelTexts(page)).not.toContain('Wake up')
  await expect.poll(async () => topLevelTexts(page)).not.toContain('')
})

test('typing in rich plan item text keeps the caret at the insertion point', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Meta+A')
  await page.keyboard.type('abc')

  await expect.poll(async () => activeInputValue(page)).toBe('abc')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(3)
})

test('rich plan item text restores the caret after focus returns', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.type('x')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)

  await page.evaluate(() => {
    const input = document.activeElement
    if (!(input instanceof HTMLElement) || !input.matches('[data-plan-text-input]')) return

    const collapsed = document.createRange()
    collapsed.selectNodeContents(input)
    collapsed.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(collapsed)
    document.dispatchEvent(new Event('selectionchange'))

    window.dispatchEvent(new FocusEvent('blur'))
    input.blur()
    input.focus()

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)

    selection?.removeAllRanges()
    selection?.addRange(range)
    window.dispatchEvent(new FocusEvent('focus'))
  })

  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)
})

test('rich plan item text restores the caret after visibility returns', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.type('x')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)

  await page.evaluate(() => {
    const input = document.activeElement
    if (!(input instanceof HTMLElement) || !input.matches('[data-plan-text-input]')) return

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })

  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)
})

test('rich plan item text restores the caret after tabbing away mid-edit', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await setCaretOffsetInFocusedEditor(page, 4)
  await page.keyboard.type('x')
  await expect.poll(async () => activeInputValue(page)).toBe('Wakex up')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)

  // Reproduce the native app-switch ordering: the input event has already saved the correct
  // caret, but the webview collapses the live DOM selection before it delivers editor blur.
  // Blur handling must not replace the input-time caret with that transient offset 0.
  await page.evaluate(async () => {
    const input = document.activeElement
    if (!(input instanceof HTMLElement) || !input.matches('[data-plan-text-input]')) return

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))

    input.blur()

    // The window blur may follow in a later task in the native webview.
    await new Promise((resolve) => window.setTimeout(resolve, 25))
    window.dispatchEvent(new FocusEvent('blur'))
  })

  // Return focus in a later task. Some webviews still report document.hasFocus() during the
  // editor blur, then deliver the window blur before the app actually enters the background.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLElement>('[data-plan-text-input]')
    if (!input) return
    input.focus()

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    window.dispatchEvent(new FocusEvent('focus'))
  })

  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(5)
})

test('global undo and redo batch text edits', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Meta+A')
  await page.keyboard.type('abc')
  await expect.poll(async () => activeInputValue(page)).toBe('abc')

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => activeInputValue(page)).toBe('Wake up')

  await page.keyboard.press('Meta+Shift+Z')
  await expect.poll(async () => activeInputValue(page)).toBe('abc')

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => activeInputValue(page)).toBe('Wake up')

  await page.keyboard.press('Meta+Shift+C')
  await expect.poll(async () => activeInputValue(page)).toBe('abc')
})

test('global undo reverts pasted rich text edits', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions are only configured for Chromium in this smoke test')

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: playwrightOrigin })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Meta+A')
  await page.keyboard.type('Typed')
  await expect.poll(async () => activeInputValue(page)).toBe('Typed')

  await page.evaluate(async () => {
    await navigator.clipboard.writeText('Pasted item')
  })
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => activeInputValue(page)).toBe('TypedPasted item')

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => activeInputValue(page)).toBe('Typed')

  await page.keyboard.press('Meta+Shift+Z')
  await expect.poll(async () => activeInputValue(page)).toBe('TypedPasted item')
})

test('global undo and redo apply to item movement', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await generateDay(page)
  const initialOrder = await topLevelTexts(page)
  const movedOrder = [initialOrder[1], initialOrder[0], ...initialOrder.slice(2)]

  await focusInputByValue(page, 'Wake up')
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(async () => topLevelTexts(page)).toEqual(movedOrder)

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => topLevelTexts(page)).toEqual(initialOrder)

  await page.keyboard.press('Meta+Shift+Z')
  await expect.poll(async () => topLevelTexts(page)).toEqual(movedOrder)

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => topLevelTexts(page)).toEqual(initialOrder)

  await page.keyboard.press('Meta+Shift+C')
  await expect.poll(async () => topLevelTexts(page)).toEqual(movedOrder)
})

test('day template rows support multi-select copy, cut, paste, and keyboard deletion', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Drag-to-select is intentionally disabled on mobile')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  await expect(page.getByRole('button', { name: 'Add child item' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete item' })).toHaveCount(0)
  const original = await topLevelTemplateOptionTexts(page)
  expect(original.length).toBeGreaterThanOrEqual(2)

  await focusTemplateOptionByValue(page, original[0])
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-template-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Escape')
  await dragSelectAcrossEditors(
    page,
    page.locator('[data-template-option-text-input]').filter({ hasText: original[0] }),
    page.locator('[data-template-option-text-input]').filter({ hasText: original[1] }),
  )
  await expect(page.locator('[data-template-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Meta+C')
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual([
    ...original.slice(0, 2),
    ...original.slice(0, 2),
    ...original.slice(2),
  ])

  await page.keyboard.press('Meta+X')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual(original)

  const deleteTarget = original.at(-1) as string
  await focusTemplateOptionByValue(page, deleteTarget)
  await setCaretOffsetInFocusedEditor(page, deleteTarget.length)
  await page.keyboard.press('Meta+Backspace')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual(original.slice(0, -1))
})

test('pasting a day-template item replaces the sole empty placeholder', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const sourceText = 'Wake up'
  const sourceInput = page.locator('[data-template-option-text-input]').filter({ hasText: sourceText })
  await sourceInput.locator('xpath=ancestor::*[@data-template-item-id][1]').getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('Meta+C')
  await page.locator('[aria-label="Select day template"] .dashed-edge').click()
  await page.keyboard.press('Meta+V')

  await expect(page.locator('[data-template-item-id]')).toHaveCount(1)
  await expect(page.locator('[data-template-option-text-input]')).toHaveText(sourceText)
})

test('pasting a list-template item replaces the sole empty placeholder', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()

  const sourceText = 'First item'
  const sourceInput = page.locator('[data-list-template-text-input]').filter({ hasText: sourceText })
  await sourceInput.locator('xpath=ancestor::*[@data-list-template-item-id][1]').getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('Meta+C')
  await page.locator('[aria-label="Select list"] .dashed-edge').click()
  await page.locator('[data-list-template-text-input]').fill('')
  await page.locator('[data-list-template-tab-id][aria-current="true"]').click()
  await page.keyboard.press('Meta+V')

  await expect(page.locator('[data-list-template-item-id]')).toHaveCount(1)
  await expect(page.locator('[data-list-template-text-input]')).toHaveText(sourceText)
})

test('day template items support horizontal boundary navigation and backspace merging', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Days')

  const original = await topLevelTemplateOptionTexts(page)
  expect(original.length).toBeGreaterThanOrEqual(2)

  await focusTemplateOptionByValue(page, original[0])
  await setCaretOffsetInFocusedEditor(page, original[0].length)
  await page.keyboard.press('ArrowRight')
  await expect
    .poll(async () => ({
      activeText: await activeTemplateOptionValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: original[1], caretOffset: 0 })

  await page.keyboard.press('ArrowLeft')
  await expect
    .poll(async () => ({
      activeText: await activeTemplateOptionValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: original[0], caretOffset: original[0].length })

  await focusTemplateOptionByValue(page, original[1])
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Backspace')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual([
    `${original[0]}${original[1]}`,
    ...original.slice(2),
  ])
  await expect
    .poll(async () => ({
      activeText: await activeTemplateOptionValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: `${original[0]}${original[1]}`, caretOffset: original[0].length })

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => topLevelTemplateOptionTexts(page)).toEqual(original)
})

test('list template items support horizontal boundary navigation and backspace merging', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Add list item' }).click()

  const inputs = page.locator('[data-list-template-text-input]')
  await inputs.nth(1).fill('Second item')
  await inputs.first().focus()
  await setCaretOffsetInFocusedEditor(page, 'First item'.length)
  await page.keyboard.press('ArrowRight')
  await expect
    .poll(async () => ({
      activeText: await activeListTemplateItemValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'Second item', caretOffset: 0 })

  await page.keyboard.press('ArrowLeft')
  await expect
    .poll(async () => ({
      activeText: await activeListTemplateItemValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'First item', caretOffset: 'First item'.length })

  await inputs.nth(1).focus()
  await setCaretOffsetInFocusedEditor(page, 0)
  await page.keyboard.press('Backspace')
  await expect.poll(async () => listTemplateTopLevelTexts(page)).toEqual(['First itemSecond item'])
  await expect
    .poll(async () => ({
      activeText: await activeListTemplateItemValue(page),
      caretOffset: await caretOffsetInFocusedEditor(page),
    }))
    .toEqual({ activeText: 'First itemSecond item', caretOffset: 'First item'.length })

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => listTemplateTopLevelTexts(page)).toEqual(['First item', 'Second item'])
})

test('shift vertical arrows select multiline list-template text until the caret reaches an edge line', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Add list item' }).click()

  const inputs = page.locator('[data-list-template-text-input]')
  await inputs.nth(1).fill('Second item')
  await inputs.first().focus()
  await inputs.first().evaluate((editor) => {
    editor.innerHTML = 'Top<br>Middle<br>Bottom'
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  })

  await setCaretOffsetInFocusedEditor(page, 6)
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(async () => selectedText(page)).toMatch(/\S/)
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(0)

  await setCaretOffsetInFocusedEditor(page, 11)
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-plan-item-id].selected, [data-list-template-item-id].selected')).toHaveCount(2)
})

test('list template indent and outdent preserve the caret position', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Add list item' }).click()

  const second = page.locator('[data-list-template-text-input]').nth(1)
  await second.fill('Second item')
  await second.focus()
  await setCaretOffsetInFocusedEditor(page, 3)
  await page.keyboard.press('Tab')

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        const items = state.listTemplates?.[0]?.items ?? []
        return {
          topLevel: items.map((item: { text: string }) => item.text),
          firstChildren: items[0]?.children?.map((item: { text: string }) => item.text) ?? [],
        }
      }),
    )
    .toEqual({ topLevel: ['First item'], firstChildren: ['Second item'] })
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(3)

  await page.keyboard.press('Shift+Tab')
  await expect.poll(async () => listTemplateTopLevelTexts(page)).toEqual(['First item', 'Second item'])
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(3)
})

test('list template items support rich text formatting shortcuts while over the word cap', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Unlock to edit max word count' }).click()
  await page.getByRole('spinbutton', { name: 'max' }).fill('1')

  const editor = page.locator('[data-list-template-text-input]').first()
  await editor.focus()

  for (const [shortcut, editorTag, storedTag] of [
    ['Meta+B', 'b', 'strong'],
    ['Meta+I', 'i', 'em'],
    ['Meta+U', 'u', 'u'],
    ['Meta+Shift+S', 'strike', 's'],
  ] as const) {
    await page.keyboard.press('Meta+A')
    await page.keyboard.press(shortcut)

    await expect.poll(async () => editor.evaluate((element) => element.innerHTML)).toContain(`<${editorTag}>`)
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
          return state.listTemplates?.[0]?.items?.[0]?.html ?? ''
        }),
      )
      .toContain(`<${storedTag}>`)
    await expect.poll(async () => selectedText(page)).toBe('First item')
  }
})

test('list-template word cap allows one trailing space and letters within a word', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Open navigation' }).click()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Unlock to edit max word count' }).click()
  await page.getByRole('spinbutton', { name: 'max' }).fill('2')
  await page.getByRole('button', { name: 'Add list item' }).click()

  const editors = page.locator('[data-list-template-text-input]')
  await editors.first().fill('base')

  const editor = editors.nth(1)
  const probability = page.getByLabel('Appearance probability').nth(1)
  await probability.focus()
  await page.keyboard.press('Home')
  await expect(probability).toHaveValue('5')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight')
  await expect(probability).toHaveValue('25')

  await editor.fill('')
  await editor.focus()
  await page.keyboard.type('one two three four')

  const textAtLimit = 'one two three four'
  await expect(editor).toHaveText(textAtLimit)
  await expect(page.locator('.word-cap-count')).toContainText('2 / 2 expected words')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(textAtLimit.length)

  // One trailing space is allowed even though a fifth 25%-probability word
  // would raise the exact total from 2 to 2.25.
  await page.keyboard.press('Space')
  const trailingSpaceOffset = textAtLimit.length + 1
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(trailingSpaceOffset)

  // Additional spaces and a new word are rejected without moving the caret.
  await page.keyboard.press('Space')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(trailingSpaceOffset)
  await page.keyboard.type('five')

  await expect(editor).not.toContainText('five')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(trailingSpaceOffset)

  // Letters inside an existing word do not increase the word count, so they
  // remain editable at the cap.
  await setCaretOffsetInFocusedEditor(page, textAtLimit.length)
  await page.keyboard.type('x')

  await expect(editor).toContainText('one two three fourx')
  await expect.poll(async () => caretOffsetInFocusedEditor(page)).toBe(trailingSpaceOffset)
})

test('list template appearance slider uses the full visible track for pointer dragging', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()

  const probability = page.getByLabel('Appearance probability')
  await dragRangeToRatio(page, probability, 0)
  await expect(probability).toHaveValue('5')
  await dragRangeToRatio(page, probability, 1)
  await expect(probability).toHaveValue(await probability.getAttribute('max') ?? '100')
})

test('dragging a selected list-template probability applies it to every selected row', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Add list item' }).click()

  const inputs = page.locator('[data-list-template-text-input]')
  await inputs.nth(1).fill('Second item')
  await inputs.first().focus()
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')

  const selectedRows = page.locator('[data-list-template-item-id].selected')
  await expect(selectedRows).toHaveCount(2)
  const probabilities = selectedRows.getByLabel('Appearance probability')
  await expect(probabilities).toHaveCount(2)
  const originalProbabilities = await inputValues(probabilities)

  // The list-template range is 5–100 in 5-point steps; 11/19 lands on 60.
  await dragRangeToRatio(page, probabilities.first(), 11 / 19)
  await expect.poll(async () => inputValues(probabilities)).toEqual(['60', '60'])
  await expect(selectedRows).toHaveCount(2)

  await page.keyboard.press('Meta+Z')
  await expect.poll(async () => inputValues(page.getByLabel('Appearance probability'))).toEqual(originalProbabilities)
  await inputs.first().focus()
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Shift+ArrowDown')

  for (const modifier of ['Alt+', 'Alt+Shift+', 'Meta+', 'Meta+Shift+', '', 'Shift+']) {
    await page.keyboard.press(`${modifier}[`)
    await expect.poll(async () => inputValues(probabilities)).toEqual(['95', '95'])
    await page.keyboard.press(`${modifier}]`)
    await expect.poll(async () => inputValues(probabilities)).toEqual(['100', '100'])
  }
  await expect(selectedRows).toHaveCount(2)
})

test('nested list items include ancestor probabilities in expected words and cap checks', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const now = new Date().toISOString()
    type SeedItem = {
      id: string
      text: string
      html: string
      probability: number
      children: SeedItem[]
    }
    const item = (
      id: string,
      text: string,
      probability: number,
      children: SeedItem[] = [],
    ): SeedItem => ({ id, text, html: text, probability, children })

    localStorage.setItem(
      'balance.appState.v1',
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'test-device',
        localSequence: 0,
        historyRevision: 0,
        activePlanDate: now.slice(0, 10),
        templates: [],
        plans: [],
        listTemplates: [
          {
            id: 'list_template_nested_words',
            name: 'Nested words',
            maxExpectedWords: 5,
            items: [
              item('parent', 'parent words', 50, [
                item('child', 'one two three four', 50, [
                  item('grandchild', 'one two three four five six seven eight', 50),
                ]),
              ]),
              item('root_sibling', 'root', 100),
            ],
            createdAt: now,
            updatedAt: now,
          },
        ],
        lists: [],
        metrics: [],
        metricEntries: [],
        goals: [],
        goalCompletions: [],
        operations: [],
      }),
    )
  })
  await page.reload()
  await openView(page, 'Lists')

  await expect(page.locator('.word-cap-count')).toContainText('4 / 5 expected words')

  const grandchild = page.locator('[data-list-template-text-input-id="grandchild"]')
  await grandchild.fill('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen')

  await expect(grandchild).toHaveText(
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen',
  )
  await expect(page.locator('.word-cap-count')).toContainText('5 / 5 expected words')
})

test('list template rows share multi-select clipboard behavior and hide mouse-only actions', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Drag-to-select is intentionally disabled on mobile')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('button', { name: 'Add list item' }).click()

  const listInputs = page.locator('[data-list-template-text-input]')
  await expect(listInputs).toHaveCount(2)
  await listInputs.nth(1).fill('Second item')
  await expect(page.getByRole('button', { name: 'Add child item' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete item' })).toHaveCount(0)
  await expect
    .poll(async () => {
      const slider = page.getByLabel('Appearance probability').first()
      const thumb = slider.locator('xpath=..').locator('.thumb')
      const sliderBox = await slider.boundingBox()
      const thumbBox = await thumb.boundingBox()
      return Boolean(sliderBox && thumbBox && thumbBox.height > 0 && sliderBox.height >= thumbBox.height)
    })
    .toBe(true)

  const first = page.locator('[data-list-template-text-input-id]').filter({ hasText: 'First item' })
  await first.focus()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('[data-list-template-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Escape')
  await dragSelectAcrossEditors(page, first, listInputs.nth(1))
  await expect(page.locator('[data-list-template-item-id].selected')).toHaveCount(2)

  await page.keyboard.press('Meta+C')
  await page.keyboard.press('Meta+V')
  await expect.poll(async () => listTemplateTopLevelTexts(page)).toEqual([
    'First item',
    'Second item',
    'First item',
    'Second item',
  ])

  await page.keyboard.press('Backspace')
  await expect.poll(async () => listTemplateTopLevelTexts(page)).toEqual(['First item', 'Second item'])

  const firstRow = page.getByRole('listitem', { name: 'List item: First item' })
  const secondRow = page.getByRole('listitem', { name: 'List item: Second item' })
  await pointerDrag(page, firstRow.getByRole('button', { name: 'Drag to move item' }), secondRow, 'inside')
  await expect.poll(async () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const items = state.listTemplates?.[0]?.items ?? []
    return {
      roots: items.map((item: { text: string }) => item.text),
      children: items[0]?.children?.map((item: { text: string }) => item.text) ?? [],
    }
  })).toEqual({ roots: ['Second item'], children: ['First item'] })
})

test('list template tabs stay pinned and selection and scroll positions survive a reload', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const now = new Date().toISOString()
    const makeItems = (prefix: string) =>
      Array.from({ length: 40 }, (_, index) => ({
        id: `${prefix}_item_${index}`,
        text: `${prefix} item ${index + 1}`,
        html: `${prefix} item ${index + 1}`,
        children: [],
      }))

    localStorage.setItem(
      'balance.appState.v1',
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'test-device',
        localSequence: 0,
        historyRevision: 0,
        activePlanDate: now.slice(0, 10),
        templates: [],
        plans: [],
        listTemplates: [
          {
            id: 'list_template_alpha',
            name: 'Alpha',
            maxExpectedWords: 100,
            items: makeItems('Alpha'),
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'list_template_beta',
            name: 'Beta',
            maxExpectedWords: 100,
            items: makeItems('Beta'),
            createdAt: now,
            updatedAt: now,
          },
        ],
        lists: [],
        metrics: [],
        metricEntries: [],
        goals: [],
        goalCompletions: [],
        operations: [],
      }),
    )
  })
  await page.reload()
  await openView(page, 'Lists')

  const currentScrollTop = () =>
    page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>('.workspace')
      return window.innerWidth <= 760 ? window.scrollY : (workspace?.scrollTop ?? 0)
    })
  const setScrollTop = (top: number) =>
    page.evaluate((nextTop) => {
      const workspace = document.querySelector<HTMLElement>('.workspace')
      if (window.innerWidth <= 760) window.scrollTo(0, nextTop)
      else if (workspace) workspace.scrollTop = nextTop
    }, top)

  await setScrollTop(620)
  await expect.poll(currentScrollTop).toBe(620)

  const templateRail = page.getByRole('navigation', { name: 'Select list' })
  const wordCapBar = page.locator('.word-cap-bar')
  await expect(templateRail).toBeVisible()
  await expect(wordCapBar).toBeVisible()
  await expect
    .poll(async () => {
      const railBox = await templateRail.boundingBox()
      const wordCapBox = await wordCapBar.boundingBox()
      const mobileHeader = page.locator('.mobile-app-header')
      const headerBox = await mobileHeader.isVisible() ? await mobileHeader.boundingBox() : null
      const pinnedTop = headerBox ? headerBox.y + headerBox.height : 0
      return railBox && wordCapBox
        ? {
            railPinnedToViewport: Math.abs(railBox.y - pinnedTop) <= 1,
            wordCapInRail: wordCapBox.y >= railBox.y && wordCapBox.y + wordCapBox.height <= railBox.y + railBox.height,
          }
        : null
    })
    .toEqual({ railPinnedToViewport: true, wordCapInRail: true })
  await expect(page.locator('.word-cap-edit')).toHaveCSS('opacity', '1')

  const alphaTab = page.getByRole('button', { name: 'Alpha', exact: true })
  const betaTab = page.getByRole('button', { name: 'Beta', exact: true })
  await page.keyboard.press('Alt+W')
  await expect(betaTab).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Alt+Q')
  await expect(alphaTab).toHaveAttribute('aria-current', 'true')
  await expect.poll(currentScrollTop).toBe(620)

  await betaTab.click()
  await expect.poll(currentScrollTop).toBe(0)
  await setScrollTop(340)
  await expect.poll(currentScrollTop).toBe(340)

  await alphaTab.click()
  await expect.poll(currentScrollTop).toBe(620)
  await betaTab.click()
  await expect.poll(currentScrollTop).toBe(340)

  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('balance:listTemplatesViewState') || 'null')),
    )
    .toEqual({
      selectedTemplateId: 'list_template_beta',
      scrollTopsByTemplate: {
        list_template_alpha: 620,
        list_template_beta: 340,
      },
    })

  await page.reload()
  await openView(page, 'Lists')
  await expect(page.getByRole('button', { name: 'Beta', exact: true })).toHaveAttribute('aria-current', 'true')
  await expect.poll(currentScrollTop).toBe(340)
})

test('list template tabs can be dragged to persist a new order without changing the selection', async ({ page }, testInfo) => {
  // Keep both tabs visible alongside the word cap while testing the reorder.
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 650, height: 851 })
  await page.goto('/')
  await page.evaluate(() => {
    const now = new Date().toISOString()
    localStorage.setItem(
      'balance.appState.v1',
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'test-device',
        localSequence: 0,
        historyRevision: 0,
        activePlanDate: now.slice(0, 10),
        templates: [],
        plans: [],
        listTemplates: ['Alpha', 'Beta', 'Gamma'].map((name) => ({
          id: `list_template_${name.toLowerCase()}`,
          name,
          maxExpectedWords: 0,
          items: [],
          createdAt: now,
          updatedAt: now,
        })),
        lists: [],
        metrics: [],
        metricEntries: [],
        goals: [],
        goalCompletions: [],
        operations: [],
      }),
    )
  })
  await page.reload()
  await openView(page, 'Lists')

  const alphaTab = page.getByRole('button', { name: 'Alpha', exact: true })
  const betaTab = page.getByRole('button', { name: 'Beta', exact: true })
  await horizontalPointerDrag(page, alphaTab, betaTab, 'after')

  await expect(alphaTab).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
        return state.listTemplates?.map((template: { name: string }) => template.name) ?? []
      }),
    )
    .toEqual(['Beta', 'Alpha', 'Gamma'])
  await expect(page.locator('[data-list-template-tab-id]')).toHaveText(['Beta', 'Alpha', 'Gamma'])
})

test('archiving a list hides it from Lists and it can be unarchived from List History', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Errands')

  await page.getByRole('button', { name: 'Archive list' }).click()
  await expect(page.getByRole('heading', { name: 'No lists yet' })).toBeVisible()
  await expect(page.locator('[data-list-template-tab-id]')).toHaveCount(0)

  await page.getByRole('button', { name: 'View List History', exact: true }).click()
  const historyChip = page.locator('.rail-chip:visible', { hasText: 'Errands' })
  await expect(historyChip).toContainText('Archived')
  await historyChip.click()
  await page.getByRole('button', { name: 'Unarchive' }).click()
  await expect(historyChip).not.toContainText('Archived')

  await page.getByRole('button', { name: '← Back to Lists' }).click()
  await expect(page.getByLabel('List name')).toHaveValue('Errands')
})

async function topLevelPlanItemTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return (state.plans?.[0]?.items ?? []).map((item: { text: string }) => item.text)
  })
}

async function seedPlanItems(page: import('@playwright/test').Page, texts: string[]) {
  await page.goto('/')
  await page.evaluate((itemTexts) => {
    const date = new Date().toISOString().slice(0, 10)
    const state = {
      schemaVersion: 1,
      deviceId: 'test-device',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: date,
      templates: [],
      plans: [
        {
          id: 'plan_test',
          date,
          dailyReminder: '',
          items: itemTexts.map((text, index) => ({
            id: `item_${index}`,
            text,
            html: text,
            done: false,
            startMinutes: null,
            endMinutes: null,
            children: [],
          })),
        },
      ],
      goals: [],
      goalCompletions: [],
      operations: [],
    }
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, texts)
  await page.reload()
  await expect(page.locator('[data-plan-text-input]').first()).toBeVisible()
}

type SeedPlanTreeItem = {
  id: string
  text: string
  done?: boolean
  children: SeedPlanTreeItem[]
}

async function seedPlanTree(
  page: import('@playwright/test').Page,
  items: SeedPlanTreeItem[],
  planDate = todayISO(),
) {
  await page.goto('/')
  await page.evaluate(({ seedItems, date }) => {
    const normalize = (item: SeedPlanTreeItem): SeedPlanTreeItem & {
      html: string
      done: boolean
      startMinutes: null
      endMinutes: null
    } => ({
      ...item,
      html: item.text,
      done: item.done ?? false,
      startMinutes: null,
      endMinutes: null,
      children: item.children.map(normalize),
    })
    localStorage.setItem(
      'balance.appState.v1',
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'test-device',
        localSequence: 0,
        historyRevision: 0,
        activePlanDate: date,
        templates: [],
        plans: [{ id: 'plan_test', date, dailyReminder: '', items: seedItems.map(normalize) }],
        goals: [],
        goalCompletions: [],
        operations: [],
      }),
    )
  }, { seedItems: items, date: planDate })
  await page.reload()
  await expect(page.locator('[data-plan-text-input]').first()).toBeVisible()
}

async function planTreeAndDepths(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    type StoredItem = { id: string; children: StoredItem[] }
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const strip = (item: StoredItem): StoredItem => ({ id: item.id, children: item.children.map(strip) })
    const depths = Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>('[data-plan-item-id]')).map((row) => [
        row.dataset.planItemId,
        Number(row.dataset.planItemDepth),
      ]),
    )
    return { tree: (state.plans?.[0]?.items ?? []).map(strip), depths }
  })
}

async function seedListItems(page: import('@playwright/test').Page, texts: string[]) {
  await page.goto('/')
  await page.evaluate((itemTexts) => {
    const date = new Date().toISOString().slice(0, 10)
    const items = itemTexts.map((text, index) => ({
      id: `list_item_${index}`,
      text,
      html: text,
      done: false,
      startMinutes: null,
      endMinutes: null,
      children: [],
    }))
    const state = {
      schemaVersion: 1,
      deviceId: 'test-device',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: date,
      templates: [],
      plans: [],
      listTemplates: [
        {
          id: 'list_template_test',
          name: 'Victory list',
          maxExpectedWords: 100,
          items: items.map((item) => ({ ...item, probability: 100 })),
        },
      ],
      lists: [
        {
          id: 'list_test',
          listTemplateId: 'list_template_test',
          date,
          items,
        },
      ],
      metrics: [],
      metricEntries: [],
      goals: [],
      goalCompletions: [],
      operations: [],
    }
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, texts)
  await page.reload()
}

async function focusInputByValue(page: import('@playwright/test').Page, value: string) {
  await page.evaluate((expectedValue) => {
    const input = Array.from(document.querySelectorAll<HTMLElement>('[data-plan-text-input]')).find(
      (candidate) => candidate.textContent === expectedValue,
    )
    input?.focus()
  }, value)
}

async function openSidebarPage(page: import('@playwright/test').Page, name: string, _mobile: boolean) {
  await openView(page, name)
}

async function activeInputValue(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-plan-text-input]') ? active.textContent : null
  })
}

async function activeInputCaretOffset(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const selection = document.getSelection()
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-input]') || !selection?.rangeCount) return null
    const caret = selection.getRangeAt(0)
    if (!active.contains(caret.startContainer)) return null
    const beforeCaret = document.createRange()
    beforeCaret.selectNodeContents(active)
    beforeCaret.setEnd(caret.startContainer, caret.startOffset)
    return beforeCaret.toString().length
  })
}

async function planItemTimeRange(page: import('@playwright/test').Page, text: string) {
  return page.evaluate((expectedText) => {
    const visit = (items: Array<{ text: string; startMinutes: number | null; endMinutes: number | null; children: unknown[] }>): [number | null, number | null] | null => {
      for (const item of items) {
        if (item.text === expectedText) return [item.startMinutes, item.endMinutes]
        const match = visit(item.children as Array<{ text: string; startMinutes: number | null; endMinutes: number | null; children: unknown[] }>)
        if (match) return match
      }

      return null
    }

    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return visit(state.plans?.[0]?.items ?? [])
  }, text)
}

async function planItemStoredTime(page: import('@playwright/test').Page, text: string) {
  return page.evaluate((expectedText) => {
    type Item = {
      text: string
      startMinutes: number | null
      endMinutes: number | null
      timeHidden?: boolean | null
      children: Item[]
    }
    const visit = (items: Item[]): Item | null => {
      for (const item of items) {
        if (item.text === expectedText) return item
        const match = visit(item.children)
        if (match) return match
      }
      return null
    }

    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const item = visit(state.plans?.[0]?.items ?? [])
    return item
      ? {
          startMinutes: item.startMinutes,
          endMinutes: item.endMinutes,
          timeHidden: item.timeHidden ?? null,
          hasTimeHiddenField: Object.prototype.hasOwnProperty.call(item, 'timeHidden'),
        }
      : null
  }, text)
}

async function templateItemTimeRange(page: import('@playwright/test').Page, text: string) {
  return page.evaluate((expectedText) => {
    type Item = {
      options?: Array<{ text: string }>
      startMinutes: number | null
      endMinutes: number | null
      children: Item[]
    }
    const visit = (items: Item[]): [number | null, number | null] | null => {
      for (const item of items) {
        if (item.options?.[0]?.text === expectedText) return [item.startMinutes, item.endMinutes]
        const match = visit(item.children)
        if (match) return match
      }
      return null
    }

    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return visit(state.templates?.[0]?.items ?? [])
  }, text)
}

async function setFocusedEditorHTML(page: import('@playwright/test').Page, html: string) {
  await page.evaluate((nextHTML) => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-input]')) return
    active.innerHTML = nextHTML
    active.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  }, html)
}

async function setCaretOffsetInFocusedEditor(page: import('@playwright/test').Page, offset: number) {
  await page.evaluate((targetOffset) => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-rich-text-input]')) return

    const walker = document.createTreeWalker(active, NodeFilter.SHOW_TEXT)
    let remaining = targetOffset
    let targetNode: Node = active
    let nodeOffset = 0
    let node = walker.nextNode()

    while (node) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) {
        targetNode = node
        nodeOffset = remaining
        break
      }
      remaining -= length
      node = walker.nextNode()
    }

    if (!node) {
      targetNode = active
      nodeOffset = active.childNodes.length
    }

    const range = document.createRange()
    range.setStart(targetNode, nodeOffset)
    range.collapse(true)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, offset)
}

async function richHTMLForFocusedItem(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-plan-text-input]') ? active.innerHTML : null
  })
}

async function activeItemRichTextState(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-input]')) return null

    const itemId = active.dataset.planTextInputId
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const findItem = (
      items: Array<{ id: string; text: string; html: string; children?: unknown[] }>,
    ): { text: string; html: string } | null => {
      for (const item of items) {
        if (item.id === itemId) return item
        const child = findItem((item.children ?? []) as Array<{ id: string; text: string; html: string; children?: unknown[] }>)
        if (child) return child
      }
      return null
    }
    const item = findItem(state.plans?.[0]?.items ?? [])
    const values = [active.textContent ?? '', active.innerHTML, item?.text ?? '', item?.html ?? '']

    return {
      domText: active.textContent ?? '',
      innerHTML: active.innerHTML,
      storedText: item?.text ?? '',
      storedHTML: item?.html ?? '',
      isNewlineOnly: values.some((value) => value.length > 0 && value.trim() === ''),
    }
  })
}

async function storedHTMLForFocusedItem(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-input]')) return null

    const itemId = active.dataset.planTextInputId
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const findItem = (items: Array<{ id: string; html: string; children?: unknown[] }>): string | null => {
      for (const item of items) {
        if (item.id === itemId) return item.html
        const childHTML = findItem((item.children ?? []) as Array<{ id: string; html: string; children?: unknown[] }>)
        if (childHTML !== null) return childHTML
      }
      return null
    }

    return findItem(state.plans?.[0]?.items ?? [])
  })
}

async function focusTemplateOptionByValue(page: import('@playwright/test').Page, value: string) {
  await page.evaluate((expectedValue) => {
    const input = Array.from(document.querySelectorAll<HTMLElement>('[data-template-option-text-input]')).find(
      (candidate) => candidate.textContent === expectedValue,
    )
    input?.focus()
  }, value)
}

async function activeTemplateOptionValue(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-template-option-text-input]') ? active.textContent : null
  })
}

async function activeListTemplateItemValue(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-list-template-text-input]') ? active.textContent : null
  })
}

async function richHTMLForFocusedTemplateOption(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-template-option-text-input]') ? active.innerHTML : null
  })
}

async function storedHTMLForFocusedTemplateOption(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-template-option-text-input]')) return null

    const optionId = active.dataset.templateOptionTextInputId
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const findOption = (
      items: Array<{ options?: Array<{ id: string; html: string }>; children?: unknown[] }>,
    ): string | null => {
      for (const item of items) {
        const option = item.options?.find((candidate) => candidate.id === optionId)
        if (option) return option.html
        const childHTML = findOption((item.children ?? []) as Array<{ options?: Array<{ id: string; html: string }>; children?: unknown[] }>)
        if (childHTML !== null) return childHTML
      }
      return null
    }

    return findOption(state.templates?.[0]?.items ?? [])
  })
}

async function storedTextForFocusedTemplateOption(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches('[data-template-option-text-input]')) return null

    const optionId = active.dataset.templateOptionTextInputId
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const findOption = (
      items: Array<{ options?: Array<{ id: string; text: string }>; children?: unknown[] }>,
    ): string | null => {
      for (const item of items) {
        const option = item.options?.find((candidate) => candidate.id === optionId)
        if (option) return option.text
        const childText = findOption((item.children ?? []) as Array<{ options?: Array<{ id: string; text: string }>; children?: unknown[] }>)
        if (childText !== null) return childText
      }
      return null
    }

    return findOption(state.templates?.[0]?.items ?? [])
  })
}

async function firstPlanItemHTML(page: import('@playwright/test').Page) {
  return page.evaluate(() => document.querySelector<HTMLElement>('[data-plan-text-input]')?.innerHTML ?? null)
}

async function selectedText(page: import('@playwright/test').Page) {
  return page.evaluate(() => document.getSelection()?.toString() ?? '')
}

async function inputValues(inputs: import('@playwright/test').Locator) {
  return inputs.evaluateAll((elements) => elements.map((element) => (element as HTMLInputElement).value))
}

async function dragRangeToRatio(
  page: import('@playwright/test').Page,
  slider: import('@playwright/test').Locator,
  ratio: number,
) {
  const bounds = await slider.boundingBox()
  if (!bounds) throw new Error('Missing slider geometry')
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(bounds.x, y)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * ratio, y)
  await page.mouse.up()
}

async function caretOffsetInFocusedEditor(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const selection = document.getSelection()
    if (
      !(active instanceof HTMLElement) ||
      !active.matches('[data-plan-text-input], [data-template-option-text-input], [data-list-template-text-input]') ||
      !selection ||
      selection.rangeCount === 0
    ) {
      return null
    }

    const range = selection.getRangeAt(0).cloneRange()
    range.selectNodeContents(active)
    range.setEnd(selection.anchorNode ?? active, selection.anchorOffset)
    return range.toString().length
  })
}

async function lineBreaksBeforeFocusedCaret(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const selection = document.getSelection()
    if (!(active instanceof HTMLElement) || !active.matches('[data-plan-text-input]') || !selection?.rangeCount) return null

    const range = document.createRange()
    range.selectNodeContents(active)
    range.setEnd(selection.focusNode ?? active, selection.focusOffset)
    return range.cloneContents().querySelectorAll('br').length
  })
}

async function topLevelTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.plans?.[0]?.items?.map((item: { text: string }) => item.text) ?? []
  })
}

async function activePlanTopLevelTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    const plan = state.plans?.find((candidate: { date: string }) => candidate.date === state.activePlanDate)
    return plan?.items?.map((item: { text: string }) => item.text) ?? []
  })
}

async function topLevelTemplateOptionTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.templates?.[0]?.items?.map((item: { options?: Array<{ text: string }> }) => item.options?.[0]?.text ?? '') ?? []
  })
}

async function listTemplateTopLevelTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.listTemplates?.[0]?.items?.map((item: { text: string }) => item.text) ?? []
  })
}

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T12:00:00`)
  parsed.setDate(parsed.getDate() + days)
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function pointerDrag(
  page: import('@playwright/test').Page,
  source: import('@playwright/test').Locator,
  target: import('@playwright/test').Locator,
  placement: 'before' | 'inside' | 'after',
) {
  await source.scrollIntoViewIfNeeded()
  await target.scrollIntoViewIfNeeded()
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  if (!sourceBox || !targetBox) throw new Error('Missing drag geometry')

  const targetY =
    placement === 'before'
      ? targetBox.y + 3
      : placement === 'after'
        ? targetBox.y + targetBox.height - 3
        : targetBox.y + targetBox.height / 2

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetBox.x + Math.min(160, targetBox.width / 2), targetY, { steps: 8 })
  await page.mouse.up()
}

async function horizontalPointerDrag(
  page: import('@playwright/test').Page,
  source: import('@playwright/test').Locator,
  target: import('@playwright/test').Locator,
  placement: 'before' | 'after',
) {
  await source.scrollIntoViewIfNeeded()
  await target.scrollIntoViewIfNeeded()
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  if (!sourceBox || !targetBox) throw new Error('Missing tab drag geometry')

  const targetX = placement === 'before' ? targetBox.x + 3 : targetBox.x + targetBox.width - 3
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetBox.y + targetBox.height / 2, { steps: 8 })
  await page.mouse.up()
}

async function dragSelectAcrossEditors(
  page: import('@playwright/test').Page,
  source: import('@playwright/test').Locator,
  target: import('@playwright/test').Locator,
) {
  await source.scrollIntoViewIfNeeded()
  await target.scrollIntoViewIfNeeded()
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  if (!sourceBox || !targetBox) throw new Error('Missing selection drag geometry')

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 8 })
  await page.mouse.up()
}

async function verticalDrag(page: import('@playwright/test').Page, source: import('@playwright/test').Locator, yDelta: number) {
  const sourceBox = await source.boundingBox()
  if (!sourceBox) throw new Error('Missing drag geometry')

  const x = sourceBox.x + sourceBox.width / 2
  const y = sourceBox.y + sourceBox.height / 2

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + yDelta, { steps: 4 })
  await page.mouse.up()
}

async function altVerticalDrag(page: import('@playwright/test').Page, source: import('@playwright/test').Locator, yDelta: number) {
  const sourceBox = await source.boundingBox()
  if (!sourceBox) throw new Error('Missing drag geometry')

  const x = sourceBox.x + sourceBox.width / 2
  const y = sourceBox.y + sourceBox.height / 2

  await page.keyboard.down('Alt')
  try {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + yDelta, { steps: 4 })
    await page.mouse.up()
  } finally {
    await page.keyboard.up('Alt')
  }
}


test('probability shortcuts target the list item at the caret and allow typing brackets', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  const input = page.locator('[data-list-template-text-input]').first()
  await input.fill('Caret item')
  const probability = page.getByLabel('Appearance probability').first()
  for (const modifier of ['Alt+', 'Alt+Shift+', 'Meta+', 'Meta+Shift+']) {
    await page.keyboard.press(`${modifier}[`)
    await expect(probability).toHaveValue('95')
    await page.keyboard.press(`${modifier}]`)
    await expect(probability).toHaveValue('100')
  }
  await page.keyboard.press('[')
  await page.keyboard.press(']')
  await expect(input).toContainText('[]')
  await expect(probability).toHaveValue('100')
})
