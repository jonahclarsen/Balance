import { generateDay, openView, skipCalendarCheck } from '../helpers/navigation'
import { expect, test } from '@playwright/test'

test.beforeEach(({ page }) => skipCalendarCheck(page))

// Seed a list template "Groceries" (one item) plus a plan whose task links to it,
// then open the list overlay toast so its generated items are on screen.
async function openGroceriesOverlay(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible()
  await page.getByLabel('List name').fill('Groceries')

  const listItems = page.locator('[data-list-template-text-input]')
  await expect(listItems.first()).toBeVisible()
  await listItems.first().fill('Milk')

  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Groceries')
  await firstItem.blur()

  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Milk')).toBeVisible()
  return dialog
}

async function openLongGroceriesOverlay(page: import('@playwright/test').Page, completedCount = 0, length = 52) {
  await openGroceriesOverlay(page)
  // These cases exercise navigation through a long generated list. Creation
  // is covered above; seed the remaining rows instead of repeating 51 UI
  // creation journeys in every scrolling test (especially costly in WebKit).
  await page.evaluate(({ completedCount, length }) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    const template = state.listTemplates.find((entry: { name: string }) => entry.name === 'Groceries')
    const list = state.lists.find((entry: { listTemplateId: string }) => entry.listTemplateId === template.id)
    const firstItem = list.items[0]
    const firstTemplateItem = template.items[0]
    list.items = Array.from({ length }, (_, index) => {
      const text = `Item ${String(index + 1).padStart(2, '0')}`
      return { ...firstItem, id: index === 0 ? firstItem.id : `long-list-${index}`, text, html: text, done: index < completedCount, children: [] }
    })
    template.items = list.items.map((item: { text: string }, index: number) => ({
      ...firstTemplateItem, id: index === 0 ? firstTemplateItem.id : `long-template-${index}`,
      text: item.text, html: item.text, children: [],
    }))
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, { completedCount, length })
  await page.reload()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('listitem')).toHaveCount(length)
  return dialog
}

async function openTwoItemGroceriesOverlay(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')

  const listItems = page.locator('[data-list-template-text-input]')
  await listItems.first().fill('Milk')
  await page.getByRole('button', { name: '+ Add list item' }).click()
  await listItems.nth(1).fill('Eggs')

  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Groceries')
  await firstItem.blur()

  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Milk')).toBeVisible()
  await expect(dialog.getByText('Eggs')).toBeVisible()
  return dialog
}

async function openThreeItemGroceriesOverlay(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')

  const listItems = page.locator('[data-list-template-text-input]')
  for (const [index, item] of ['Milk', 'Eggs', 'Bread'].entries()) {
    if (index > 0) await page.getByRole('button', { name: '+ Add list item' }).click()
    await listItems.nth(index).fill(item)
  }

  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Groceries')
  await firstItem.blur()

  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  return dialog
}

test('long unbroken list item text wraps instead of widening the list modal', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 860 })
  await openGroceriesOverlay(page)
  const longText = `https://example.com/${'unbrokenpathsegment'.repeat(12)}`
  await page.evaluate((text) => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1')!)
    const template = state.listTemplates.find((entry: { name: string }) => entry.name === 'Groceries')
    const list = state.lists.find((entry: { listTemplateId: string }) => entry.listTemplateId === template.id)
    list.items = [{ ...list.items[0], text, html: text }]
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  }, longText)
  await page.reload()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog.getByText(longText)).toBeVisible()

  const body = dialog.locator('.overlay-body')
  expect(await body.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
})

test('Alt+G opens a task linked list from either its caret or item selection', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  await page.locator('[data-list-template-text-input]').first().fill('Milk')

  await openView(page, 'Today')
  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Groceries')

  await page.keyboard.press('Alt+g')
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()

  const taskRow = page.getByRole('listitem', { name: 'Plan item: Groceries' })
  await taskRow.locator('[data-plan-text-input]').focus()
  await page.keyboard.press('Meta+Shift+A')
  await page.keyboard.press('Alt+g')
  await expect(dialog).toBeVisible()

  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.keyboard.press('Alt+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' }).locator('.shortcut-row')
  await expect(shortcuts.filter({ hasText: 'Go to the link at the mouse or cursor' }).locator('kbd'))
    .toHaveText([/^(?:⌥|Alt)$/, 'G'])
  await expect(shortcuts.filter({ hasText: 'Focus task on Today' }).locator('kbd'))
    .toHaveText([/^(?:⌥|Alt)$/, 'F'])
})

test('Alt+G opens a labeled Projects link from the active Today task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Option-key shortcuts are desktop-only')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Review my projects')
  await pasteLinkOverText(taskInput, 'balance://projects', 7, 18)
  await expect(taskInput.getByRole('link', { name: 'my projects' }))
    .toHaveAttribute('href', 'balance://projects')

  await taskInput.blur()
  await page.reload()
  await expect(taskInput.getByRole('link', { name: 'my projects' }))
    .toHaveAttribute('href', 'balance://projects')
  await expect(page.locator('.database-loading-backdrop')).toBeHidden()
  await taskInput.focus()
  expect(await taskInput.evaluate((input) => document.activeElement === input)).toBe(true)
  const shortcutAllowed = await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'g', code: 'KeyG', altKey: true, bubbles: true, cancelable: true,
  })))
  expect(shortcutAllowed).toBe(false)
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
})

for (const url of ['https://example.com/docs', 'file:///tmp/Balance%20test.pdf', 'slack://channel?team=T1&id=C1']) {
  test(`pasting ${url} over selected text preserves and opens the link`, async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()

    await openView(page, 'Today')
    await generateDay(page)
    const taskInput = page.locator('[data-plan-text-input]').first()
    await taskInput.fill('Visit example')
    await pasteLinkOverText(taskInput, url, 6, 13)
    await expect(taskInput).toHaveText('Visit example')
    await expect(taskInput.getByRole('link', { name: 'example' })).toHaveAttribute('href', url)
    await taskInput.blur()
    await page.reload()
    await expect(taskInput.getByRole('link', { name: 'example' })).toHaveAttribute('href', url)

    await page.evaluate(() => {
      ;(window as typeof window & { openedExternalURL?: string }).openedExternalURL = ''
      ;(window as typeof window & { openedExternalURLCount?: number }).openedExternalURLCount = 0
      window.open = ((url?: string | URL) => {
        ;(window as typeof window & { openedExternalURL?: string }).openedExternalURL = String(url)
        const testWindow = window as typeof window & { openedExternalURLCount?: number }
        testWindow.openedExternalURLCount = (testWindow.openedExternalURLCount ?? 0) + 1
        return null
      }) as typeof window.open
    })

    await taskInput.getByRole('link', { name: 'example' }).click()
    await expect.poll(() => page.evaluate(() => (window as typeof window & { openedExternalURL?: string }).openedExternalURL))
      .toBe(url)
    await page.evaluate(() => {
      ;(window as typeof window & { openedExternalURL?: string }).openedExternalURL = ''
      ;(window as typeof window & { openedExternalURLCount?: number }).openedExternalURLCount = 0
    })
    await taskInput.focus()
    await page.evaluate(() => {
      const shortcut = { key: 'g', code: 'KeyG', altKey: true, bubbles: true, cancelable: true }
      window.dispatchEvent(new KeyboardEvent('keydown', shortcut))
      window.dispatchEvent(new KeyboardEvent('keydown', shortcut))
    })
    await expect.poll(() => page.evaluate(() => (window as typeof window & { openedExternalURL?: string }).openedExternalURL))
      .toBe(url)
    await expect.poll(() => page.evaluate(() => (window as typeof window & { openedExternalURLCount?: number }).openedExternalURLCount))
      .toBe(1)
  })
}

test('Alt+G opens only the first URL in the selected list modal task', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  const listItem = page.locator('[data-list-template-text-input]').first()
  await listItem.fill('First Second')
  await pasteLinkOverText(listItem, 'https://example.com/second', 6, 12)
  await pasteLinkOverText(listItem, 'https://example.com/first', 0, 5)
  await page.getByRole('button', { name: '+ Add list item' }).click()
  await page.locator('[data-list-template-text-input]').nth(1).fill('No link')

  await openView(page, 'Today')
  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Groceries')
  await taskInput.blur()
  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog.locator('.plan-row.selected')).toContainText('First Second')
  await expect(dialog.getByRole('link', { name: 'First', exact: true })).toHaveAttribute('href', 'https://example.com/first')
  await page.evaluate(() => {
    const opened: string[] = []
    ;(window as typeof window & { openedURLs?: string[] }).openedURLs = opened
    window.open = ((url?: string | URL) => {
      opened.push(String(url))
      return null
    }) as typeof window.open
  })
  // macOS Option+G produces ©; the shortcut must use the physical key code.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {
    key: '©', code: 'KeyG', altKey: true, bubbles: true, cancelable: true,
  })))
  await expect.poll(() => page.evaluate(() => (window as typeof window & { openedURLs?: string[] }).openedURLs))
    .toEqual(['https://example.com/first'])
  await expect(dialog).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(dialog.locator('.plan-row.selected')).toContainText('No link')
  await page.keyboard.press('Alt+g')
  expect(await page.evaluate(() => (window as typeof window & { openedURLs?: string[] }).openedURLs))
    .toEqual(['https://example.com/first'])
})

test('Alt+G skips an empty leftover link in the selected list modal task', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  const listItem = page.locator('[data-list-template-text-input]').first()
  await listItem.fill('First')
  await listItem.evaluate((element) => {
    element.innerHTML = '<a href="https://example.com/stale"></a><a href="https://example.com/first">First</a>'
    element.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
  await listItem.blur()

  await openView(page, 'Today')
  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Groceries')
  await taskInput.blur()
  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog.locator('.plan-row.selected')).toContainText('First')
  await page.evaluate(() => {
    const opened: string[] = []
    ;(window as typeof window & { openedURLs?: string[] }).openedURLs = opened
    window.open = ((url?: string | URL) => {
      opened.push(String(url))
      return null
    }) as typeof window.open
  })
  await page.keyboard.press('Alt+g')
  await expect.poll(() => page.evaluate(() => (window as typeof window & { openedURLs?: string[] }).openedURLs))
    .toEqual(['https://example.com/first'])
})

for (const destination of [
  { text: 'balance://projects', heading: 'Projects' },
  { text: 'balance://projects', heading: 'Projects', label: 'My projects' },
]) {
  test(`Alt+G follows ${destination.label ?? destination.text} from the selected list modal item`, async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openView(page, 'Lists')
    await page.getByRole('button', { name: 'New list' }).click()
    await page.getByLabel('List name').fill('Navigation')
    const listItem = page.locator('[data-list-template-text-input]').first()
    await listItem.fill(destination.label ?? destination.text)
    if (destination.label) {
      await pasteLinkOverText(listItem, destination.text, 0, destination.label.length)
      await expect(listItem.getByRole('link', { name: destination.label })).toHaveAttribute('href', destination.text)
    }
    await openView(page, 'Today')
    await generateDay(page)
    const taskInput = page.locator('[data-plan-text-input]').first()
    await taskInput.fill('Navigation')
    await taskInput.blur()
    await page.getByTitle('Open Navigation', { exact: true }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Navigation' })
    await expect(dialog.locator('.plan-row.selected')).toContainText(destination.label ?? destination.text)
    await page.keyboard.press('Alt+g')
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: destination.heading, exact: true })).toBeVisible()
  })
}

test('Alt+G opens the metric linked by the selected list item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Quizzes')
  await page.getByRole('button', { name: '+ New quiz' }).first().click()
  await page.getByLabel('Quiz name').fill('Mood')
  await page.getByLabel('Question prompt').first().fill('Score')
  await page.getByRole('group', { name: 'Question type' }).getByRole('button', { name: 'Yes / no' }).click()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  await page.locator('[data-list-template-text-input]').first().fill('Record Mood')

  await openView(page, 'Today')
  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Groceries')
  await taskInput.blur()
  await page.getByTitle('Open Groceries').first().click()

  const listDialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(listDialog.locator('.plan-row.selected')).toContainText('Record Mood')
  await page.keyboard.press('Alt+g')

  const metricDialog = page.getByRole('dialog', { name: 'Mood' })
  await expect(metricDialog).toBeVisible()
  await expect(metricDialog.getByRole('button', { name: /Yes/ })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(metricDialog).toBeHidden()
  await expect(listDialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(listDialog).toBeHidden()
})

test('arrowing onto a metric-linked list item opens its metric', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Quizzes')
  await page.getByRole('button', { name: '+ New quiz' }).first().click()
  await page.getByLabel('Quiz name').fill('Mood')
  await page.getByLabel('Question prompt').first().fill('Score')
  await page.getByRole('group', { name: 'Question type' }).getByRole('button', { name: 'Yes / no' }).click()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  const listItems = page.locator('[data-list-template-text-input]')
  await listItems.first().fill('Milk')
  await page.getByRole('button', { name: '+ Add list item' }).click()
  await listItems.nth(1).fill('Record Mood')

  await openView(page, 'Today')
  await generateDay(page)
  const taskInput = page.locator('[data-plan-text-input]').first()
  await taskInput.fill('Groceries')
  await taskInput.blur()
  await page.getByTitle('Open Groceries').first().click()

  const listDialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(listDialog.locator('.plan-row.selected')).toContainText('Milk')
  await page.keyboard.press('ArrowDown')

  const metricDialog = page.getByRole('dialog', { name: 'Mood' })
  await expect(metricDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(metricDialog).toBeHidden()
  await expect(listDialog.locator('.plan-row.selected')).toContainText('Record Mood')

  // Pressing at the boundary is not a new selection and should not repeatedly
  // reopen the selected row's metric.
  await page.keyboard.press('ArrowDown')
  await expect(metricDialog).toBeHidden()
})

test('B goes back and S skips on yes-no metric questions', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Quizzes')
  await page.getByRole('button', { name: '+ New quiz' }).first().click()
  await page.getByLabel('Quiz name').fill('Mood')
  await page.getByLabel('Question prompt').first().fill('Morning')
  await page.getByRole('group', { name: 'Question type' }).getByRole('button', { name: 'Yes / no' }).click()
  await page.getByRole('button', { name: '+ Add question' }).click()
  await page.getByLabel('Question prompt').nth(1).fill('Evening')
  await page.getByRole('group', { name: 'Question type' }).nth(1).getByRole('button', { name: 'Yes / no' }).click()

  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Record Mood')
  await firstItem.blur()
  await page.getByTitle('Open Mood').first().click()

  const metricDialog = page.getByRole('dialog', { name: 'Mood' })
  await expect(metricDialog).toContainText('Question 1 of 2')
  await expect(metricDialog.getByRole('button', { name: /Back B/ })).toBeVisible()
  await expect(metricDialog.getByRole('button', { name: /Skip S/ })).toBeVisible()

  await page.keyboard.press('s')
  await expect(metricDialog).toContainText('Question 2 of 2')
  await page.keyboard.press('b')
  await expect(metricDialog).toContainText('Question 1 of 2')
})

test('list overlay header progress fills as items are checked off', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)
  const progress = dialog.getByRole('progressbar', { name: 'List completion' })
  const progressFill = progress.locator('.list-progress-fill')

  await expect(progress).toHaveAttribute('aria-valuemax', '2')
  await expect(progress).toHaveAttribute('aria-valuenow', '0')
  await expect(progress).toHaveCSS('--list-progress', '0%')
  await expect(progressFill).toHaveCSS('transition-property', 'clip-path')
  await expect(progressFill).toHaveCSS('transition-duration', '0.2s')
  await expect(progressFill).toHaveCSS('transition-timing-function', 'ease-out')

  await dialog.locator('.plan-row', { hasText: 'Milk' }).getByRole('checkbox').check()

  await expect(progress).toHaveAttribute('aria-valuenow', '1')
  await expect(progress).toHaveCSS('--list-progress', '50%')
  await expect(dialog.locator('.plan-row.selected')).toContainText('Eggs')
})

test('list overlay opens note and external links from generated items', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openPrimaryView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Project Brain')
  const noteLink = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return `balance://note/${state.notes[0].id}`
  })

  await openPrimaryView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Reading')

  const listItems = page.locator('[data-list-template-text-input]')
  const noteItem = listItems.first()
  await noteItem.fill('Open Project Brain')
  await pasteLinkOverText(noteItem, noteLink, 5, 18)
  await noteItem.blur()

  await page.getByRole('button', { name: '+ Add list item' }).click()
  const externalItem = listItems.nth(1)
  await externalItem.fill('Visit example')
  await pasteLinkOverText(externalItem, 'https://example.com/docs', 6, 13)
  await externalItem.blur()

  await generateToday(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Reading')
  await firstItem.blur()
  await page.getByTitle('Open Reading').first().click()

  const dialog = page.getByRole('dialog', { name: 'Reading' })
  await expect(dialog).toBeVisible()
  await page.evaluate(() => {
    ;(window as typeof window & { openedExternalURL?: string }).openedExternalURL = ''
    window.open = ((url?: string | URL) => {
      ;(window as typeof window & { openedExternalURL?: string }).openedExternalURL = String(url)
      return null
    }) as typeof window.open
  })

  await dialog.getByRole('link', { name: 'example' }).click()
  await expect.poll(() => page.evaluate(() => (window as typeof window & { openedExternalURL?: string }).openedExternalURL))
    .toBe('https://example.com/docs')
  await expect(dialog).toBeVisible()

  await dialog.getByRole('link', { name: 'Project Brain' }).click()
  await expect(page.getByLabel('Note title')).toHaveValue('Project Brain')
})

async function pasteLinkOverText(
  editor: import('@playwright/test').Locator,
  link: string,
  start: number,
  end: number,
) {
  await editor.evaluate((element, selection) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, selection.start)
    range.setEnd(element.firstChild!, selection.end)
    const browserSelection = document.getSelection()
    browserSelection?.removeAllRanges()
    browserSelection?.addRange(range)

    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', selection.link)
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  }, { link, start, end })
}

async function openPrimaryView(page: import('@playwright/test').Page, name: 'Today' | 'Lists' | 'Notes') {
  await openView(page, name)
}

async function generateToday(page: import('@playwright/test').Page) {
  await openPrimaryView(page, 'Today')
  const emptyState = page.locator('.empty-state')
  await emptyState.getByRole('button', { name: 'Default day' }).click()
}

test('list overlay selects its first item when initially opened', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)

  await expect(dialog.locator('.plan-row.selected')).toContainText('Milk')
})

test('clicking a list row selects it without checking it', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)
  const milkRow = dialog.locator('.plan-row', { hasText: 'Milk' })
  const eggsRow = dialog.locator('.plan-row', { hasText: 'Eggs' })

  await milkRow.click()
  await expect(milkRow.getByRole('checkbox')).not.toBeChecked()

  await eggsRow.click()

  await expect(eggsRow).toHaveClass(/selected/)
  await expect(eggsRow.getByRole('checkbox')).not.toBeChecked()
})

test('ArrowUp reopens the two items above completion-advanced focus', async ({ page }) => {
  const dialog = await openThreeItemGroceriesOverlay(page)
  const milkRow = dialog.locator('.plan-row', { hasText: 'Milk' })
  const eggsRow = dialog.locator('.plan-row', { hasText: 'Eggs' })
  const milkCheckbox = milkRow.getByRole('checkbox')
  const eggsCheckbox = eggsRow.getByRole('checkbox')
  const breadRow = dialog.locator('.plan-row', { hasText: 'Bread' })
  const breadCheckbox = breadRow.getByRole('checkbox')

  await page.keyboard.press('ArrowDown')
  await expect(milkCheckbox).toBeChecked()
  await expect(eggsRow).toHaveClass(/selected/)
  await eggsCheckbox.check()
  await expect(breadRow).toHaveClass(/selected/)

  await page.keyboard.press('ArrowUp')

  await expect(milkCheckbox).toBeChecked()
  await expect(eggsCheckbox).not.toBeChecked()
  await expect(breadCheckbox).not.toBeChecked()
  await expect(eggsRow).toHaveClass(/selected/)
})

test('W/O and S/L move the list overlay selection like the arrow keys', async ({ page }) => {
  const dialog = await openThreeItemGroceriesOverlay(page)
  const milkRow = dialog.locator('.plan-row', { hasText: 'Milk' })
  const eggsRow = dialog.locator('.plan-row', { hasText: 'Eggs' })
  const breadRow = dialog.locator('.plan-row', { hasText: 'Bread' })

  await page.keyboard.press('s')
  await expect(eggsRow).toHaveClass(/selected/)
  await page.keyboard.press('l')
  await expect(breadRow).toHaveClass(/selected/)
  await page.keyboard.press('w')
  await expect(eggsRow).toHaveClass(/selected/)
  await page.keyboard.press('o')
  await expect(milkRow).toHaveClass(/selected/)
})

test('W/O and S/L move the List History selection like the arrow keys', async ({ page }) => {
  const dialog = await openThreeItemGroceriesOverlay(page)
  await page.keyboard.press('Alt+h')
  await expect(page.getByRole('heading', { name: 'List History', exact: true })).toBeVisible()
  await expect(dialog).toBeHidden()
  await page.locator('.rail-chip:visible', { hasText: 'Groceries' }).click()
  const panel = page.locator('.list-panel').filter({ visible: true })
  const milkRow = panel.locator('.plan-row', { hasText: 'Milk' })
  const eggsRow = panel.locator('.plan-row', { hasText: 'Eggs' })
  const breadRow = panel.locator('.plan-row', { hasText: 'Bread' })

  await milkRow.click()
  await expect(milkRow).toHaveClass(/selected/)
  await page.keyboard.press('s')
  await expect(eggsRow).toHaveClass(/selected/)
  await page.keyboard.press('l')
  await expect(breadRow).toHaveClass(/selected/)
  await page.keyboard.press('w')
  await expect(eggsRow).toHaveClass(/selected/)
  await page.keyboard.press('o')
  await expect(milkRow).toHaveClass(/selected/)
})

test('ArrowDown checks the final list item when it cannot navigate farther', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)
  const milkRow = dialog.locator('.plan-row', { hasText: 'Milk' })
  const eggsRow = dialog.locator('.plan-row', { hasText: 'Eggs' })
  const eggsCheckbox = eggsRow.getByRole('checkbox')

  await page.keyboard.press('ArrowDown')
  await milkRow.getByRole('checkbox').uncheck()
  await page.keyboard.press('ArrowDown')

  await expect(eggsCheckbox).toBeChecked()
  await expect(eggsRow).toHaveClass(/selected/)
})

test('list modal collapses at the keyboard boundary and expands for upward wheel scrolling', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'The long-list setup helper uses desktop navigation')
  test.setTimeout(60_000)
  await page.clock.install()
  const dialog = await openLongGroceriesOverlay(page)
  const body = dialog.locator('.overlay-body')
  const rows = dialog.locator('.plan-row')

  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight
  })
  const crossoverIndex = await rows.evaluateAll((elements) => {
    const bodyRect = elements[0].closest('.overlay-body')!.getBoundingClientRect()
    const targetTop = bodyRect.top + bodyRect.height * 0.08
    let closestIndex = -1
    let closestDistance = Number.POSITIVE_INFINITY
    for (const [index, element] of elements.entries()) {
      const distance = targetTop - element.getBoundingClientRect().top
      if (distance >= 0 && distance < closestDistance && index < elements.length - 2) {
        closestIndex = index
        closestDistance = distance
      }
    }
    return closestIndex
  })
  expect(crossoverIndex).toBeGreaterThanOrEqual(0)

  await rows.nth(crossoverIndex).click()

  // Drive requestAnimationFrame explicitly: a busy machine can finish the
  // animation before a wall-clock 70 ms sample reaches the browser.
  // Pause ahead of the browser clock, then settle the initial selection.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000))
  await page.clock.runFor(300)
  const before = await body.evaluate(modalGeometry)
  const expectWithinVisualPixel = (actual: number, expected: number) => {
    // Scroll/layout rounding can accumulate two CSS pixels. Bounding rects
    // are visual pixels, so scale that allowance by the app's CSS zoom.
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2 * before.effectiveZoom)
  }
  const expectedFirstCollapse = Math.max(
    0,
    before.nextTop
      - before.selectedTop
      - (before.maxScrollTop - before.scrollTop) * before.effectiveZoom,
  )
  expect(expectedFirstCollapse).toBeGreaterThan(2)

  await page.keyboard.press('ArrowDown')
  await page.clock.runFor(70)
  const midHeight = await dialog.evaluate((element) => element.getBoundingClientRect().height)
  await page.clock.runFor(220)
  const afterFirst = await body.evaluate(modalGeometry)

  expect(midHeight).toBeLessThan(before.cardHeight)
  expect(midHeight).toBeGreaterThan(afterFirst.cardHeight)
  expectWithinVisualPixel(afterFirst.cardTop, before.cardTop)
  expectWithinVisualPixel(before.cardHeight - afterFirst.cardHeight, expectedFirstCollapse)
  expectWithinVisualPixel(afterFirst.selectedTop, before.selectedTop)

  await page.keyboard.press('ArrowDown')
  await page.clock.runFor(300)
  const afterSecond = await body.evaluate(modalGeometry)

  expect(afterSecond.cardHeight).toBeLessThan(afterFirst.cardHeight)
  expectWithinVisualPixel(afterSecond.cardTop, before.cardTop)
  expectWithinVisualPixel(afterSecond.selectedTop, before.selectedTop)

  await page.keyboard.press('ArrowUp')
  await page.clock.runFor(300)
  const afterFirstReverse = await body.evaluate(modalGeometry)
  expectWithinVisualPixel(afterFirstReverse.cardHeight, afterFirst.cardHeight)
  expectWithinVisualPixel(afterFirstReverse.selectedTop, before.selectedTop)

  await page.keyboard.press('ArrowUp')
  await page.clock.runFor(300)
  const restored = await body.evaluate(modalGeometry)
  expectWithinVisualPixel(restored.cardHeight, before.cardHeight)
  expectWithinVisualPixel(restored.cardTop, before.cardTop)
  expectWithinVisualPixel(restored.selectedTop, before.selectedTop)

  await page.keyboard.press('ArrowDown')
  await page.clock.runFor(300)
  const recollapsed = await body.evaluate(modalGeometry)
  expectWithinVisualPixel(recollapsed.cardHeight, afterFirst.cardHeight)

  await body.hover()
  // Playwright's wheel call returns before Chromium necessarily dispatches it.
  await body.evaluate((element) => {
    element.addEventListener('wheel', () => element.setAttribute('data-test-wheel-received', 'true'), { once: true })
  })
  await page.mouse.wheel(0, -120)
  await expect(body).toHaveAttribute('data-test-wheel-received', 'true')
  await page.clock.runFor(70)
  const wheelMidHeight = await dialog.evaluate((element) => element.getBoundingClientRect().height)
  await page.clock.runFor(220)
  const afterWheel = await body.evaluate(modalGeometry)

  expect(wheelMidHeight).toBeGreaterThan(recollapsed.cardHeight)
  expect(wheelMidHeight).toBeLessThan(before.cardHeight)
  expectWithinVisualPixel(afterWheel.cardHeight, before.cardHeight)
  expectWithinVisualPixel(afterWheel.cardTop, before.cardTop)

  await page.keyboard.press('ArrowDown')
  await page.clock.runFor(300)
  const afterKeyboardResume = await body.evaluate(modalGeometry)
  expect(afterKeyboardResume.cardHeight).toBeLessThan(afterWheel.cardHeight)
  expectWithinVisualPixel(afterKeyboardResume.cardTop, before.cardTop)
  expectWithinVisualPixel(afterKeyboardResume.selectedTop, before.selectedTop)
})

test('tapping through a long list modal keeps the next row under the same spot', async ({ page }, testInfo) => {
  await page.clock.install()
  const dialog = await openLongGroceriesOverlay(page)
  const body = dialog.locator('.overlay-body')
  const box = (await body.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height * 0.6 }
  const tap = () => testInfo.project.use.hasTouch ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y)
  const rowIdAtPoint = () => page.evaluate(({ x, y }) =>
    document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-plan-item-id]')?.dataset.planItemId, point)
  // Drive the scroll animation's frames explicitly: on a busy machine frames can
  // stall long enough for a wall-clock "scrollTop stopped changing" check to pass
  // mid-animation.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000))

  for (let tapIndex = 0; tapIndex < 4; tapIndex += 1) {
    const tappedId = await rowIdAtPoint()
    expect(tappedId).toBeTruthy()
    await tap()
    await expect(dialog.locator('.plan-row.selected')).toHaveAttribute('data-plan-item-id', tappedId!)
    await page.clock.runFor(300)

    const next = await dialog.locator('.plan-row.selected').evaluate((selected) => {
      const rows = Array.from(selected.closest('.list-panel')!.querySelectorAll<HTMLElement>('[data-plan-item-id]'))
      const rect = rows[rows.indexOf(selected as HTMLElement) + 1].getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom }
    })
    // It stops as near the top as keeps the finger 16px inside the next row
    // (or centered on a shorter row).
    if (next.bottom - next.top >= 32) expect(Math.abs(next.bottom - 16 - point.y)).toBeLessThanOrEqual(2)
    else expect(Math.abs((next.top + next.bottom) / 2 - point.y)).toBeLessThanOrEqual(2)
  }
})

function modalGeometry(element: Element) {
  if (!(element instanceof HTMLElement)) throw new Error('Expected the overlay body')
  const card = element.closest<HTMLElement>('.overlay-card')
  const rows = card ? Array.from(card.querySelectorAll<HTMLElement>('.plan-row')) : []
  const selected = card?.querySelector<HTMLElement>('.plan-row.selected') ?? null
  const selectedIndex = selected ? rows.indexOf(selected) : -1
  const next = rows[selectedIndex + 1]
  if (!card || !selected || !next) throw new Error('Expected a selected row with a following row')

  const cardRect = card.getBoundingClientRect()
  return {
    cardTop: cardRect.top,
    cardHeight: cardRect.height,
    selectedTop: selected.getBoundingClientRect().top,
    nextTop: next.getBoundingClientRect().top,
    scrollTop: element.scrollTop,
    maxScrollTop: element.scrollHeight - element.clientHeight,
    effectiveZoom: card.currentCSSZoom,
  }
}

test('list overlay item shows an edit pencil that jumps to the template and reopens on return', async ({ page }) => {
  const dialog = await openGroceriesOverlay(page)

  // Each generated item exposes a button that jumps back to its source in Lists.
  const editButton = dialog.getByRole('button', { name: 'Edit this item in Lists' })
  await expect(editButton).toBeVisible()
  await expect(editButton.locator('xpath=..').getByText('E', { exact: true })).toBeVisible()
  await editButton.click()

  // The toast hides while we land on Lists with the source item focused.
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-list-template-text-input-id') ?? null)).not.toBeNull()
  await expect(page.locator('[data-list-template-text-input]').first()).toContainText('Milk')

  await openView(page, 'Today')
  await expect(page.getByRole('dialog', { name: 'Groceries' })).toBeVisible()
})

test('E edits the selected item in a list overlay', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)

  await page.keyboard.press('ArrowDown')
  await expect(dialog.locator('.plan-row.selected')).toContainText('Eggs')
  await page.keyboard.press('e')

  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent ?? ''))
    .toBe('Eggs')
})

test('navigating to another page hides the list overlay until returning', async ({ page }) => {
  const dialog = await openGroceriesOverlay(page)

  // Clicking any other page (Lists) hides the toast so it never floats over unrelated content.
  await page.keyboard.press('Alt+l')
  await expect(dialog).toBeHidden()

  await page.keyboard.press('Alt+t')
  await expect(page.getByRole('dialog', { name: 'Groceries' })).toBeVisible()
})

test('returning to Today restores the list overlay scroll position', async ({ page }) => {
  const dialog = await openLongGroceriesOverlay(page)
  const targetText = 'Item 24'
  await dialog.locator('.plan-row', { hasText: targetText }).click()
  await expect(dialog.locator('.plan-row.selected')).toContainText(targetText)
  await page.waitForTimeout(350)
  await dialog.locator('.overlay-body').evaluate((element) => {
    element.scrollTop = Math.min(element.scrollHeight - element.clientHeight, element.scrollTop + 180)
  })
  await page.waitForTimeout(50)
  const scrollTopBefore = await dialog.locator('.overlay-body').evaluate((element) => element.scrollTop)

  await page.keyboard.press('Alt+l')
  await expect(dialog).toBeHidden()

  await page.keyboard.press('Alt+t')
  const reopenedDialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(reopenedDialog).toBeVisible()
  await expect
    .poll(() => reopenedDialog.locator('.overlay-body').evaluate((element) => element.scrollTop))
    .toBeGreaterThanOrEqual(scrollTopBefore - 2)
  expect(await reopenedDialog.locator('.overlay-body').evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(scrollTopBefore + 2)
})

test('an open list overlay, its selection, and its scroll position survive a reload', async ({ page }) => {
  let dialog = await openLongGroceriesOverlay(page)
  const targetText = 'Item 24'
  await dialog.locator('.plan-row', { hasText: targetText }).click()
  await expect(dialog.locator('.plan-row.selected')).toContainText(targetText)
  await page.waitForTimeout(350)
  await dialog.locator('.overlay-body').evaluate((element) => {
    element.scrollTop = Math.min(element.scrollHeight - element.clientHeight, element.scrollTop + 180)
  })
  const scrollTopBefore = await dialog.locator('.overlay-body').evaluate((element) => element.scrollTop)

  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('balance:workspaceViewState') || 'null')
        return state?.listOverlayScrollTopsByList?.[state?.listOverlay?.listId] ?? null
      }),
    )
    .toBe(scrollTopBefore)

  await page.reload()
  dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.plan-row.selected')).toContainText(targetText)
  await expect
    .poll(() => dialog.locator('.overlay-body').evaluate((element) => element.scrollTop))
    .toBeGreaterThanOrEqual(scrollTopBefore - 2)
  expect(await dialog.locator('.overlay-body').evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(scrollTopBefore + 2)
})

test('reopening a list overlay selects the first unchecked item near 8% from the top of the scroll area', async ({ page }) => {
  // Seed the completed prefix; keep the boundary toggles as real interactions.
  let dialog = await openLongGroceriesOverlay(page, 23)

  const targetText = 'Item 24'
  await dialog.locator('.plan-row', { hasText: targetText }).click()
  await expect(dialog.locator('.plan-row.selected')).toContainText(targetText)
  // Leave the remembered selection below the first unchecked row.
  await dialog.locator('.plan-row', { hasText: 'Item 30' }).click()
  await dialog.locator('.plan-row', { hasText: targetText }).getByRole('checkbox').check()
  await dialog.locator('.plan-row', { hasText: targetText }).getByRole('checkbox').uncheck()
  await dialog.locator('.plan-row', { hasText: 'Item 29' }).getByRole('checkbox').check()
  await expect(dialog.locator('.plan-row.selected')).toContainText('Item 30')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  await page.evaluate(() => {
    const win = window as Window & {
      __listOverlayScrollBehaviors?: string[]
      __originalElementScrollTo?: typeof Element.prototype.scrollTo
    }
    win.__listOverlayScrollBehaviors = []
    if (win.__originalElementScrollTo) return

    win.__originalElementScrollTo = Element.prototype.scrollTo
    const originalScrollTo = win.__originalElementScrollTo
    Element.prototype.scrollTo = function (arg0?: ScrollToOptions | number, arg1?: number) {
      if (arg0 && typeof arg0 === 'object' && 'behavior' in arg0) {
        win.__listOverlayScrollBehaviors?.push(String(arg0.behavior))
        return originalScrollTo.call(this, arg0)
      }
      return originalScrollTo.call(this, arg0 ?? 0, arg1 ?? 0)
    }
  })

  await page.getByTitle('Open Groceries').first().click()
  dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.plan-row.selected')).toContainText(targetText)
  await expect
    .poll(async () =>
      page.evaluate(() => (window as Window & { __listOverlayScrollBehaviors?: string[] }).__listOverlayScrollBehaviors ?? []),
    )
    .toContain('auto')
  expect(await page.evaluate(() => (window as Window & { __listOverlayScrollBehaviors?: string[] }).__listOverlayScrollBehaviors ?? [])).not.toContain(
    'smooth',
  )

  await expect
    .poll(async () => {
      return dialog.locator('.plan-row.selected').evaluate((row) => {
        const top = row.getBoundingClientRect().top
        const bodyRect = row.closest('.overlay-body')!.getBoundingClientRect()
        return Math.abs(top - (bodyRect.top + bodyRect.height * 0.08))
      })
    })
    .toBeLessThan(2)
})

test('list runs are timed against the ideal time set on the template', async ({ page }) => {
  let fixedTime = new Date('2026-10-20T12:00:00').getTime()
  await page.clock.setFixedTime(fixedTime)
  const advanceRunTime = async (milliseconds: number) => {
    fixedTime += milliseconds
    await page.clock.setFixedTime(fixedTime)
    // The one-minute ideal redraws every second. Date stays fixed while the
    // interval and animation callbacks run, so CI/screenshot delays add no time.
    await page.clock.runFor(1000)
  }
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  await page.getByRole('spinbutton', { name: 'Ideal time' }).fill('1')

  const listItems = page.locator('[data-list-template-text-input]')
  await listItems.first().fill('Milk')
  await page.getByRole('button', { name: '+ Add list item' }).click()
  await listItems.nth(1).fill('Eggs')

  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Groceries')
  await firstItem.blur()

  await page.getByTitle('Open Groceries').first().click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  const clock = dialog.getByRole('timer')
  await expect(clock).toHaveAccessibleName(/starts when you check off the first task/)

  await dialog.getByRole('listitem', { name: 'Plan item: Milk' }).getByRole('checkbox').check()
  await advanceRunTime(30_000)
  await expect(clock).toHaveText('50%')

  await advanceRunTime(60_000)
  await expect(clock).toHaveText('150%')
  await expect(clock).toHaveClass(/over/)
  await page.screenshot({ path: 'artifacts/list-timing-overlay.png' })

  // Finishing the list closes the overlay; the clock stops at the run's length.
  await advanceRunTime(30_000)
  await dialog.getByRole('listitem', { name: 'Plan item: Eggs' }).getByRole('checkbox').click()
  await expect(dialog).toHaveCount(0)
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'View List History' }).click()
  await page.locator('.rail-chip:visible', { hasText: 'Groceries' }).click()
  await expect(page.getByRole('timer')).toHaveText('200%')
  await advanceRunTime(60_000)
  await expect(page.getByRole('timer')).toHaveText('200%')

  await page.getByRole('button', { name: '← Back to Lists' }).click()
  await expect(page.getByText('Expected to take 2 min')).toBeVisible()
  await expect(page.getByTitle('Typical time for this task, ignoring interrupted runs')).toHaveText('~2 min')
  await page.screenshot({ path: 'artifacts/list-timing-template.png' })
})

test('an open list modal keeps the day behind it from scrolling on mobile', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'The page itself scrolls only on phones')
  await openLongGroceriesOverlay(page)
  await page.evaluate(() => window.scrollTo(0, 120))
  const before = await page.evaluate(() => window.scrollY)
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden')

  const box = (await page.getByRole('dialog', { name: 'Groceries' }).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, 400)
  await page.mouse.wheel(0, -800)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Groceries' })).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
})

test('moving through a short list modal leaves the day behind it in place on mobile', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'The page itself scrolls only on phones')
  const dialog = await openLongGroceriesOverlay(page, 0, 3)
  // A real day is taller than the screen; give the page behind room to scroll.
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.style.height = '2000px'
    document.querySelector('.app-shell')!.append(spacer)
    window.scrollTo(0, 120)
  })
  expect(await page.evaluate(() => window.scrollY)).toBe(120)

  await dialog.getByText('Item 02', { exact: true }).tap()
  await dialog.getByText('Item 03', { exact: true }).tap()
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(400)
  expect(await page.evaluate(() => window.scrollY)).toBe(120)
})


test('List History keeps the selected row clear of the mobile header', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Only phones scroll the page beneath a sticky header')
  const dialog = await openLongGroceriesOverlay(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'View List History' }).click()
  await page.locator('.rail-chip:visible', { hasText: 'Groceries' }).click()

  const header = page.locator('.mobile-app-header')
  for (const text of ['Item 06', 'Item 07', 'Item 08']) {
    const row = page.getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
    await row.getByLabel('Toggle item').click()
    await expect.poll(async () => {
      const headerBottom = (await header.boundingBox())!.y + (await header.boundingBox())!.height
      return (await row.boundingBox())!.y - headerBottom
    }).toBeGreaterThan(8)
  }
})

test('Lists opens today’s list in its modal, generating it first', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  await page.locator('[data-list-template-text-input]').first().fill('Milk')

  await page.getByRole('button', { name: "View Today's List" }).click()
  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog.getByRole('listitem', { name: 'Plan item: Milk' })).toBeVisible()
  await dialog.getByRole('listitem', { name: 'Plan item: Milk' }).getByRole('checkbox').click()
  await expect(dialog).toHaveCount(0)

  // Alt-E on Lists opens today's list, like the button.
  await page.keyboard.press('Alt+KeyE')
  await expect(dialog.getByRole('listitem', { name: 'Plan item: Milk' }).getByRole('checkbox')).toBeChecked()
})

test('recent pages reuse live editors and release hidden modal controls', async ({ page, browserName }) => {
  // This journey opens eleven pages/overlays; keep each assertion's deadline,
  // but allow WebKit's cold page construction to finish on slower CI hosts.
  if (browserName === 'webkit') test.setTimeout(60_000)
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.clock.install({ time: new Date('2026-10-08T12:00:00') })
  const dialog = await openGroceriesOverlay(page)
  const editor = page.locator('[data-plan-text-input]:visible').first()
  await editor.evaluate((node) => { (window as any).recentPlanEditor = node })
  await dialog.evaluate((node) => { (window as any).recentListDialog = node })
  await page.keyboard.press('e')
  await expect(dialog).toBeHidden()
  await expect(page.locator('html')).not.toHaveClass(/overlay-scroll-lock/)
  // Escape on the destination must not close a hidden overlay.
  await page.keyboard.press('Escape')
  await openView(page, 'Today')
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((node) => node === (window as any).recentListDialog)).toBe(true)
  expect(await editor.evaluate((node) => node === (window as any).recentPlanEditor)).toBe(true)
  await expect(page.locator('html')).toHaveClass(/overlay-scroll-lock/)
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute('aria-label'))).toBe('Groceries')
  await page.keyboard.press('e')
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible()

  await openView(page, 'Lists')
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let state: any
    const stop = plannerStore.subscribe((value: any) => { state = value })
    const plan = state.plans.find((entry: any) => entry.date === state.activePlanDate)
    plannerStore.patchPlanItem(plan.id, plan.items[0].id, { text: 'Updated while away', html: 'Updated while away' })
    stop()
  })
  await openView(page, 'Today')
  await expect(editor).toHaveText('Updated while away')
  await page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    await plannerStore.undo()
  })
  await expect(editor).toHaveText('Groceries')

  // The mobile modal covers primary navigation; leave via its edit control.
  await dialog.getByRole('button', { name: 'Edit this item in Lists' }).click()
  await page.clock.fastForward(30_001)
  expect(await page.evaluate(() => (window as any).recentPlanEditor.isConnected)).toBe(false)
  expect(await page.evaluate(() => (window as any).recentListDialog.isConnected)).toBe(false)
  await openView(page, 'Today')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Edit this item in Lists' }).click()
  await openView(page, 'Days')
  await openView(page, 'Lists')
  await page.keyboard.press('Alt+h')
  await expect(page.getByRole('heading', { name: 'List History' })).toBeVisible()
  await openView(page, 'Settings')
  await expect(page.locator('.day-pane')).toHaveCount(0)
  await expect(page.locator('.workspace .recent-page')).toHaveCount(3)
  await openView(page, 'Today')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveClass(/overlay-scroll-lock/)
  expect(pageErrors).toEqual([])
})


test('completion focuses the visible copy of a list retained on another page', async ({ page }) => {
  const dialog = await openTwoItemGroceriesOverlay(page)
  await page.keyboard.press('Alt+h')
  await expect(page.getByRole('heading', { name: 'List History', exact: true })).toBeVisible()
  await expect(dialog).toBeHidden()
  await page.locator('.rail-chip:visible', { hasText: 'Groceries' }).click()
  const firstRow = page.getByRole('listitem', { name: 'Plan item: Milk', exact: true })
  await firstRow.getByRole('checkbox').check()
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Eggs')
  await page.keyboard.press('Alt+t')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('listitem', { name: 'Plan item: Milk', exact: true }).getByRole('checkbox').uncheck()
  await dialog.getByRole('listitem', { name: 'Plan item: Milk', exact: true }).getByRole('checkbox').check()
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute('aria-label'))).toBe('Groceries')
  await expect(dialog.locator('.plan-row.selected')).toContainText('Eggs')
})

test('a random-order list keeps the setting and generates its items out of template order', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Groceries')
  const listItems = page.locator('[data-list-template-text-input]')
  const names = ['Apples', 'Bread', 'Cheese', 'Dates', 'Eggs', 'Figs']
  for (const [index, name] of names.entries()) {
    if (index > 0) await page.getByRole('button', { name: '+ Add list item' }).click()
    await listItems.nth(index).fill(name)
  }
  const shuffle = page.getByRole('checkbox', { name: 'Random order' })
  await shuffle.check()

  await page.reload()
  await openView(page, 'Lists')
  await expect(page.getByRole('checkbox', { name: 'Random order' })).toBeChecked()

  // A seeded generator keeps the order reproducible while ids stay unique.
  await page.evaluate(() => {
    let seed = 7
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  })
  await openView(page, 'Today')
  await generateDay(page)
  const firstItem = page.locator('[data-plan-text-input]').first()
  await firstItem.fill('Groceries')
  await firstItem.blur()
  await page.getByTitle('Open Groceries').first().click()

  const dialog = page.getByRole('dialog', { name: 'Groceries' })
  await expect(dialog.getByText('Apples')).toBeVisible()
  const order = await dialog.getByRole('listitem').evaluateAll((items) =>
    items.map((item) => item.getAttribute('aria-label')?.replace('Plan item: ', '')),
  )
  expect([...order].sort()).toEqual(names)
  expect(order).not.toEqual(names)
})
