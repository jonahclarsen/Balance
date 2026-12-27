import { expect, type Page } from '@playwright/test'

// Page content can also contain buttons named like nav items, such as Settings.
export function primaryNavigation(page: Page) {
  return page.getByRole('navigation', { name: 'Primary', exact: true })
}

export async function showPrimaryNavigation(page: Page) {
  const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
  // A closing drawer can still have visible button rectangles during its
  // transition. Its expanded state tells us whether it needs opening.
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') {
    await menu.click()
  }
}

export async function hidePrimaryNavigation(page: Page) {
  const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
  if (!await menu.isVisible()) return
  const drawer = page.getByRole('complementary', { name: 'Primary navigation drawer' })
  // The app may already be closing it, as day generation does.
  if (await menu.getAttribute('aria-expanded') === 'true') {
    await drawer.getByRole('button', { name: 'Close navigation', exact: true }).click()
  }
  await expect(drawer).toBeHidden()
}

export async function openView(page: Page, name: string) {
  await showPrimaryNavigation(page)
  const drawer = page.getByRole('complementary', { name: 'Primary navigation drawer' })
  const button = drawer.locator('button[data-nav-view]').and(drawer.getByRole('button', { name, exact: true }))
  await button.click()
  if (await page.getByRole('button', { name: 'Open navigation', exact: true }).isVisible()) {
    await expect(page.getByRole('complementary', { name: 'Primary navigation drawer' })).toBeHidden()
  }
}

// The Notes list stays hidden until the menu button is hovered, or tapped in
// the phone layout.
const phoneLayout = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 760px)').matches)

export async function openNoteList(page: Page) {
  const sidebar = page.locator('.notes-sidebar')
  const toggle = page.locator('.notes-drawer-toggle')
  if (!await phoneLayout(page)) await toggle.hover()
  else if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(sidebar).toBeVisible()
  // Let it finish sliding in so its bounds are final.
  await sidebar.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
}

// Moving the pointer off the list hides it again, or tapping beside it on phones.
export async function closeNoteList(page: Page) {
  if (await phoneLayout(page)) {
    if (await page.locator('.notes-drawer-toggle').getAttribute('aria-expanded') === 'true') {
      await page.mouse.click(page.viewportSize()!.width - 4, page.viewportSize()!.height / 2)
    }
    await expect(page.locator('.notes-sidebar')).toBeHidden()
    return
  }
  const workspace = await page.locator('.notes-workspace').first().boundingBox()
  if (!workspace) throw new Error('Notes workspace is not visible')
  await page.mouse.move(workspace.x + workspace.width - 4, workspace.y + workspace.height / 2)
  await expect(page.locator('.notes-sidebar')).toBeHidden()
}

// The Bin opens from the page header, or from the note list on phones.
export async function openNotesBin(page: Page) {
  if (await phoneLayout(page)) {
    await openNoteList(page)
    await page.locator('.notes-sidebar').getByRole('button', { name: 'View Bin', exact: true }).click()
    await closeNoteList(page)
  } else {
    await page.locator('.notes-page-actions').getByRole('button', { name: 'View Bin', exact: true }).click()
  }
}

export async function generateDay(page: Page) {
  const drawer = page.getByRole('complementary', { name: 'Primary navigation drawer' })
  const button = drawer.getByRole('button', { name: 'Generate day', exact: true })
  await showPrimaryNavigation(page)
  // Generation controls live on Today; returning from a template preserves the selected date.
  if (await button.count() === 0) {
    await openView(page, 'Today')
    await showPrimaryNavigation(page)
  }
  await button.click()
  await page.getByRole('dialog', { name: 'Choose a day template' })
    .locator('button[aria-current=true]').click()
  // Keyboard presses skip locator handlers, so pass the check before returning.
  if (skippingCalendarCheck.has(page)) {
    const check = calendarCheck(page)
    if (await check.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
      await check.getByRole('button', { name: 'Done' }).click()
    }
    // On a slow machine the wait can time out while the handler is still
    // closing the check, so make sure it is gone before any typing starts.
    await expect(check).toBeHidden({ timeout: 15_000 })
  }
}

// Day generation opens with the calendar check; tests not about it skip it.
const skippingCalendarCheck = new WeakSet<Page>()
const calendarCheck = (page: Page) => page.getByRole('dialog', { name: 'Emptied your whole calendar?' })

export async function skipCalendarCheck(page: Page) {
  skippingCalendarCheck.add(page)
  const check = calendarCheck(page)
  await page.addLocatorHandler(check, async () => {
    await check.getByRole('button', { name: 'Done' }).click()
  })
}
