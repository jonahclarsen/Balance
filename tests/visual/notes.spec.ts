import { closeNoteList, openNoteList, openNotesBin, openView } from '../helpers/navigation'
import { settleContextMenuTarget } from '../helpers/contextMenu'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createInitialState, createNote, createNoteItem } from '../../src/lib/planner'

async function typeNoteText(block: Locator, text: string) {
  await block.evaluate(element => {
    const root = element.closest<HTMLElement>('[data-rich-text-input]')
    if (!root || element.matches('input')) {
      element.focus()
      return
    }
    if (document.activeElement !== root) root.focus()
    const selection = document.getSelection()
    if (!element.contains(selection?.focusNode ?? null) && !element.contains(selection?.anchorNode ?? null)) {
      const range = document.createRange()
      range.selectNodeContents(element)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
  })
  await block.page().keyboard.type(text)
}

async function pressNoteKey(block: Locator, key: string) {
  await block.evaluate(element => {
    const root = element.closest<HTMLElement>('[data-rich-text-input]')
    if (!root || element.matches('input')) {
      element.focus()
      return
    }
    if (document.activeElement !== root) root.focus()
    const selection = document.getSelection()
    if (!element.contains(selection?.focusNode ?? null) && !element.contains(selection?.anchorNode ?? null)) {
      const range = document.createRange()
      range.selectNodeContents(element)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
  })
  await block.page().keyboard.press(key)
}

// Phones show the formatting toolbar only while the note's text has focus.
async function focusNoteText(page: Page) {
  await page.locator('.note-text').first().click()
}

async function expectCaretIn(block: Locator) {
  await expect.poll(() => block.evaluate(element => {
    const selection = document.getSelection()
    return !!selection?.focusNode && element.contains(selection.focusNode)
      && document.activeElement === element.closest('[data-rich-text-input]')
  })).toBe(true)
}

async function placeCaretAtEnd(editor: Locator) {
  await editor.evaluate((element) => {
    const input = element as HTMLElement
    input.closest<HTMLElement>('[data-rich-text-input]')?.focus({ preventScroll: true })
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(false)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
}

async function openPrimaryView(page: Page, name: 'Notes' | 'Days') {
  await openView(page, name)
}

function storedNoteCount(page: Page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.notes?.length ?? 0
  })
}

async function openNotesView(page: Page) {
  await openPrimaryView(page, 'Notes')
}

async function setNoteScrollTop(page: Page, scrollTop: number) {
  return page.evaluate((top) => {
    const noteDocument = document.querySelector<HTMLElement>('.note-document')
    const noteDocumentScrolls = noteDocument && ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)
    const scroller = noteDocumentScrolls ? noteDocument : document.scrollingElement
    if (!(scroller instanceof HTMLElement)) return 0
    scroller.scrollTop = top
    return scroller.scrollTop
  }, scrollTop)
}

async function noteScrollTop(page: Page) {
  return page.evaluate(() => {
    const noteDocument = document.querySelector<HTMLElement>('.note-document')
    const noteDocumentScrolls = noteDocument && ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)
    const scroller = noteDocumentScrolls ? noteDocument : document.scrollingElement
    return scroller?.scrollTop ?? 0
  })
}

async function placeCaretAtOffset(editor: Locator, offset: number) {
  await editor.evaluate((element, caretOffset) => {
    const input = element as HTMLElement
    const node = document.createTreeWalker(input, NodeFilter.SHOW_TEXT).nextNode()
    if (!node) return
    input.closest<HTMLElement>('[data-rich-text-input]')?.focus()
    const range = document.createRange()
    range.setStart(node, caretOffset)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, offset)
}

async function noteSelectionEndpoints(page: Page) {
  return page.evaluate(() => {
    const selection = document.getSelection()
    if (!selection?.anchorNode || !selection.focusNode) return null
    const endpoint = (node: Node, offset: number) => {
      const element = node instanceof Element ? node : node.parentElement
      const input = element?.closest<HTMLElement>('.note-text')
      if (!input) return null
      const before = document.createRange()
      before.selectNodeContents(input)
      before.setEnd(node, offset)
      return { text: input.textContent, offset: before.toString().length }
    }
    return {
      anchor: endpoint(selection.anchorNode, selection.anchorOffset),
      focus: endpoint(selection.focusNode, selection.focusOffset),
    }
  })
}

async function noteCaretVisualPosition(page: Page) {
  return page.evaluate(() => {
    const selection = document.getSelection()
    if (!selection?.isCollapsed || selection.rangeCount === 0) return null
    const caret = selection.getRangeAt(0)
    const element = caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement
    const input = element?.closest<HTMLElement>('.note-text')
    if (!input) return null

    const caretRect = caret.getBoundingClientRect()
    const content = document.createRange()
    content.selectNodeContents(input)
    const lineTops = Array.from(content.getClientRects())
      .filter((rect) => rect.height > 0 && rect.width > 0)
      .map((rect) => rect.top)
    return {
      inputIndex: Array.from(document.querySelectorAll('.note-text')).indexOf(input),
      caretLeft: caretRect.left,
      caretTop: caretRect.top,
      firstLineTop: Math.min(...lineTops),
      lastLineTop: Math.max(...lineTops),
      lineCount: new Set(lineTops.map((top) => Math.round(top))).size,
    }
  })
}

async function noteInputContentLeft(editor: Locator) {
  return editor.evaluate((element) => {
    const input = element as HTMLElement
    const rect = input.getBoundingClientRect()
    const style = getComputedStyle(input)
    return rect.left
      + (Number.parseFloat(style.borderLeftWidth) || 0)
      + (Number.parseFloat(style.paddingLeft) || 0)
  })
}

async function copyNoteSelection(page: Page) {
  return page.evaluate(() => {
    const target = document.activeElement
    if (!(target instanceof HTMLElement)) return null

    const clipboardData = new DataTransfer()
    const copied = target.dispatchEvent(new ClipboardEvent('copy', {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }))
    return {
      handled: !copied,
      plainText: clipboardData.getData('text/plain'),
      html: clipboardData.getData('text/html'),
    }
  })
}

async function watchNextNoteCopy(page: Page) {
  await page.evaluate(() => {
    const browserWindow = window as Window & { capturedNoteCopy?: { handled: boolean; plainText: string; html: string } }
    browserWindow.capturedNoteCopy = undefined
    document.addEventListener('copy', (event) => {
      browserWindow.capturedNoteCopy = {
        handled: event.defaultPrevented,
        plainText: event.clipboardData?.getData('text/plain') ?? '',
        html: event.clipboardData?.getData('text/html') ?? '',
      }
    }, { once: true })
  })
}

async function capturedNoteCopy(page: Page) {
  return page.evaluate(() => (
    window as Window & { capturedNoteCopy?: { handled: boolean; plainText: string; html: string } }
  ).capturedNoteCopy ?? null)
}

test('IMAX mode maximizes Notes and restores its surrounding panels', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'IMAX is desktop-only')
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Notes')
  const notesPageActions = page.locator('.notes-page-actions')
  const notesPageHeader = page.locator('.notes-page-header')
  const notesSidebar = page.locator('.notes-sidebar')
  const noteListToggle = page.getByRole('button', { name: 'Note list', exact: true })
  const binButton = notesPageActions.getByRole('button', { name: 'View Bin', exact: true })
  const imaxButton = page.getByRole('button', { name: 'Enter IMAX mode' })
  const sidebar = page.getByRole('complementary', { name: 'Primary navigation drawer' })

  await expect(notesPageActions.locator('button')).toHaveCount(2)
  await expect(binButton).toBeVisible()
  await expect(imaxButton).toBeVisible()
  await expect(sidebar).toBeVisible()
  await expect(notesPageHeader).toBeVisible()
  await expect(notesSidebar).toBeHidden()
  await noteListToggle.hover()
  await expect(notesSidebar).toBeVisible()
  await expect(noteListToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(notesSidebar.getByRole('heading', { name: 'Notes', exact: true })).toHaveCount(0)
  await imaxButton.click()

  const exitImaxButton = page.locator('.imax-exit-control').getByRole('button', { name: 'Exit IMAX mode' })
  await expect(exitImaxButton).toHaveAttribute('aria-pressed', 'true')
  await expect(sidebar).toBeHidden()
  await expect(notesPageHeader).toBeHidden()
  await expect(notesSidebar).toBeHidden()
  await noteListToggle.hover()
  await expect(notesSidebar).toBeVisible()

  await exitImaxButton.click()
  await expect(imaxButton).toHaveAttribute('aria-pressed', 'false')
  await expect(sidebar).toBeVisible()
  await expect(notesPageHeader).toBeVisible()
  await expect(notesSidebar).toBeHidden()
})

test('Notes zoom stays scoped to its editing pane and fits the viewport', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  const navigationSidebar = page.getByRole('complementary', { name: 'Primary navigation drawer', includeHidden: true })
  const navigationZoom = await navigationSidebar.evaluate(element => element.currentCSSZoom)
  await openNotesView(page)

  const notesPage = page.locator('.notes-view-workspace')
  await expect.poll(() => notesPage.evaluate(element => element.currentCSSZoom)).toBeGreaterThan(navigationZoom)
  await expect.poll(() => navigationSidebar.evaluate(element => element.currentCSSZoom)).toBe(navigationZoom)

  const bounds = await notesPage.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
})

test('the Notes sidebar list scrolls independently and keeps New beside the filter', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'the mobile page scrolls rather than the note')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Sidebar note')
  await expect.poll(() => storedNoteCount(page)).toBe(1)
  await page.locator('.workspace').evaluate((element) => { element.scrollTop = 0 })
  await page.screenshot({ path: testInfo.outputPath('notes-sidebar-short.png') })

  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) || '{}')
    const source = state.notes[0]
    state.notes = Array.from({ length: 40 }, (_, index) => ({
      ...source,
      id: `note_sidebar_${index}`,
      title: `Sidebar note ${String(index + 1).padStart(2, '0')}`,
      items: source.items.map((item: { id: string }) => ({ ...item, id: `${item.id}_${index}` })),
      updatedAt: new Date(Date.now() - index * 1_000).toISOString(),
    }))
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await openNotesView(page)
  await openNoteList(page)

  const sidebar = page.locator('.notes-sidebar')
  const newButton = sidebar.getByRole('button', { name: 'New', exact: true })
  const filter = sidebar.getByRole('searchbox', { name: 'Filter notes' })
  await expect(newButton).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '+ New', exact: true })).toHaveCount(0)
  const controls = await Promise.all([newButton.boundingBox(), filter.boundingBox()])
  expect(controls[0]).not.toBeNull()
  expect(controls[1]).not.toBeNull()
  expect(controls[0]!.x + controls[0]!.width).toBeLessThan(controls[1]!.x)
  expect(Math.abs(
    controls[0]!.y + controls[0]!.height / 2 - (controls[1]!.y + controls[1]!.height / 2),
  )).toBeLessThanOrEqual(2)

  const workspace = page.locator('.workspace')
  const noteDocument = page.locator('.note-document')
  const notesList = sidebar.locator('.notes-list')
  const noteEditor = page.locator('.note-text').first()
  await noteEditor.fill(Array.from({ length: 80 }, (_, index) => `Pinned sidebar line ${index + 1}`).join('\n'))
  const sidebarBeforeNoteScroll = await sidebar.boundingBox()
  await noteDocument.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(() => noteDocument.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const sidebarAfterNoteScroll = await sidebar.boundingBox()
  expect(sidebarBeforeNoteScroll).not.toBeNull()
  expect(sidebarAfterNoteScroll).not.toBeNull()
  expect(sidebarAfterNoteScroll?.x).toBeCloseTo(sidebarBeforeNoteScroll?.x ?? 0, 0)
  expect(sidebarAfterNoteScroll?.y).toBeCloseTo(sidebarBeforeNoteScroll?.y ?? 0, 0)
  expect(sidebarAfterNoteScroll?.height).toBeCloseTo(sidebarBeforeNoteScroll?.height ?? 0, 0)
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0)

  const before = await page.evaluate(() => ({
    workspace: document.querySelector<HTMLElement>('.workspace')?.scrollTop ?? -1,
    listClientHeight: document.querySelector<HTMLElement>('.notes-list')?.clientHeight ?? -1,
    listScrollHeight: document.querySelector<HTMLElement>('.notes-list')?.scrollHeight ?? -1,
  }))
  expect(before.listScrollHeight).toBeGreaterThan(before.listClientHeight)
  await notesList.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(() => notesList.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 1
  ))).toBe(true)
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(before.workspace)
  await page.screenshot({ path: testInfo.outputPath('notes-sidebar.png') })
})

test('the Notes new-note command creates and selects a note', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)

  const newNoteButton = page.locator('.note-new')
  await expect(newNoteButton).toHaveAttribute('aria-keyshortcuts', 'Control+N Meta+N')
  await expect(newNoteButton.locator('kbd')).toHaveText(/^(Ctrl\+|⌘)N$/)

  await page.getByRole('button', { name: '+ New note' }).click()
  await expect(page.getByLabel('Note title')).toBeFocused()
  await typeNoteText(page.locator('.note-text'), 'Kept')
  await page.keyboard.press('Control+n')

  await expect(page.getByLabel('Note title')).toBeFocused()
  await expect.poll(() => storedNoteCount(page)).toBe(2)

  await page.keyboard.press('Alt+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts.getByText('Create note (while in Notes)', { exact: true })).toBeVisible()
})

test('the filter shortcut opens the note list and focuses its filter', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await typeNoteText(page.locator('.note-text'), 'Kept')

  const sidebar = page.locator('.notes-sidebar')
  await expect(sidebar).toBeHidden()
  await page.keyboard.press('Control+Shift+F')

  const filter = sidebar.getByRole('searchbox', { name: 'Filter notes' })
  await expect(sidebar).toBeVisible()
  await expect(filter).toBeFocused()
  await expect(filter).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+F Meta+Shift+F')
  const hint = sidebar.locator('.notes-filter-shortcut')
  await expect(hint).toHaveText(/^(Ctrl\+Shift\+F|⌘⇧F)$/)
  // Phones have no shortcuts to hint at.
  if (testInfo.project.name === 'mobile') await expect(hint).toBeHidden()
  else {
    const [hintBox, filterBox] = await Promise.all([hint.boundingBox(), sidebar.locator('.notes-filter-field').boundingBox()])
    expect(hintBox!.x).toBeGreaterThan(filterBox!.x)
    expect(hintBox!.x + hintBox!.width).toBeLessThan(filterBox!.x + filterBox!.width)
  }

  await page.keyboard.type('nothing like this')
  await expect(hint).toHaveCount(0)
  await expect(sidebar.getByText('No matching notes.')).toBeVisible()

  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts.getByText('Filter notes (while in Notes)', { exact: true })).toBeVisible()
})

test('restarting reopens the last selected note', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)

  const title = page.getByLabel('Note title')
  await page.getByRole('button', { name: '+ New note' }).click()
  await title.fill('First')
  await openNoteList(page)
  await page.locator('.note-new').click()
  await title.fill('Second')
  await expect.poll(() => storedNoteCount(page)).toBe(2)

  // Whichever note sorts first, the one last open comes back.
  for (const name of ['First', 'Second']) {
    await openNoteList(page)
    await page.locator('.note-card').filter({ hasText: name }).click()
    await expect(title).toHaveValue(name)
    await page.reload()
    await openNotesView(page)
    await expect(title).toHaveValue(name)
  }
})

test('leaving a note with nothing written deletes it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)

  await page.getByRole('button', { name: '+ New note' }).click()
  await typeNoteText(page.locator('.note-text'), 'Kept')
  await openNoteList(page)
  await page.locator('.note-new').click()
  await expect.poll(() => storedNoteCount(page)).toBe(2)

  // Another new note, a different note, or another page all leave it.
  await openNoteList(page)
  await page.locator('.note-new').click()
  await expect.poll(() => storedNoteCount(page)).toBe(2)
  await openNoteList(page)
  await page.locator('.note-card').filter({ hasText: 'Kept' }).click()
  await expect.poll(() => storedNoteCount(page)).toBe(1)

  // Choosing a note closes the list on touch screens.
  await openNoteList(page)
  await page.locator('.note-new').click()
  await page.getByLabel('Note title').fill('Titled')
  await openNoteList(page)
  await page.locator('.note-new').click()
  await expect.poll(() => storedNoteCount(page)).toBe(3)
  await openPrimaryView(page, 'Days')
  await expect.poll(() => storedNoteCount(page)).toBe(2)
})

test('note titles wrap fully in the document and stop at two lines in the sidebar', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await openNoteList(page)
  await page.locator('.notes-sidebar .note-new').click()

  const title = page.getByRole('textbox', { name: 'Note title', exact: true })
  const longTitle = 'A long note title with enough detail to wrap across several lines in the document '.repeat(4)
  await title.fill(longTitle)
  const sidebarTitle = page.locator('.note-card.active strong')
  await expect(sidebarTitle).toHaveText(longTitle.trim())
  await expect.poll(() => sidebarTitle.evaluate((element) => {
    const style = getComputedStyle(element)
    return Math.round(element.clientHeight / parseFloat(style.lineHeight))
  })).toBe(2)

  async function expectTitleFits() {
    // WebKit rounds scroll and client dimensions differently under CSS zoom.
    await expect.poll(() => title.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)
    await expect(title).toHaveValue(longTitle)
  }

  await expectTitleFits()
  const wrappedHeight = await title.evaluate((element) => element.clientHeight)
  await title.fill('Short title')
  await expect.poll(() => title.evaluate((element) => element.clientHeight)).toBeLessThan(wrappedHeight)
  await openNoteList(page)
  await page.locator('.notes-sidebar .note-new').click()
  await openNoteList(page)
  await page.locator('.note-card').filter({ hasText: 'Short title' }).click()
  await expect(title).toHaveValue('Short title')
  await title.fill(longTitle)
  await expectTitleFits()

  if (testInfo.project.name !== 'mobile') {
    await page.getByRole('button', { name: 'Enter IMAX mode' }).click()
    await expectTitleFits()
    await page.getByRole('button', { name: 'Exit IMAX mode' }).click()
    await page.setViewportSize({ width: 1100, height: 820 })
    await expectTitleFits()
  }
  await page.screenshot({ path: testInfo.outputPath('wrapped-note-title.png') })
  expect(errors).toEqual([])
})

test('Enter in a note title moves the caret to the end of the note', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const editors = page.locator('.note-text')
  const firstEditor = editors.first()
  await firstEditor.fill('Opening')
  await placeCaretAtEnd(firstEditor)
  await pressNoteKey(firstEditor, 'Enter')
  await editors.nth(1).fill('The end')

  await page.getByLabel('Note title').press('Enter')

  await expectCaretIn(editors.nth(1))
  await expect.poll(() => noteSelectionEndpoints(page)).toEqual({
    anchor: { text: 'The end', offset: 7 },
    focus: { text: 'The end', offset: 7 },
  })
})

test('note style menu stays visible inside the note scroller and viewport', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop popup placement is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const workspace = page.locator('.workspace')
  const firstEditor = page.locator('.note-text').first()
  await firstEditor.fill(Array.from({ length: 60 }, (_, index) => `Popup positioning line ${index + 1}`).join('\n'))
  await placeCaretAtEnd(firstEditor)
  await pressNoteKey(firstEditor, 'Enter')
  const slashEditor = page.locator('.note-text').nth(1)
  // The writing-space control only shows at the bottom, and a settling note can
  // undo a single scroll there, so repeat it until the control appears.
  const spacing = page.getByLabel('Bottom writing space')
  await expect(async () => {
    await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    await expect(spacing).toBeVisible({ timeout: 1000 })
  }).toPass()
  await spacing.fill('0')
  await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  await slashEditor.fill('/')

  const menu = page.getByRole('listbox', { name: 'Note styles' })
  await expect(menu).toBeVisible()
  const geometry = await page.evaluate(() => {
    const menuBounds = document.querySelector('.lexical-slash-menu')?.getBoundingClientRect()
    const noteBounds = document.querySelector('.notes-workspace')?.getBoundingClientRect()
    return menuBounds && noteBounds
      ? {
          menuTop: menuBounds.top,
          menuBottom: menuBounds.bottom,
          noteBottom: noteBounds.bottom,
          viewportHeight: window.innerHeight,
        }
      : null
  })
  expect(geometry).not.toBeNull()
  expect(geometry?.menuTop).toBeGreaterThanOrEqual(8)
  expect(geometry?.menuBottom).toBeLessThanOrEqual((geometry?.viewportHeight ?? 0) - 8)
  expect(geometry?.menuBottom).toBeLessThanOrEqual(geometry?.noteBottom ?? 0)
})

test('dragging the bottom writing space keeps the note editor focused for arrow keys', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'the slider drag is a desktop pointer interaction')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bulleted list' }).click()
  const editors = page.locator('.note-text')
  const first = editors.first()
  await first.fill('First bullet')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = editors.nth(1)
  await expect(second.locator('xpath=ancestor::*[@data-note-item-id]')).toHaveClass(/note-bullet/)

  const workspace = page.locator('.workspace')
  const spacing = page.getByLabel('Bottom writing space')
  await expect(async () => {
    await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    await expect(spacing).toBeVisible({ timeout: 1000 })
  }).toPass()
  const box = await spacing.boundingBox()
  if (!box) throw new Error('slider has no bounds')
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()

  await expect(page.locator('.lexical-note-editor')).toBeFocused()
  await expect(second).toHaveAttribute('data-placeholder', 'Type / for styles')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('!')
  await expect(first).toHaveText(/!/)
})

test('shift arrow keys extend note selection to the matching position on an adjacent block', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const firstLine = page.locator('.note-text').first()
  await typeNoteText(firstLine, 'First line')
  await placeCaretAtEnd(firstLine)
  await pressNoteKey(firstLine, 'Enter')
  const secondLine = page.locator('.note-text').nth(1)
  await typeNoteText(secondLine, 'Second line')

  await placeCaretAtOffset(secondLine, 4)
  await pressNoteKey(secondLine, 'Shift+ArrowUp')
  // A native selection spans both paragraphs within the single editing root.
  await expect.poll(() => copyNoteSelection(page)).toMatchObject({ plainText: expect.stringMatching(/\n/) })

  await firstLine.click()
  await placeCaretAtOffset(firstLine, 4)
  await pressNoteKey(firstLine, 'Shift+ArrowDown')
  await expect.poll(() => copyNoteSelection(page)).toMatchObject({ plainText: expect.stringMatching(/\n/) })
})

test('ArrowUp from a new empty note paragraph returns to the preceding paragraph', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.locator('.note-blocks').evaluate((element) => (element.style.width = '420px'))

  const first = page.locator('.note-text').first()
  await first.fill('This first paragraph is deliberately long enough to wrap across multiple visual lines before the new empty paragraph')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')

  const second = page.locator('.note-text').nth(1)
  await expectCaretIn(second)
  await pressNoteKey(second, 'ArrowUp')

  const movedUp = await noteCaretVisualPosition(page)
  expect(movedUp?.inputIndex).toBe(0)
  expect(movedUp?.lineCount).toBeGreaterThan(1)
  expect(movedUp?.caretTop).toBeGreaterThanOrEqual(movedUp?.firstLineTop ?? 0)
  expect(movedUp?.caretTop).toBeLessThanOrEqual(movedUp?.lastLineTop ?? Infinity)
})

test('ArrowUp from an empty bullet preserves its indented visual column', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.locator('.note-blocks').evaluate((element) => (element.style.width = '420px'))

  const first = page.locator('.note-text').first()
  await first.fill('This first paragraph is deliberately long enough to wrap across multiple visual lines before the new empty bullet')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')

  const second = page.locator('.note-text').nth(1)
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bulleted list' }).click()
  await expectCaretIn(second)
  const sourceLeft = await noteInputContentLeft(second)
  await pressNoteKey(second, 'ArrowUp')

  const movedUp = await noteCaretVisualPosition(page)
  expect(movedUp?.inputIndex).toBe(0)
  expect(movedUp?.lineCount).toBeGreaterThan(1)
  expect(movedUp?.caretTop).toBeGreaterThanOrEqual(movedUp?.firstLineTop ?? 0)
  expect(movedUp?.caretTop).toBeLessThanOrEqual(movedUp?.lastLineTop ?? Infinity)
  expect(Math.abs((movedUp?.caretLeft ?? 0) - sourceLeft)).toBeLessThan(6)
})

test('arrow keys keep the visual caret column when moving between numbered note items', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await focusNoteText(page)
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Numbered list' }).click()

  const first = page.locator('.note-text').first()
  await first.fill('First numbered item')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second numbered item')

  await placeCaretAtOffset(second, 6)
  const source = await noteCaretVisualPosition(page)
  expect(source).not.toBeNull()
  await pressNoteKey(second, 'ArrowUp')
  const movedUp = await noteCaretVisualPosition(page)
  expect(movedUp?.inputIndex).toBe(0)
  expect(Math.abs((movedUp?.caretLeft ?? 0) - (source?.caretLeft ?? 0))).toBeLessThan(6)

  await pressNoteKey(first, 'ArrowDown')
  const movedDown = await noteCaretVisualPosition(page)
  expect(movedDown?.inputIndex).toBe(1)
  expect(Math.abs((movedDown?.caretLeft ?? 0) - (source?.caretLeft ?? 0))).toBeLessThan(6)
})

test('arrow keys enter the boundary line of a wrapped numbered note item', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await focusNoteText(page)
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Numbered list' }).click()
  await page.locator('.note-blocks').evaluate((element) => (element.style.width = '520px'))

  const first = page.locator('.note-text').first()
  await first.fill('This first numbered item is deliberately long enough to wrap while leaving plenty of text on its final visual line')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second numbered item')

  await placeCaretAtOffset(second, 6)
  const source = await noteCaretVisualPosition(page)
  expect(source?.lineCount).toBe(1)
  await pressNoteKey(second, 'ArrowUp')
  const movedUp = await noteCaretVisualPosition(page)
  expect(movedUp?.inputIndex).toBe(0)
  expect(movedUp?.lineCount).toBeGreaterThan(1)
  expect(movedUp?.caretTop).toBeGreaterThanOrEqual(movedUp?.firstLineTop ?? 0)
  expect(movedUp?.caretTop).toBeLessThanOrEqual(movedUp?.lastLineTop ?? Infinity)
  // The caret snaps to the nearest character, so allow half of a wide glyph.
  expect(Math.abs((movedUp?.caretLeft ?? 0) - (source?.caretLeft ?? 0))).toBeLessThan(10)

  await pressNoteKey(first, 'ArrowDown')
  const movedDown = await noteCaretVisualPosition(page)
  expect(movedDown?.inputIndex).toBe(1)
  expect(movedDown?.caretTop).toBeCloseTo(movedDown?.firstLineTop ?? -1, 0)
  expect(Math.abs((movedDown?.caretLeft ?? 0) - (source?.caretLeft ?? 0))).toBeLessThan(10)
})

test('shift arrow keys select adjacent bullet items', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await focusNoteText(page)
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bulleted list' }).click()

  const first = page.locator('.note-text').first()
  await first.fill('First bullet')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second bullet')

  await placeCaretAtOffset(first, 4)
  await pressNoteKey(first, 'Shift+ArrowDown')
  await expect(page.locator('.note-multi-selected')).toHaveCount(2)
  await watchNextNoteCopy(page)
  await pressNoteKey(second, 'Meta+C')
  await expect.poll(() => capturedNoteCopy(page)).toEqual({
    handled: true,
    plainText: '- First bullet\n- Second bullet',
    html: '<ul><li>First bullet</li><li>Second bullet</li></ul>',
  })

  await pressNoteKey(second, 'Shift+ArrowUp')
  await expect(page.locator('.note-multi-selected')).toHaveCount(0)
})

test('typing the next number resumes a numbered list after outdenting a bulleted child', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop list keyboard behavior is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Numbered list' }).click()

  const editors = page.locator('.note-text')
  const first = editors.first()
  await first.fill('First item')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')

  const child = editors.nth(1)
  await pressNoteKey(child, 'Tab')
  await typeNoteText(child, '- ')
  await typeNoteText(child, 'Bulleted child')
  await placeCaretAtEnd(child)
  await pressNoteKey(child, 'Enter')

  const continuation = editors.nth(2)
  await pressNoteKey(continuation, 'Shift+Tab')
  await typeNoteText(continuation, '2. ')

  const continuationRow = continuation.locator('xpath=ancestor::*[@data-note-item-id]')
  await expect(continuationRow).toHaveAttribute('data-note-item-depth', '0')
  await expect(continuationRow).toHaveClass(/note-numbered/)
  await expect(continuationRow).toHaveAttribute('data-note-item-number', '2')
  await expect(continuation).toHaveText('')
})

test('a bullet indented below a heading keeps ordinary body typography', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop Tab indentation is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const editors = page.locator('.note-text')
  const heading = editors.first()
  await heading.fill('/h1')
  await pressNoteKey(heading, 'Enter')
  await heading.fill('Section heading')
  await placeCaretAtEnd(heading)
  await pressNoteKey(heading, 'Enter')

  const bullet = editors.nth(1)
  await typeNoteText(bullet, '- ')
  await typeNoteText(bullet, 'Nested bullet')
  await pressNoteKey(bullet, 'Tab')

  const bulletRow = bullet.locator('xpath=ancestor::*[@data-note-item-id][1]')
  await expect(bulletRow).toHaveClass(/note-bullet/)
  await expect(bulletRow).toHaveAttribute('data-note-item-depth', '1')
  const headingSize = await heading.evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize))
  const bodySize = await bullet.evaluate(element => {
    const style = getComputedStyle(element)
    return { actual: Number.parseFloat(style.fontSize), expected: Number.parseFloat(style.getPropertyValue('--note-body-size')) }
  })
  expect(bodySize.actual).toBeCloseTo(bodySize.expected, 3)
  expect(bodySize.actual).toBeLessThan(headingSize)

})

test('typing a numbered-list marker in a heading keeps it as heading text', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const heading = page.locator('.note-text').first()
  await heading.fill('/h1')
  await pressNoteKey(heading, 'Enter')
  const headingRow = page.locator('.note-item').first()
  await expect(headingRow).toHaveClass(/note-heading/)
  await typeNoteText(heading, '1. ')

  await expect(headingRow).toHaveClass(/note-heading/)
  await expect(headingRow).not.toHaveClass(/note-numbered/)
  await expect(heading).toHaveText('1. ')
})

test('notes select all blocks and copy plain text plus semantic HTML lists', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop keyboard and rich clipboard behavior is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  await toolbar.getByRole('button', { name: 'Bulleted list' }).click()

  const first = page.locator('.note-text').first()
  await first.fill('Alpha')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')

  const second = page.locator('.note-text').nth(1)
  await second.fill('Beta')
  await placeCaretAtEnd(second)
  await pressNoteKey(second, 'Shift+Enter')
  await typeNoteText(second, 'Beta continuation')
  await placeCaretAtEnd(second)
  await pressNoteKey(second, 'Enter')

  const third = page.locator('.note-text').nth(2)
  await third.fill('Gamma')
  // Format the completed fixture explicitly. This clipboard test must not
  // depend on transient marks inherited by an empty paragraph after Enter.
  await pressNoteKey(first, 'ControlOrMeta+A')
  await pressNoteKey(first, 'ControlOrMeta+B')
  await expect(first.locator('strong, b')).toHaveText('Alpha')
  await expect(second.locator('strong, b')).toHaveCount(0)
  await expect(third.locator('strong, b')).toHaveCount(0)
  await placeCaretAtEnd(third)
  await pressNoteKey(third, 'ControlOrMeta+A')
  await pressNoteKey(third, 'ControlOrMeta+A')

  await expect(page.locator('.note-multi-selected')).toHaveCount(3)
  await expect.poll(() => copyNoteSelection(page)).toEqual({
    handled: true,
    plainText: '- Alpha\n- Beta\n  Beta continuation\n- Gamma',
    html: '<ul><li><strong>Alpha</strong></li><li style="white-space: pre-wrap">Beta\nBeta continuation</li><li>Gamma</li></ul>',
  })
})

test('dragging can extend a note selection across list items', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'touch selection is owned by the platform')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bulleted list' }).click()

  const first = page.locator('.note-text').first()
  await first.fill('First line')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second line')

  // Let bottom-follow finish before measuring the coordinates used for dragging.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const firstBox = await first.boundingBox()
  const secondBox = await second.boundingBox()
  expect(firstBox).not.toBeNull()
  expect(secondBox).not.toBeNull()
  await page.mouse.move(firstBox!.x + 3, firstBox!.y + firstBox!.height / 2)
  await page.mouse.down()
  await page.mouse.move(secondBox!.x + secondBox!.width - 3, secondBox!.y + secondBox!.height / 2, { steps: 8 })
  await page.mouse.up()

  await expect(page.locator('.note-multi-selected')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toContain('First line')
  await expect.poll(() => copyNoteSelection(page)).toEqual({
    handled: true,
    plainText: '- First line\n- Second line',
    html: '<ul><li>First line</li><li>Second line</li></ul>',
  })
})

test('shift-clicking extends a note selection across list items', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'touch selection is owned by the platform')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bulleted list' }).click()

  const first = page.locator('.note-text').first()
  await first.fill('First line')
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second line')
  await placeCaretAtEnd(second)
  await pressNoteKey(second, 'Enter')
  const third = page.locator('.note-text').nth(2)
  await third.fill('Third line')

  await placeCaretAtOffset(first, 4)
  await expect.poll(() => noteSelectionEndpoints(page)).toEqual({
    anchor: { text: 'First line', offset: 4 },
    focus: { text: 'First line', offset: 4 },
  })
  await third.click({ modifiers: ['Shift'] })

  await expect(page.locator('.note-multi-selected')).toHaveCount(3)
  await expect.poll(() => copyNoteSelection(page)).toEqual({
    handled: true,
    plainText: '- First line\n- Second line\n- Third line',
    html: '<ul><li>First line</li><li>Second line</li><li>Third line</li></ul>',
  })

  await second.click({ modifiers: ['Shift'] })
  await expect(page.locator('.note-multi-selected')).toHaveCount(2)
  await expect.poll(() => copyNoteSelection(page)).toEqual({
    handled: true,
    plainText: '- First line\n- Second line',
    html: '<ul><li>First line</li><li>Second line</li></ul>',
  })
})

for (const prefix of ['- ', '* ', '1. ', '[] ', '[ ] ']) {
  test(`typing ${JSON.stringify(prefix)} before existing note text keeps the caret at the start`, async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openNotesView(page)
    await page.getByRole('button', { name: '+ New note' }).click()

    const editor = page.locator('.note-text').first()
    await editor.fill('Existing paragraph')
    await placeCaretAtOffset(editor, 0)
    await typeNoteText(editor, prefix)

    await expect(page.locator('.note-item').first()).toHaveClass(/note-list-item/)
    await expect(editor).toHaveText('Existing paragraph')
    await expect.poll(() => noteSelectionEndpoints(page)).toEqual({
      anchor: { text: 'Existing paragraph', offset: 0 },
      focus: { text: 'Existing paragraph', offset: 0 },
    })
    await typeNoteText(editor, 'New ')
    await expect(editor).toHaveText('New Existing paragraph')
  })
}

for (const kind of ['Bulleted list', 'Numbered list', 'Checklist']) {
  test(`Enter turns an empty ${kind} item into a paragraph in place`, async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openNotesView(page)
    await page.getByRole('button', { name: '+ New note' }).click()

    await focusNoteText(page)
    await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: kind, exact: true }).click()
    const firstEditor = page.locator('.note-text').first()
    await firstEditor.fill('Keep this list item')
    await placeCaretAtEnd(firstEditor)
    await pressNoteKey(firstEditor, 'Enter')

    const emptyItem = page.locator('.note-item').nth(1)
    await expect(emptyItem).toHaveClass(/note-list-item/)
    const itemId = await emptyItem.getAttribute('data-note-item-id')
    await pressNoteKey(emptyItem.locator('.note-text'), 'Enter')

    await expect(page.locator('.note-item')).toHaveCount(2)
    await expect(emptyItem).toHaveAttribute('data-note-item-id', itemId!)
    await expect(emptyItem).not.toHaveClass(/note-list-item/)
    await expect(emptyItem.locator('input[type="checkbox"]')).toHaveCount(0)
    await expectCaretIn(emptyItem.locator('.note-text'))
    await emptyItem.locator('.note-text').fill('Continue as a paragraph')
    await expect(firstEditor).toHaveText('Keep this list item')
    await expect(emptyItem.locator('.note-text')).toHaveText('Continue as a paragraph')
  })
}

test.describe('touch keyboard list editing', () => {
  test.use({ hasTouch: true })

  for (const inputType of ['insertParagraph', 'insertLineBreak', 'insertText', 'deleteContentBackward']) {
    test(`${inputType} can exit a nested note list`, async ({ page }) => {
      await page.goto('/')
      await openNotesView(page)
      await page.getByRole('button', { name: '+ New note' }).click()

      const sendInput = (editor: Locator, type: string) => editor.evaluate((element, inputType) => {
        element.closest('[data-rich-text-input]')?.dispatchEvent(new InputEvent('beforeinput', {
          inputType,
          data: inputType === 'insertText' ? '\n' : null,
          bubbles: true,
          cancelable: true,
        }))
      }, type)
      const rows = page.locator('.note-item')
      const parent = rows.nth(0).locator('.note-text').first()
      const child = rows.nth(1).locator('.note-text').first()
      await typeNoteText(parent, '- Parent bullet')
      await pressNoteKey(parent, 'Enter')
      await pressNoteKey(child, 'Tab')
      await typeNoteText(child, 'Child bullet')
      await expect(rows.nth(1)).toHaveAttribute('data-note-item-depth', '1')
      await pressNoteKey(child, 'Shift+Enter')
      await expect(child.locator('br').first()).toBeAttached()
      await expect(rows).toHaveCount(2)

      const enterType = inputType === 'deleteContentBackward' ? 'insertParagraph' : inputType
      await sendInput(child, enterType)
      const blank = rows.nth(2)
      const editor = blank.locator('.note-text')
      await expect(blank).toHaveClass(/note-list-item/)
      await expect(blank).toHaveAttribute('data-note-item-depth', '1')
      await expectCaretIn(editor)

      await sendInput(editor, inputType)
      await expect(blank).toHaveClass(/note-list-item/)
      await expect(blank).toHaveAttribute('data-note-item-depth', '0')
      await expectCaretIn(editor)

      await sendInput(editor, inputType)
      await expect(blank).not.toHaveClass(/note-list-item/)
      await expect(blank).toHaveAttribute('data-note-item-depth', '0')
      await expectCaretIn(editor)
      await typeNoteText(editor, 'New paragraph')
      await expect(editor).toHaveText('New paragraph')
      await expect(parent).toHaveText('Parent bullet')
      await expect(child).toHaveText('Child bullet')
    })
  }
})

test('Enter on an empty note paragraph moves the caret to the new paragraph below', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const first = page.locator('.note-item').first()
  const firstId = await first.getAttribute('data-note-item-id')
  expect(firstId).not.toBeNull()
  const firstEditor = first.locator('.note-text')
  await firstEditor.evaluate(el => el.closest<HTMLElement>('[data-rich-text-input]')?.focus())
  await pressNoteKey(firstEditor, 'Enter')

  await expect(page.locator('.note-item')).toHaveCount(2)
  await expect(page.locator('.note-item').first()).toHaveAttribute('data-note-item-id', firstId!)
  const newEditor = page.locator('.note-item').nth(1).locator('.note-text')
  await expectCaretIn(newEditor)
  await expect.poll(() => newEditor.evaluate((element) => {
    const selection = document.getSelection()
    return Boolean(selection?.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode))
  })).toBe(true)
})

test('pasting copied checklist HTML or plain text recreates separate checklist items', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  await focusNoteText(page)
  await toolbar.getByRole('button', { name: 'Checklist' }).click()
  const first = page.locator('.note-text').first()
  await first.fill('First check')
  await page.getByLabel('Mark checked').check()
  await placeCaretAtEnd(first)
  await pressNoteKey(first, 'Enter')
  const second = page.locator('.note-text').nth(1)
  await second.fill('Second check')
  await pressNoteKey(second, 'Meta+A')
  await pressNoteKey(second, 'Meta+A')
  const clipboard = await copyNoteSelection(page)
  expect(clipboard?.handled).toBe(true)

  await second.click()
  await placeCaretAtEnd(second)
  await pressNoteKey(second, 'Enter')
  const destination = page.locator('.note-text').nth(2)
  await destination.evaluate((element, copied) => {
    element.closest<HTMLElement>('[data-rich-text-input]')?.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', copied?.plainText ?? '')
    element.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }))
  }, clipboard)

  const pastedItems = page.locator('.note-item')
  await expect(pastedItems).toHaveCount(4)
  await expect(pastedItems.nth(2)).toHaveClass(/note-list-item/)
  await expect(pastedItems.nth(3)).toHaveClass(/note-list-item/)
  await expect(pastedItems.nth(2).locator('.note-text')).toHaveText('First check')
  await expect(pastedItems.nth(3).locator('.note-text')).toHaveText('Second check')
  await expect(pastedItems.nth(2).getByRole('checkbox')).toBeChecked()
  await expect(pastedItems.nth(3).getByRole('checkbox')).not.toBeChecked()

  const fourthEditor = pastedItems.nth(3).locator('.note-text')
  await placeCaretAtEnd(fourthEditor)
  await pressNoteKey(fourthEditor, 'Enter')
  const htmlDestination = page.locator('.note-text').nth(4)
  await htmlDestination.evaluate((element, copied) => {
    element.closest<HTMLElement>('[data-rich-text-input]')?.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', copied?.plainText ?? '')
    clipboardData.setData('text/html', copied?.html ?? '')
    element.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }))
  }, clipboard)

  await expect(pastedItems).toHaveCount(6)
  await expect(pastedItems.nth(4).locator('.note-text')).toHaveText('First check')
  await expect(pastedItems.nth(5).locator('.note-text')).toHaveText('Second check')
  await expect(pastedItems.nth(4).getByRole('checkbox')).toBeChecked()
  await expect(pastedItems.nth(5).getByRole('checkbox')).not.toBeChecked()
})

test('Shift+Tab turns every top-level list type into a paragraph and preserves its caret', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop list keyboard behavior is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  const listTypes = [
    { button: 'Bulleted list', rowClass: /note-bullet/ },
    { button: 'Numbered list', rowClass: /note-numbered/ },
    { button: 'Checklist', rowClass: /note-list-item/ },
  ]

  for (const [index, listType] of listTypes.entries()) {
    const editor = page.locator('.note-text').nth(index)
    const item = page.locator('.note-item').nth(index)
    await toolbar.getByRole('button', { name: listType.button }).click()
    await editor.fill(`Keep ${listType.button}`)
    await placeCaretAtOffset(editor, 4)
    await expect(item).toHaveClass(listType.rowClass)
    await pressNoteKey(editor, 'Shift+Tab')

    await expect(item).not.toHaveClass(/note-list-item/)
    await expectCaretIn(editor)
    await expect.poll(() => noteSelectionEndpoints(page)).toEqual({
      anchor: { text: `Keep ${listType.button}`, offset: 4 },
      focus: { text: `Keep ${listType.button}`, offset: 4 },
    })

    if (index < listTypes.length - 1) {
      await placeCaretAtEnd(editor)
      await pressNoteKey(editor, 'Enter')
    }
  }

  const finalEditor = page.locator('.note-text').last()
  const finalItem = page.locator('.note-item').last()
  await toolbar.getByRole('button', { name: 'Checklist' }).click()
  await finalEditor.fill('')
  await finalItem.getByRole('checkbox').focus()
  await pressNoteKey(finalItem.getByRole('checkbox'), 'Shift+Tab')
  await expect(finalItem).not.toHaveClass(/note-list-item/)
  await expectCaretIn(finalEditor)
  await expect.poll(() => noteSelectionEndpoints(page)).toEqual({
    anchor: { text: '', offset: 0 },
    focus: { text: '', offset: 0 },
  })
})

// Each list kind is its own browser journey and retains its own timeout.
for (const listType of ['Bulleted list', 'Numbered list', 'Checklist'] as const) {
  test(`note list types support arbitrary nested indentation (${listType})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'desktop Tab indentation is covered here')
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openNotesView(page)
    await page.getByRole('button', { name: '+ New note' }).click()
    await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: listType }).click()

    const editors = page.locator('.note-text')
    for (let index = 0; index < 4; index += 1) {
      const editor = editors.nth(index)
      await editor.fill(`${listType} ${index}`)
      if (index < 3) {
        await placeCaretAtEnd(editor)
        await pressNoteKey(editor, 'Enter')
      }
    }

    for (let index = 1; index < 4; index += 1) {
      for (let depth = 0; depth < index; depth += 1) await pressNoteKey(editors.nth(index), 'Tab')
    }

    await expect(page.locator('.note-item')).toHaveCount(4)
    for (let depth = 0; depth < 4; depth += 1) {
      await expect(page.locator('.note-item').nth(depth)).toHaveAttribute('data-note-item-depth', String(depth))
    }
  })
}

test('note checklist children fold with the caret and Command-R', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop checklist indentation is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Checklist' }).click()

  const editors = page.locator('.note-text')
  for (const [index, text] of ['Parent', 'Child group', 'Grandchild', 'Direct child'].entries()) {
    const editor = editors.nth(index)
    await editor.fill(text)
    if (index < 3) {
      await placeCaretAtEnd(editor)
      await pressNoteKey(editor, 'Enter')
    }
  }
  await pressNoteKey(editors.nth(1), 'Tab')
  await pressNoteKey(editors.nth(2), 'Tab')
  await pressNoteKey(editors.nth(2), 'Tab')
  await pressNoteKey(editors.nth(3), 'Tab')

  const parent = page.locator('.note-item[aria-label="Note block: Parent"]')
  const toggle = parent.locator(':scope > .note-block > .note-collapse')
  const child = editors.nth(1)
  const grandchild = editors.nth(2)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await placeCaretAtEnd(child)
  await pressNoteKey(child, 'Meta+r')
  await expect(grandchild).toBeHidden()
  await expectCaretIn(child)
  await pressNoteKey(child, 'Meta+ArrowDown')
  await expectCaretIn(editors.nth(3))
  await pressNoteKey(editors.nth(3), 'Meta+ArrowUp')
  await expectCaretIn(child)
  await pressNoteKey(child, 'Meta+r')
  await expect(grandchild).toBeVisible()
  await pressNoteKey(editors.nth(3), 'Meta+r')
  await expect(child).toBeHidden()
  await expectCaretIn(editors.nth(0))
  await toggle.click()
  await expect(child).toBeVisible()
  await toggle.click()
  await expect(child).toBeHidden()
  await parent.locator(':scope > .note-block > .note-check').check()
  await page.reload()
  await openNotesView(page)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(child).toBeVisible()
  await expect(grandchild).toBeVisible()
  await expect(parent.locator('.note-check')).toHaveCount(4)
  await expect(parent.locator('.note-check:checked')).toHaveCount(4)
})

test('note checklist state cascades through descendants and reconciles ancestors', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop checklist indentation is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Checklist' }).click()

  const editors = page.locator('.note-text')
  for (const [index, text] of ['Parent', 'Child group', 'Grandchild', 'Direct child'].entries()) {
    const editor = editors.nth(index)
    await editor.fill(text)
    if (index < 3) {
      await placeCaretAtEnd(editor)
      await pressNoteKey(editor, 'Enter')
    }
  }
  await pressNoteKey(editors.nth(1), 'Tab')
  await pressNoteKey(editors.nth(2), 'Tab')
  await pressNoteKey(editors.nth(2), 'Tab')
  await pressNoteKey(editors.nth(3), 'Tab')

  const checkbox = (text: string) => page.locator(
    `.note-item[aria-label="Note block: ${text}"] > .note-block > .note-check`,
  )
  await checkbox('Parent').check()
  for (const text of ['Parent', 'Child group', 'Grandchild', 'Direct child']) {
    await expect(checkbox(text)).toBeChecked()
  }

  await checkbox('Child group').uncheck()
  await expect(checkbox('Parent')).not.toBeChecked()
  await expect(checkbox('Child group')).not.toBeChecked()
  await expect(checkbox('Grandchild')).not.toBeChecked()
  await expect(checkbox('Direct child')).toBeChecked()

  await checkbox('Grandchild').check()
  await expect(checkbox('Child group')).toBeChecked()
  await expect(checkbox('Parent')).toBeChecked()

  await checkbox('Grandchild').uncheck()
  await expect(checkbox('Child group')).not.toBeChecked()
  await expect(checkbox('Parent')).not.toBeChecked()
})

test('selected note checkboxes toggle together without losing selection and Backspace deletes them', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop multi-block keyboard selection is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Checklist' }).click()

  const editors = page.locator('.note-text')
  for (const [index, text] of ['Alpha', 'Beta', 'Gamma'].entries()) {
    const editor = editors.nth(index)
    await editor.fill(text)
    if (index < 2) {
      await placeCaretAtEnd(editor)
      await pressNoteKey(editor, 'Enter')
    }
  }
  await pressNoteKey(editors.last(), 'Meta+A')
  await pressNoteKey(editors.last(), 'Meta+A')
  await expect(page.locator('.note-multi-selected')).toHaveCount(3)

  const checkboxes = page.locator('.note-check')
  await checkboxes.first().check()
  for (let index = 0; index < 3; index += 1) await expect(checkboxes.nth(index)).toBeChecked()
  await expect(page.locator('.note-multi-selected')).toHaveCount(3)

  await checkboxes.nth(1).uncheck()
  for (let index = 0; index < 3; index += 1) await expect(checkboxes.nth(index)).not.toBeChecked()
  await expect(page.locator('.note-multi-selected')).toHaveCount(3)

  await page.keyboard.press('Backspace')
  await expect(page.locator('.note-item')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Start writing…' })).toBeVisible()

  await page.keyboard.press('Meta+Z')
  await expect(page.locator('.note-item')).toHaveCount(3)
})

test('notes support a seamless editor, natural formatting, persistence, search, and app links', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Project Brain')

  const firstBlock = page.locator('.note-text').first()
  await firstBlock.fill('/h1')
  await expect(page.getByRole('listbox', { name: 'Note styles' })).toBeVisible()
  await pressNoteKey(firstBlock, 'Enter')
  await firstBlock.fill('Reference material')
  await expect(page.locator('.note-item').first()).toHaveClass(/note-heading/)

  await placeCaretAtEnd(firstBlock)
  await pressNoteKey(firstBlock, 'Enter')
  let noteBlocks = page.locator('.note-text')
  await expect(noteBlocks).toHaveCount(2)
  const bodyBlock = noteBlocks.nth(1)
  await bodyBlock.fill('Formatted ideas feel like one document')
  await pressNoteKey(bodyBlock, 'Meta+A')
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toContain('Formatted ideas')
  await page.getByRole('toolbar', { name: 'Note formatting' }).getByRole('button', { name: 'Bold' }).click()
  await expect(bodyBlock.locator('b, strong')).toContainText('Formatted ideas')

  await placeCaretAtEnd(bodyBlock)
  await pressNoteKey(bodyBlock, 'Enter')
  noteBlocks = page.locator('.note-text')
  await expect(noteBlocks).toHaveCount(3)
  const checklistBlock = noteBlocks.nth(2)
  await typeNoteText(checklistBlock, '[] ')
  await typeNoteText(checklistBlock, 'Ship the notes feature')
  await page.getByLabel('Mark checked').check()
  await expect(page.locator('.note-done')).toContainText('Ship the notes feature')

  await placeCaretAtEnd(checklistBlock)
  await pressNoteKey(checklistBlock, 'Enter')
  noteBlocks = page.locator('.note-text')
  await expect(noteBlocks).toHaveCount(4)
  const emptyChecklist = page.locator('.note-item').filter({ has: page.getByLabel('Mark checked') })
  await expect(emptyChecklist).toHaveCount(1)
  const emptyChecklistId = await emptyChecklist.getAttribute('data-note-item-id')
  expect(emptyChecklistId).toBeTruthy()
  const emptyChecklistItem = page.locator(`[data-note-item-id="${emptyChecklistId}"]`)
  await pressNoteKey(emptyChecklistItem.locator('.note-text'), 'Enter')
  await expect(noteBlocks).toHaveCount(4)
  await expect(emptyChecklistItem).not.toHaveClass(/note-list-item/)
  await expectCaretIn(emptyChecklistItem.locator('.note-text'))
  await expect(page.locator('.note-text').nth(1)).toContainText('Formatted ideas')

  const noteDocument = page.locator('.note-document').first()
  const contextPosition = { x: 8, y: 8 }
  await settleContextMenuTarget(noteDocument, contextPosition)
  await noteDocument.click({ button: 'right', position: contextPosition })
  await page.getByRole('menuitem', { name: 'Copy link', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible()
  const noteLink = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return `balance://note/${state.notes[0].id}`
  })

  await openView(page, 'Lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByLabel('List name').fill('Reading')
  const templateText = page.locator('[data-list-template-text-input]').first()
  await templateText.fill('Open Project Brain')
  const pasteResult = await templateText.evaluate((element, link) => {
    element.closest<HTMLElement>('[data-rich-text-input]')?.focus()
    const selection = document.getSelection()
    const range = document.createRange()
    range.setStart(document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!, 5)
    range.setEnd(document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!, 18)
    selection?.removeAllRanges()
    selection?.addRange(range)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', link)
    const selectedText = selection?.toString()
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
    return { selectedText, html: element.innerHTML }
  }, noteLink)
  expect(pasteResult.selectedText).toBe('Project Brain')
  expect(pasteResult.html).toContain(`<a href="${noteLink}">Project Brain</a>`)
  await templateText.blur()
  const internalLink = templateText.getByRole('link', { name: 'Project Brain' })
  await expect(internalLink).toBeVisible()
  await expect(internalLink).toHaveAttribute('href', noteLink)
  await expect(templateText).toHaveText('Open Project Brain')
  await internalLink.click()
  await expect(page.getByLabel('Note title')).toHaveValue('Project Brain')
  await expect(page.locator('.note-text').nth(1)).toContainText('Formatted ideas')

  await page.reload()
  await openView(page, 'Notes')
  await expect(page.getByLabel('Note title')).toHaveValue('Project Brain')
  await expect(page.locator('.note-text').nth(1)).toContainText('Formatted ideas')
  await expect(page.locator('.note-done')).toContainText('Ship the notes feature')
  if (testInfo.project.name === 'desktop') {
    await page.screenshot({ path: testInfo.outputPath('notes-desktop.png'), fullPage: true })
  }

  await page.getByRole('button', { name: /Search/ }).click()
  await page.getByRole('searchbox', { name: 'Search everything' }).fill('Formatted ideas')
  const searchDialog = page.getByRole('dialog', { name: 'Search Balance' })
  await expect(searchDialog.getByRole('heading', { name: /Notes/ })).toBeVisible()
  await searchDialog.getByRole('button', { name: /Project Brain/ }).click()
  await expect(page.getByLabel('Note title')).toHaveValue('Project Brain')
})

test('note inline formatting shortcuts and toolbar buttons are true toggles', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const editor = page.locator('.note-text').first()
  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  const bold = toolbar.getByRole('button', { name: 'Bold' })
  const italic = toolbar.getByRole('button', { name: 'Italic' })
  const underline = toolbar.getByRole('button', { name: 'Underline' })
  await editor.fill('Toggle this text')
  await pressNoteKey(editor, 'Meta+A')

  await pressNoteKey(editor, 'Meta+I')
  const italicText = editor.locator('i, em')
  await expect(italicText).toHaveText('Toggle this text')
  await expect.poll(() => italicText.evaluate((element) => ({
    fontStyle: getComputedStyle(element).fontStyle,
    fontSynthesis: getComputedStyle(element).fontSynthesis,
  }))).toEqual({ fontStyle: 'italic', fontSynthesis: 'style' })
  await expect(italic).toHaveAttribute('aria-pressed', 'true')
  await pressNoteKey(editor, 'Meta+I')
  await expect(editor.locator('i, em')).toHaveCount(0)
  await expect(italic).toHaveAttribute('aria-pressed', 'false')

  await bold.click()
  await expect(editor.locator('b, strong')).toHaveText('Toggle this text')
  await expect(bold).toHaveAttribute('aria-pressed', 'true')
  await bold.click()
  await expect(editor.locator('b, strong')).toHaveCount(0)
  await expect(bold).toHaveAttribute('aria-pressed', 'false')
  await bold.click()
  await expect(editor.locator('b, strong')).toHaveCount(1)
  await expect(editor.locator('b b, b strong, strong b, strong strong')).toHaveCount(0)
  await expect(bold).toHaveAttribute('aria-pressed', 'true')

  await underline.click()
  await expect(editor.locator('u')).toHaveText('Toggle this text')
  await expect(underline).toHaveAttribute('aria-pressed', 'true')

  const strikethrough = toolbar.getByRole('button', { name: 'Strikethrough' })
  await pressNoteKey(editor, 'Meta+Shift+S')
  await expect(editor.locator('s')).toHaveText('Toggle this text')
  await expect(strikethrough).toHaveAttribute('aria-pressed', 'true')
  await strikethrough.click()
  await expect(editor.locator('s')).toHaveCount(0)
  await expect(strikethrough).toHaveAttribute('aria-pressed', 'false')
})

test('note formatting toolbar stays visible in a wide centered workspace while scrolling', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop workspace geometry is covered here')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const editor = page.locator('.note-text').first()
  const workspace = page.locator('.workspace')
  const noteDocument = page.locator('.note-document')
  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  const formatHint = toolbar.locator('.note-format-hint')
  const slashKey = toolbar.locator('.note-format-hint kbd')
  const notesWorkspace = page.locator('.notes-workspace')
  await editor.fill(Array.from({ length: 80 }, (_, index) => `Long note line ${index + 1}`).join('\n'))
  await page.getByLabel('Note title').fill('Pinned title')
  await expect(notesWorkspace).toHaveCSS('zoom', '1')
  await expect(formatHint).toHaveCSS('display', 'flex')
  await expect(formatHint).toHaveCSS('align-items', 'center')
  await expect(slashKey).toHaveCSS('display', 'grid')
  await expect(slashKey).toHaveCSS('place-items', 'center')
  const hintAlignment = await slashKey.evaluate((element) => {
    const keyBounds = element.getBoundingClientRect()
    const hintBounds = element.parentElement?.getBoundingClientRect()
    return hintBounds
      ? { keyCenter: keyBounds.top + keyBounds.height / 2, hintCenter: hintBounds.top + hintBounds.height / 2 }
      : null
  })
  expect(hintAlignment).not.toBeNull()
  expect(Math.abs((hintAlignment?.keyCenter ?? 0) - (hintAlignment?.hintCenter ?? 0))).toBeLessThan(1)
  const workspaceGeometry = await page.evaluate(() => {
    const workspaceBounds = document.querySelector('.workspace')?.getBoundingClientRect()
    const notesBounds = document.querySelector('.notes-workspace')?.getBoundingClientRect()
    return workspaceBounds && notesBounds
      ? {
          widthRatio: notesBounds.width / workspaceBounds.width,
          leftGap: notesBounds.left - workspaceBounds.left,
          rightGap: workspaceBounds.right - notesBounds.right,
        }
      : null
  })
  expect(workspaceGeometry).not.toBeNull()
  expect(workspaceGeometry?.widthRatio).toBeGreaterThan(0.93)
  expect(Math.abs((workspaceGeometry?.leftGap ?? 0) - (workspaceGeometry?.rightGap ?? 0))).toBeLessThan(1)
  await noteDocument.evaluate((element) => element.scrollTo({ top: element.scrollHeight / 2 }))

  await expect.poll(async () => {
    const workspaceBox = await noteDocument.boundingBox()
    const toolbarBox = await toolbar.boundingBox()
    if (!workspaceBox || !toolbarBox) return false
    const top = toolbarBox.y - workspaceBox.y
    return toolbarBox.y + toolbarBox.height > workspaceBox.y
      && toolbarBox.y < workspaceBox.y + workspaceBox.height
      && top >= 8
      && top <= 160
  }).toBe(true)

  // The title rows stay whole above the toolbar; IMAX lets them scroll away.
  const pinnedRows = () => noteDocument.evaluate((scroller) => {
    const pane = scroller.getBoundingClientRect()
    const toolbarTop = scroller.querySelector('.note-format-toolbar')!.getBoundingClientRect().top
    return ['.note-title', '.note-actions', '.note-word-count'].map((selector) => {
      const row = scroller.querySelector(selector)!.getBoundingClientRect()
      return row.top >= pane.top && row.bottom <= toolbarTop + 1
    })
  })
  await expect.poll(pinnedRows).toEqual([true, true, true])

  const stickyOffsets = await noteDocument.evaluate((scroller) => {
    const toolbarElement = scroller.querySelector<HTMLElement>('.note-format-toolbar')
    if (!toolbarElement) return []
    return [0.5, 0.75, 1].map((progress) => {
      scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * progress
      return toolbarElement.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    })
  })
  expect(stickyOffsets).toHaveLength(3)
  expect(Math.max(...stickyOffsets) - Math.min(...stickyOffsets)).toBeLessThanOrEqual(1)
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('notes-toolbar-sticky.png'), fullPage: false })

  await page.getByRole('button', { name: 'Enter IMAX mode' }).click()
  await noteDocument.evaluate((element) => element.scrollTo({ top: element.scrollHeight / 2 }))
  await expect(page.getByLabel('Note title')).not.toBeInViewport()
  await expect(toolbar).toBeInViewport()
})

for (const kind of ['Text', 'Heading']) {
  test(`typing in ${kind.toLowerCase()} hidden behind the note toolbar reveals the caret`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'the phone toolbar docks below the text')
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await openView(page, 'Notes')
    await page.getByRole('button', { name: '+ New note' }).click()

    const blocks = page.locator('.note-text')
    await blocks.first().fill('Before the target\n'.repeat(30))
    await placeCaretAtEnd(blocks.first())
    await pressNoteKey(blocks.first(), 'Enter')
    const target = blocks.nth(1)
    await target.fill('Keep this visible')
    await page.getByRole('button', { name: kind, exact: true }).click()
    await placeCaretAtEnd(target)
    await pressNoteKey(target, 'Enter')
    await blocks.nth(2).fill('After the target\n'.repeat(60))
    await placeCaretAtEnd(target)
    // Finish selection reconciliation before reproducing a manual scroll that
    // leaves the caret inside the scroller but covered by its sticky toolbar.
    await expectCaretIn(target)
    await page.waitForTimeout(100)
    await target.evaluate(element => {
      const noteDocument = element.closest<HTMLElement>('.note-document')!
      const scroller = ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)
        ? noteDocument : document.scrollingElement!
      const toolbar = noteDocument.querySelector('[data-note-editor-toolbar]')!
      scroller.scrollTop += element.getBoundingClientRect().top - toolbar.getBoundingClientRect().top - 12
    })
    const clearance = () => page.evaluate(() => {
      const range = document.getSelection()!.getRangeAt(0)
      return range.getBoundingClientRect().top
        - document.querySelector('[data-note-editor-toolbar]')!.getBoundingClientRect().bottom
    })
    expect(await clearance()).toBeLessThan(0)
    await page.keyboard.type('x')
    await expect(target).toHaveText('Keep this visiblex')
    await expect.poll(clearance).toBeGreaterThanOrEqual(4)
  })
}

test('note formatting toolbar uses a complete static pink stroke on Iridescent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop toolbar styling is covered here')
  await page.goto('/')
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('balance:deviceAppearance.v1', JSON.stringify({
      version: 1,
      themeId: 'iridescent',
      randomThemeStartDate: '',
      doneTintColor: '',
      checkboxColor: '',
    }))
  })
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  const toolbarStroke = await toolbar.evaluate((element) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--iridescent-border-pink)'
    document.body.append(probe)
    const styles = getComputedStyle(element)
    const afterStyles = getComputedStyle(element, '::after')
    const effectiveZoom = element.currentCSSZoom || 1
    const result = {
      borderColors: [styles.borderTopColor, styles.borderRightColor, styles.borderBottomColor, styles.borderLeftColor],
      visualBorderWidths: [styles.borderTopWidth, styles.borderRightWidth, styles.borderBottomWidth, styles.borderLeftWidth]
        .map((width) => Number.parseFloat(width) * effectiveZoom),
      expectedColor: getComputedStyle(probe).color,
      afterContent: afterStyles.content,
      afterAnimation: afterStyles.animationName,
    }
    probe.remove()
    return result
  })
  expect(new Set(toolbarStroke.borderColors)).toEqual(new Set([toolbarStroke.expectedColor]))
  for (const width of toolbarStroke.visualBorderWidths) expect(width).toBeCloseTo(1, 3)
  expect(toolbarStroke.afterContent).toBe('none')
  expect(toolbarStroke.afterAnimation).toBe('none')
  await page.screenshot({ path: testInfo.outputPath('notes-iridescent-toolbar.png'), fullPage: false })
})

for (const moveTiming of ['before layout finishes', 'after a frame is queued'] as const) {
  test(`moving away from the last note line ${moveTiming} preserves the newer scroll`, async ({ page }) => {
    await page.goto('/')
    await openNotesView(page)
    await page.getByRole('button', { name: '+ New note' }).click()
    const editor = page.locator('.note-text').first()
    await editor.fill(Array.from({ length: 100 }, (_, index) => `Keep this note line visible ${index + 1}`).join(' '))
    await placeCaretAtOffset(editor, 17)
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    // Bottom-following only applies to a note already resting at its bottom.
    await setNoteScrollTop(page, 1_000_000)
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))

    // Control the order of layout and scroll callbacks without changing the app.
    await page.evaluate(() => {
      const runtime = window as any
      const frames = new Map<number, FrameRequestCallback>()
      let nextId = 1_000_000
      runtime.noteFollowFrames = frames
      runtime.noteFollowOriginalRaf = window.requestAnimationFrame
      runtime.noteFollowOriginalCancel = window.cancelAnimationFrame
      window.requestAnimationFrame = (callback) => {
        frames.set(++nextId, callback)
        return nextId
      }
      window.cancelAnimationFrame = (id) => {
        if (!frames.delete(id)) runtime.noteFollowOriginalCancel(id)
      }
    })

    try {
      await editor.evaluate((element, moveBeforeLayout) => {
        const selectOffset = (offset: number) => {
          const range = document.createRange()
          range.setStart(document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!, offset)
          range.collapse(true)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          document.dispatchEvent(new Event('selectionchange'))
        }
        // Leave the bottom before any scroll event fires, as when the note
        // grows under a reader resting there, so the follow is queued.
        const noteDocument = document.querySelector<HTMLElement>('.note-document')
        const noteDocumentScrolls = noteDocument && ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)
        const scroller = noteDocumentScrolls ? noteDocument : document.scrollingElement
        if (scroller) scroller.scrollTop -= 120
        selectOffset(element.textContent!.length)
        if (moveBeforeLayout) selectOffset(17)
      }, moveTiming === 'before layout finishes')
      if (moveTiming === 'after a frame is queued') {
        await expect.poll(() => page.evaluate(() => (window as any).noteFollowFrames.size)).toBeGreaterThan(0)
        await placeCaretAtOffset(editor, 17)
        await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')))
      }
      const newerScroll = await setNoteScrollTop(page, 240)
      expect(newerScroll).toBeGreaterThan(0)
      await page.evaluate(() => {
        const frames: Map<number, FrameRequestCallback> = (window as any).noteFollowFrames
        for (const [id, callback] of [...frames]) {
          frames.delete(id)
          callback(performance.now())
        }
      })
      await expect.poll(() => noteScrollTop(page)).toBe(newerScroll)
      await expect.poll(() => noteSelectionEndpoints(page)).toMatchObject({
        anchor: { offset: 17 },
        focus: { offset: 17 },
      })
    } finally {
      await page.evaluate(() => {
        const runtime = window as any
        window.requestAnimationFrame = runtime.noteFollowOriginalRaf
        window.cancelAnimationFrame = runtime.noteFollowOriginalCancel
        for (const callback of runtime.noteFollowFrames.values()) requestAnimationFrame(callback)
        runtime.noteFollowFrames.clear()
      })
    }
  })
}

test('Enter moves the caret into the newly created note line', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const firstEditor = page.locator('.note-text').first()
  const workspace = page.locator('.note-document')
  await firstEditor.fill(Array.from({ length: 80 }, (_, index) => `Enter focus line ${index + 1}`).join('\n'))
  await placeCaretAtEnd(firstEditor)
  await workspace.evaluate((element) => element.scrollTo({ top: 0 }))
  await pressNoteKey(firstEditor, 'Enter')
  await expect(page.locator('.note-text')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll<HTMLElement>('.note-text'))
    const selection = document.getSelection()
    const focus = document.getSelection()?.focusNode
    const activeIndex = inputs.findIndex(input => !!focus && input.contains(focus))
    const activeInput = inputs[activeIndex]
    if (!activeInput || !selection?.isCollapsed || !selection.focusNode || !activeInput.contains(selection.focusNode)) {
      return null
    }
    const before = document.createRange()
    before.selectNodeContents(activeInput)
    before.setEnd(selection.focusNode, selection.focusOffset)
    return { activeIndex, caretOffset: before.toString().length }
  })).toEqual({ activeIndex: 1, caretOffset: 0 })
  await expect.poll(() => workspace.evaluate(
    (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
  )).toBeLessThanOrEqual(4)
})

test('notes save adjustable breathing room and follow the final caret to the bottom', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop scroll behavior is covered here')
  // This long walkthrough can outlast the default budget on a cold WebKit start.
  test.slow()
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const editor = page.locator('.note-text').first()
  const workspace = page.locator('.note-document')
  const spacingSlider = page.getByLabel('Bottom writing space')
  await editor.fill(Array.from({ length: 80 }, (_, index) => `Long note line ${index + 1}`).join('\n'))

  await expect(spacingSlider).toHaveAttribute('min', '0')
  await expect(spacingSlider).toHaveAttribute('max', '100')
  await expect(spacingSlider).toHaveValue('60')
  await expect(spacingSlider).toHaveAttribute('aria-valuetext', '31.2% of note area')

  const writingSpace = await page.locator('.note-scroll-space').evaluate((element) => {
    const spacer = element.getBoundingClientRect()
    const scroller = element.closest<HTMLElement>('.note-document')
    return {
      height: spacer.height,
      scrollerHeight: scroller?.getBoundingClientRect().height ?? 0,
      insideNoteDocument: Boolean(element.closest('.note-document')),
    }
  })
  expect(writingSpace.insideNoteDocument).toBe(true)
  expect(writingSpace.height / writingSpace.scrollerHeight).toBeGreaterThan(0.3)
  expect(writingSpace.height / writingSpace.scrollerHeight).toBeLessThan(0.32)

  const spacingControl = page.locator('.note-scroll-space-control')
  // A pending follow-the-bottom frame or the layout settling can undo one scroll.
  const scrollToEnd = (end: 'top' | 'bottom') => expect(async () => {
    await workspace.evaluate((element, end) => element.scrollTo({ top: end === 'top' ? 0 : element.scrollHeight }), end)
    await expect(spacingControl).toHaveCSS('opacity', end === 'top' ? '0' : '1', { timeout: 1000 })
  }).toPass()
  await scrollToEnd('top')
  await expect(spacingControl).toHaveCSS('visibility', 'hidden')
  await expect(spacingControl).toHaveCSS('transition-property', /opacity.*visibility/)

  await scrollToEnd('bottom')
  await expect(spacingControl).toHaveCSS('visibility', 'visible')

  await workspace.evaluate((element) => element.scrollTo({ top: element.scrollTop - 20 }))
  await expect(spacingControl).toHaveCSS('opacity', '0')
  await expect(spacingControl).toHaveCSS('visibility', 'hidden')

  await scrollToEnd('bottom')
  await spacingSlider.fill('0')
  const minimumSpace = await page.locator('.note-scroll-space').evaluate((element) => ({
    spacerHeight: element.getBoundingClientRect().height,
    controlHeight: element.querySelector('label')?.getBoundingClientRect().height ?? Number.POSITIVE_INFINITY,
  }))
  expect(minimumSpace.spacerHeight).toBeGreaterThanOrEqual(minimumSpace.controlHeight + 8)

  const startGeometry = await page.evaluate(() => {
    const track = document.querySelector('.note-scroll-space-track')?.getBoundingClientRect()
    const fill = document.querySelector('.note-scroll-space-fill')?.getBoundingClientRect()
    const thumb = document.querySelector('.note-scroll-space-thumb')?.getBoundingClientRect()
    const control = document.querySelector('.note-scroll-space-control')?.getBoundingClientRect()
    return track && fill && thumb && control
      ? {
          trackLeft: track.left,
          thumbCenter: thumb.left + thumb.width / 2,
          thumbLeft: thumb.left,
          controlLeft: control.left,
          fillLeft: fill.left,
          fillWidth: fill.width,
        }
      : null
  })
  expect(startGeometry).not.toBeNull()
  expect(startGeometry?.thumbCenter).toBeCloseTo(startGeometry?.trackLeft ?? 0, 0)
  expect(startGeometry?.fillLeft).toBeCloseTo(startGeometry?.trackLeft ?? 0, 0)
  expect(startGeometry?.fillWidth).toBeCloseTo(0, 0)
  expect(startGeometry?.thumbLeft).toBeGreaterThanOrEqual(startGeometry?.controlLeft ?? Number.POSITIVE_INFINITY)

  const fixedControlBottom = await page.locator('.note-scroll-space-control').evaluate((element) => element.getBoundingClientRect().bottom)
  await spacingSlider.evaluate((element) => {
    const input = element as HTMLInputElement
    input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }))
    input.value = '100'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
  await expect(spacingSlider).toHaveValue('100')
  await expect(spacingControl).toHaveClass(/visible/)
  await expect(spacingControl).toHaveCSS('opacity', '1')
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })))
  await expect.poll(() => workspace.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(4)
  await expect.poll(() => page.locator('.note-scroll-space-control').evaluate((element, expectedBottom) => (
    Math.abs(element.getBoundingClientRect().bottom - expectedBottom)
  ), fixedControlBottom)).toBeLessThanOrEqual(1)
  const endGeometry = await page.evaluate(() => {
    const track = document.querySelector('.note-scroll-space-track')?.getBoundingClientRect()
    const fill = document.querySelector('.note-scroll-space-fill')?.getBoundingClientRect()
    const thumb = document.querySelector('.note-scroll-space-thumb')?.getBoundingClientRect()
    return track && fill && thumb
      ? { trackRight: track.right, trackWidth: track.width, thumbCenter: thumb.left + thumb.width / 2, fillWidth: fill.width }
      : null
  })
  expect(endGeometry).not.toBeNull()
  expect(endGeometry?.thumbCenter).toBeCloseTo(endGeometry?.trackRight ?? 0, 0)
  expect(endGeometry?.fillWidth).toBeCloseTo(endGeometry?.trackWidth ?? 0, 0)
  const pillGeometry = await page.evaluate(() => {
    const control = document.querySelector('.note-scroll-space-control')?.getBoundingClientRect()
    const thumb = document.querySelector('.note-scroll-space-thumb')?.getBoundingClientRect()
    return control && thumb
      ? {
          controlLeft: control.left,
          controlRight: control.right,
          controlWidth: control.width,
          thumbLeft: thumb.left,
          thumbRight: thumb.right,
        }
      : null
  })
  expect(pillGeometry).not.toBeNull()
  expect(pillGeometry?.controlWidth).toBeGreaterThan(330)
  expect(pillGeometry?.thumbLeft).toBeGreaterThanOrEqual(pillGeometry?.controlLeft ?? Number.POSITIVE_INFINITY)
  expect(pillGeometry?.thumbRight).toBeLessThanOrEqual(pillGeometry?.controlRight ?? Number.NEGATIVE_INFINITY)
  await page.screenshot({ path: testInfo.outputPath('note-spacing-slider-at-bottom.png'), fullPage: false })
  // At the maximum, about two lines stay readable below the sticky toolbar.
  const visibleLinesAtMaximum = () => editor.evaluate((element) => {
    const toolbar = document.querySelector('.note-format-toolbar')!.getBoundingClientRect()
    const content = document.createRange()
    content.selectNodeContents(element)
    const lines = Array.from(content.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
    const lastLine = lines.reduce((last, rect) => (rect.bottom > last.bottom ? rect : last))
    return (lastLine.bottom - toolbar.bottom) / lastLine.height
  })
  await expect.poll(visibleLinesAtMaximum).toBeGreaterThan(1.5)
  await expect.poll(visibleLinesAtMaximum).toBeLessThan(3)
  // The maximum follows the window size rather than a fixed share.
  await page.setViewportSize({ width: 1280, height: 1100 })
  // The space regrows for the taller window after the resize settles, which can
  // leave an earlier scroll short of the new bottom, so scroll again until it holds.
  await expect(async () => {
    await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    expect(await visibleLinesAtMaximum()).toBeGreaterThan(1.5)
  }).toPass()
  await expect.poll(visibleLinesAtMaximum).toBeLessThan(3)

  await spacingSlider.fill('40')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance:noteScrollSpacePercent'))).toBe('40')
  await page.reload()
  await openView(page, 'Notes')
  await expect(page.getByLabel('Bottom writing space')).toHaveValue('40')

  await scrollToEnd('bottom')
  await expect(spacingControl).toHaveCSS('visibility', 'visible')
  await placeCaretAtEnd(editor)
  await pressNoteKey(editor, 'Enter')
  await expect(page.locator('.note-text')).toHaveCount(2)
  await expect.poll(() => workspace.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(4)

  const secondEditor = page.locator('.note-text').nth(1)
  await typeNoteText(secondEditor, 'Still following the bottom')
  await expect.poll(() => workspace.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(4)
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))

  const scrolledUpPosition = await workspace.evaluate((element) => {
    element.scrollTop = Math.max(0, element.scrollTop - 160)
    return element.scrollTop
  })
  // scrollTop changes synchronously; its scroll event is delivered later.
  // Wait until the app observes that the reader has left the bottom.
  await expect(spacingControl).toHaveCSS('visibility', 'hidden')
  await secondEditor.evaluate((element) => {
    element.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
  })
  await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBeCloseTo(scrolledUpPosition, 0)

  // Placing the caret on the final line and typing there while scrolled up
  // leaves the scroll position alone.
  await placeCaretAtEnd(secondEditor)
  await page.keyboard.type(' more')
  await expect(secondEditor).toContainText('Still following the bottom more')
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  expect(await workspace.evaluate((element) => element.scrollTop)).toBeCloseTo(scrolledUpPosition, 0)
})

test('a note left at its bottom reopens there after a reload', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.locator('.note-text').first().fill(Array.from({ length: 80 }, (_, index) => `Long note line ${index + 1}`).join('\n'))

  const distanceFromBottom = () => page.evaluate(() => {
    const noteDocument = document.querySelector<HTMLElement>('.note-document')
    const noteDocumentScrolls = noteDocument && ['auto', 'scroll'].includes(getComputedStyle(noteDocument).overflowY)
    const scroller = noteDocumentScrolls ? noteDocument : document.scrollingElement
    return scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : -1
  })
  const reopen = async () => {
    await page.reload()
    await openNotesView(page)
    await expect(page.locator('.note-text').first()).toContainText('Long note line 80')
  }

  await expect(async () => {
    await setNoteScrollTop(page, 1_000_000)
    expect(await distanceFromBottom()).toBeLessThanOrEqual(4)
  }).toPass()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance.notesLeftAtBottom'))).toContain('"')
  await reopen()
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(4)
  expect(await noteScrollTop(page)).toBeGreaterThan(0)

  await setNoteScrollTop(page, 0)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('balance.notesLeftAtBottom'))).toBe('[]')
  await reopen()
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  expect(await noteScrollTop(page)).toBe(0)
})

test('notes layout remains usable on mobile', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Pocket note')
  await page.locator('.note-text').first().fill(
    Array.from({ length: 80 }, (_, index) => `Mobile note line ${index + 1}`).join('\n'),
  )

  const viewport = page.viewportSize()
  const noteDocument = page.locator('.note-document')
  const documentBox = await noteDocument.boundingBox()
  const documentZoom = await noteDocument.evaluate((element) => element.currentCSSZoom)
  expect(documentBox?.x).toBeGreaterThanOrEqual(0)
  expect((documentBox?.x ?? 0) + (documentBox?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0)
  expect(documentBox?.width ?? 0).toBeGreaterThan((viewport?.width ?? 0) - 30 * documentZoom)
  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })
  const mobileHeader = page.locator('.mobile-app-header')
  const listButton = page.locator('.notes-drawer-toggle')
  await page.locator('.lexical-note-editor').evaluate((element) => (element as HTMLElement).blur())
  await expect(toolbar).toBeHidden()
  // The note list stays reachable from anywhere in a long note.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2))
  await expect.poll(async () => {
    const headerBox = await mobileHeader.boundingBox()
    const buttonBox = await listButton.boundingBox()
    return Boolean(headerBox && buttonBox && buttonBox.y >= headerBox.y + headerBox.height - 1
      && buttonBox.y < headerBox.y + headerBox.height + 20)
  }).toBe(true)
  await openNoteList(page)
  await expect(page.locator('.note-card').first()).toBeInViewport()
  await closeNoteList(page)
  await expect(page.locator('.note-scroll-space-control')).toHaveCSS('display', 'none')
  await page.screenshot({ path: testInfo.outputPath('notes-mobile-toolbar.png'), fullPage: false })
  await page.screenshot({ path: testInfo.outputPath('notes-mobile.png'), fullPage: true })

  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('complementary', { name: 'Primary navigation drawer' })
    .getByRole('button', { name: 'Today', exact: true })
    .click()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
})

test('an empty note always has a place to start typing', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Blank body')

  const onlyLine = page.locator('.note-text')
  await onlyLine.fill('Temporary text')
  await placeCaretAtEnd(onlyLine)
  await pressNoteKey(onlyLine, 'Meta+Backspace')
  await expect(onlyLine).toHaveCount(1)
  await expect(onlyLine).toHaveText('')
  await expectCaretIn(onlyLine)

  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) || '{}')
    state.notes[0].items = []
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await openView(page, 'Notes')

  const emptySurface = page.getByRole('button', { name: 'Start writing…' })
  await expect(emptySurface).toBeVisible()
  await emptySurface.click()
  await expect(page.locator('.note-text')).toHaveCount(1)
  await expectCaretIn(page.locator('.note-text'))
  await typeNoteText(page.locator('.note-text'), 'The first line')
  await expect(page.locator('.note-text')).toHaveText('The first line')
})

test('note editing keeps its caret through window blur and refocus', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()

  const noteText = page.locator('.note-text').first()
  await noteText.fill('Draft note')
  await placeCaretAtOffset(noteText, 5)
  await typeNoteText(noteText, 'x')
  await expect(noteText).toHaveText('Draftx note')
  await page.locator('[data-note-text-input]').evaluate(root => {
    root.blur()
    window.dispatchEvent(new FocusEvent('blur'))
  })
  await page.locator('[data-note-text-input]').evaluate(root => {
    root.focus()
    window.dispatchEvent(new FocusEvent('focus'))
  })
  await expect.poll(() => noteSelectionEndpoints(page)).toMatchObject({
    anchor: { offset: 6 }, focus: { offset: 6 },
  })
  await typeNoteText(noteText, 'y')
  await expect(noteText).toHaveText('Draftxy note')
})

test('the note bottom holds still and scrolls freely at high writing-space settings', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'the writing-space slider is desktop only')
  // Thirteen settings, each sampled over twenty frames, outlast the default budget in WebKit.
  test.slow()
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  const workspace = page.locator('.note-document')
  await page.locator('.note-text').first().fill(Array.from({ length: 80 }, (_, index) => `Long note line ${index + 1}`).join('\n'))
  const box = await workspace.boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)

  // Subpixel rounding differs per slider value, so sweep a spread of them.
  for (let percent = 64; percent <= 100; percent += 3) {
    await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    await page.getByLabel('Bottom writing space').fill(String(percent))
    await workspace.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    const spaceHeights = await page.locator('.note-scroll-space').evaluate((element) => new Promise<number[]>((resolve) => {
      const heights: number[] = []
      const sample = () => {
        heights.push(element.getBoundingClientRect().height)
        if (heights.length < 20) requestAnimationFrame(sample)
        else resolve(heights.slice(5))
      }
      requestAnimationFrame(sample)
    }))
    expect(new Set(spaceHeights).size, `space height at ${percent}%`).toBe(1)

    await page.mouse.wheel(0, -150)
    await expect.poll(
      () => workspace.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop),
      { message: `scrolling up from the bottom at ${percent}%` },
    ).toBeGreaterThan(100)
  }
})

test('notes restores its caret and scroll position after visiting another page', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const noteText = page.locator('.note-text').first()
  const content = Array.from({ length: 100 }, (_, index) => `Return to this exact note line ${index + 1}`).join(' ')
  await noteText.fill(content)
  await placeCaretAtOffset(noteText, 17)
  await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')))
  const savedScrollTop = await setNoteScrollTop(page, 240)
  expect(savedScrollTop).toBeGreaterThan(0)
  await expect.poll(() => noteSelectionEndpoints(page)).toMatchObject({
    anchor: { offset: 17 },
    focus: { offset: 17 },
  })

  await openPrimaryView(page, 'Days')
  await expect(page.getByRole('heading', { name: 'Days' })).toBeVisible()
  await openNotesView(page)

  if (testInfo.project.name === 'mobile') {
    // Focusing the note would raise the keyboard over text opened to read.
    await expect(page.locator('.lexical-note-editor')).not.toBeFocused()
  } else {
    await expectCaretIn(noteText)
    await expect.poll(() => noteSelectionEndpoints(page)).toMatchObject({
      anchor: { offset: 17 },
      focus: { offset: 17 },
    })
  }
  await expect.poll(() => noteScrollTop(page)).toBe(savedScrollTop)
})

test('binning a note happens immediately and remains undoable', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Temporary note')

  await page.locator('.note-actions').getByRole('button', { name: 'Bin it', exact: true }).click()
  await expect(page.getByLabel('Note title')).toHaveCount(0)
  await expect(page.locator('.notes-page-actions').getByRole('button', { name: 'View Bin', exact: true, includeHidden: true })).toHaveAttribute('aria-pressed', 'false')

  await page.keyboard.press('Meta+Z')
  await expect(page.getByLabel('Note title')).toHaveValue('Temporary note')
})

test('Bin keeps notes read-only, restores them, and supports immediate deletion', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Recoverable thought')
  await page.locator('.lexical-note-editor .note-text').first().fill('Worth keeping after all')

  await page.locator('.note-actions').getByRole('button', { name: 'Bin it', exact: true }).click()
  await openNotesBin(page)

  await expect(page.getByRole('heading', { name: 'Recoverable thought' })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Permanently deleted in 30 days')
  await expect(page.locator('.note-readonly-blocks').getByText('Worth keeping after all')).toBeVisible()
  await expect(page.getByLabel('Note text')).toHaveCount(0)

  await page.getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByLabel('Note title')).toHaveValue('Recoverable thought')
  await expect(page.locator('.notes-page-actions').getByRole('button', { name: 'View Bin', exact: true, includeHidden: true })).toHaveAttribute('aria-pressed', 'false')

  await page.locator('.note-actions').getByRole('button', { name: 'Bin it', exact: true }).click()
  await openNotesBin(page)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete now' }).click()
  await expect(page.getByRole('heading', { name: 'Bin is empty' })).toBeVisible()
  await openNoteList(page)
  await expect(page.getByRole('button', { name: 'Back to Notes' })).toBeVisible()

  await page.keyboard.press('Meta+Z')
  await expect(page.getByRole('heading', { name: 'Recoverable thought' })).toBeVisible()
  await openNoteList(page)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Empty Bin' }).click()
  await expect(page.getByRole('heading', { name: 'Bin is empty' })).toBeVisible()
  await page.keyboard.press('Meta+Z')
  await expect(page.getByRole('heading', { name: 'Recoverable thought' })).toBeVisible()
})

test('notes expire from Bin after 30 days', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Old discarded note')

  await page.locator('.note-actions').getByRole('button', { name: 'Bin it', exact: true }).click()
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    state.notes[0].deletedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
    localStorage.setItem('balance.appState.v1', JSON.stringify(state))
  })
  await page.reload()
  await openNotesView(page)

  await expect(page.locator('.notes-page-actions').getByRole('button', { name: 'View Bin', exact: true, includeHidden: true })).toHaveAttribute('aria-pressed', 'false')
  await openNotesBin(page)
  await expect(page.getByRole('heading', { name: 'Bin is empty' })).toBeVisible()
})

test('mobile note formatting follows the keyboard viewport and preserves editing focus', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  const editor = page.locator('.note-text').first()
  await editor.fill('Keyboard formatting fixture '.repeat(60))
  await editor.evaluate(element => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!
    getSelection()!.setPosition(text, text.textContent!.length)
    document.dispatchEvent(new Event('selectionchange'))
  })
  // Finish the editor's selection and scroll restoration before simulating an IME.
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const toolbar = page.getByRole('toolbar', { name: 'Note formatting' })

  // Desktop automation has no IME; simulate both keyboard shrink and panning.
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => 350 })
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 120 })
    viewport.dispatchEvent(new Event('resize'))
    viewport.dispatchEvent(new Event('scroll'))
  })
  await expect(toolbar).toHaveCSS('position', 'fixed')
  await expect.poll(async () => {
    const box = await toolbar.boundingBox()
    return !!box && box.y >= 120 && box.y + box.height <= 470
  }).toBe(true)
  await expect.poll(() => editor.evaluate(() => {
    const selection = getSelection()!
    const range = document.createRange()
    range.setStart(selection.focusNode!, selection.focusOffset)
    range.collapse(true)
    const caret = range.getBoundingClientRect()
    const toolbar = document.querySelector('.note-format-toolbar')!.getBoundingClientRect()
    return caret.height > 0 && caret.top >= 136 && caret.bottom <= toolbar.top - 16
  })).toBe(true)
  await toolbar.getByRole('button', { name: 'Bold', exact: true }).tap()
  await expectCaretIn(editor)
  await pressNoteKey(editor, 'x')
  await expect(editor.locator('b, strong')).toHaveText('x')

  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 210 })
    viewport.dispatchEvent(new Event('scroll'))
  })
  await expect.poll(async () => {
    const box = await toolbar.boundingBox()
    return Math.round((box?.y ?? 0) + (box?.height ?? 0))
  }).toBe(560)

  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, 'height')
    Reflect.deleteProperty(viewport, 'offsetTop')
    viewport.dispatchEvent(new Event('resize'))
  })
  // Without a keyboard it rests on the bottom edge until the note loses focus.
  await expect.poll(async () => {
    const box = await toolbar.boundingBox()
    return Math.round((box?.y ?? 0) + (box?.height ?? 0))
  }).toBe(page.viewportSize()!.height)
  await editor.evaluate((element) => element.closest<HTMLElement>('[data-rich-text-input]')!.blur())
  await expect(toolbar).toBeHidden()
  await expect(page.locator('.note-document .note-format-toolbar')).toHaveCount(1)
})


test('quote blocks support Markdown, continuation, exit, clipboard, and persistence', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const editors = page.locator('.note-text')
  const rows = page.locator('.note-item')
  await typeNoteText(editors.first(), '> ')
  await expect(rows.first()).toHaveClass(/note-quote/)
  await expect(editors.first()).toBeEmpty()
  await expect(rows.first().locator('.note-block')).toHaveCSS('border-left-style', 'solid')
  await typeNoteText(editors.first(), 'A quoted passage')
  await pressNoteKey(editors.first(), 'Enter')
  await expect(editors).toHaveCount(2)
  await expect(rows.nth(1)).toHaveClass(/note-quote/)
  await pressNoteKey(editors.nth(1), 'Enter')
  await expect(editors).toHaveCount(2)
  await expect(rows.nth(1)).not.toHaveClass(/note-quote/)

  await editors.nth(1).fill('/quote')
  await pressNoteKey(editors.nth(1), 'Enter')
  await expect(rows.nth(1)).toHaveClass(/note-quote/)
  await pressNoteKey(editors.nth(1), 'Backspace')
  await expect(rows.nth(1)).not.toHaveClass(/note-quote/)
  await typeNoteText(editors.nth(1), 'A body paragraph')
  // Commit real editor input before the toolbar action and its undo/redo.
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.notes?.[0]?.items[1]?.text
  })).toBe('A body paragraph')
  await page.getByRole('button', { name: 'Quote', exact: true }).click()
  await expect(rows.nth(1)).toHaveClass(/note-quote/)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(rows.nth(1)).not.toHaveClass(/note-quote/)
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(rows.nth(1)).toHaveClass(/note-quote/)
  await expect(editors.nth(1)).toHaveText('A body paragraph')

  await editors.first().click()
  await pressNoteKey(editors.first(), 'ControlOrMeta+A')
  const copied = await copyNoteSelection(page)
  expect(copied?.plainText).toBe('> A quoted passage')
  expect(copied?.html).toBe('<blockquote>A quoted passage</blockquote>')
  await placeCaretAtEnd(editors.nth(1))
  await pressNoteKey(editors.nth(1), 'Enter')
  await expect(editors).toHaveCount(3)
  await editors.nth(2).evaluate((element, html) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/html', html)
    clipboardData.setData('text/plain', 'A quoted passage')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, copied!.html)
  await expect(rows.nth(2)).toHaveClass(/note-quote/)
  await expect(editors.nth(2)).toHaveText('A quoted passage')

  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.notes?.[0]?.items.map((item: { kind: string }) => item.kind)
  })).toEqual(['quote', 'quote', 'quote'])
  await page.reload()
  await openNotesView(page)
  await expect(page.locator('.note-quote')).toHaveCount(3)
  await expect(editors.first()).toHaveText('A quoted passage')
})

test('Enter right after a Shift-Enter line break replaces the break with a paragraph break', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()

  const editors = page.locator('.note-text')
  await editors.first().fill('Alpha')
  await placeCaretAtEnd(editors.first())
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Beta')

  await expect(editors).toHaveCount(2)
  await expect(editors.first().locator('br')).toHaveCount(0)
  await expect(editors.first()).toHaveText('Alpha')
  await expect(editors.nth(1)).toHaveText('Beta')
})


test('note writing space stays bounded when a desktop window becomes narrow', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'resizes a desktop window across the mobile breakpoint')
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto('/')
  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  const editor = page.locator('[data-note-text-input]')
  await typeNoteText(page.locator('.note-text').first(), '- First item')
  await page.setViewportSize({ width: 650, height: 820 })

  for (let index = 0; index < 35; index += 1) {
    await page.keyboard.press('Enter')
    await page.keyboard.insertText(`List item ${index + 1}`)
  }
  await expect(editor.locator('.note-item')).toHaveCount(36)
  const space = page.locator('.note-scroll-space')
  await expect.poll(() => space.evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(820)
  const narrowSpace = await space.evaluate(element => element.getBoundingClientRect().height)
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('Another item')
  }
  await expect.poll(() => space.evaluate(element => element.getBoundingClientRect().height)).toBeCloseTo(narrowSpace, 0)

  // Rebind in both directions, including a viewport resize while page scrolling.
  await page.setViewportSize({ width: 650, height: 600 })
  await expect.poll(() => space.evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(narrowSpace)
  await page.setViewportSize({ width: 1280, height: 820 })
  await expect.poll(() => space.evaluate(element => {
    const scroller = element.closest<HTMLElement>('.note-document')!
    return element.getBoundingClientRect().height / scroller.getBoundingClientRect().height
  })).toBeCloseTo(0.312, 2)
})

test('dragging a note from the list to a side opens it in a split view', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'touch has no drag and drop; split view is for wide screens')
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)

  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Alpha')
  await typeNoteText(page.locator('.note-text'), 'First body')
  await openNoteList(page)
  await page.locator('.note-new').click()
  await page.getByLabel('Note title').fill('Beta')
  await typeNoteText(page.locator('.note-text'), 'Second body')
  await expect.poll(() => storedNoteCount(page)).toBe(2)

  const split = page.locator('.notes-split')
  await openNoteList(page)
  const box = (await split.boundingBox())!
  await page.locator('.note-card').filter({ hasText: 'Alpha' }).dragTo(split, {
    targetPosition: { x: box.width * 0.85, y: box.height / 2 },
  })

  const panes = page.locator('.notes-split > .notes-workspace')
  await expect(panes).toHaveCount(2)
  const titles = page.locator('.notes-split > .notes-workspace .note-title')
  await expect(titles.nth(0)).toHaveValue('Beta')
  await expect(titles.nth(1)).toHaveValue('Alpha')
  const [left, right] = await Promise.all([panes.nth(0).boundingBox(), panes.nth(1).boundingBox()])
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x)
  await expect(page.locator('.notes-split-drop')).toHaveCount(0)

  // Both panes stay editable.
  await typeNoteText(panes.nth(1).locator('.note-text').first(), ' more')
  await expect(panes.nth(1).locator('.note-text').first()).toContainText('First body more')

  // Dropping Alpha on the left swaps the panes instead of opening it twice.
  await panes.nth(0).locator('.notes-drawer-toggle').hover()
  await expect(panes.nth(0).locator('.notes-sidebar')).toBeVisible()
  await panes.nth(0).locator('.note-card').filter({ hasText: 'Alpha' }).dragTo(split, {
    targetPosition: { x: box.width * 0.15, y: box.height / 2 },
  })
  await expect(titles.nth(0)).toHaveValue('Alpha')
  await expect(titles.nth(1)).toHaveValue('Beta')

  await panes.nth(1).getByRole('button', { name: 'Close pane' }).click()
  await expect(panes).toHaveCount(1)
  await expect(titles).toHaveValue('Alpha')
})

test('narrow split panes keep every note control and the text inside the pane', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'touch has no drag and drop; split view is for wide screens')
  await page.setViewportSize({ width: 900, height: 800 })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)

  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Alpha')
  await typeNoteText(page.locator('.note-text'), 'First body')
  await openNoteList(page)
  await page.locator('.note-new').click()
  await page.getByLabel('Note title').fill('Beta')
  await typeNoteText(page.locator('.note-text'), 'Second body')
  await expect.poll(() => storedNoteCount(page)).toBe(2)

  const split = page.locator('.notes-split')
  await openNoteList(page)
  const box = (await split.boundingBox())!
  await page.locator('.note-card').filter({ hasText: 'Alpha' }).dragTo(split, {
    targetPosition: { x: box.width * 0.85, y: box.height / 2 },
  })
  const panes = page.locator('.notes-split > .notes-workspace')
  await expect(panes).toHaveCount(2)

  await expect.poll(() => panes.evaluateAll((elements) => elements.flatMap((pane) => {
    const bounds = pane.getBoundingClientRect()
    return [...pane.querySelectorAll<HTMLElement>('.note-document-head button, .note-format-toolbar button, .note-text')]
      .filter((element) => element.getClientRects().length > 0)
      .filter((element) => {
        const rect = element.getBoundingClientRect()
        return rect.left < bounds.left - 1 || rect.right > bounds.right + 1
      })
      .map((element) => element.getAttribute('aria-label') ?? element.className)
  }))).toEqual([])
})

test('undo and redo in a long note bring back the changed text with the caret in it', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openNotesView(page)
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.getByLabel('Note title').fill('Long note')
  await page.locator('.note-text').first().fill('Line 1')
  await expect.poll(() => storedNoteCount(page)).toBe(1)
  await page.evaluate(() => {
    const key = 'balance.appState.v1'
    const state = JSON.parse(localStorage.getItem(key) || '{}')
    const template = state.notes[0].items[0]
    state.notes[0].items = Array.from({ length: 80 }, (_, index) => ({
      ...template, id: `note_item_long_${index}`, text: `Line ${index + 1}`, html: `Line ${index + 1}`, children: [],
    }))
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await openNotesView(page)

  const editors = page.locator('.note-text')
  const last = editors.last()
  await expect(editors).toHaveCount(80)
  await last.scrollIntoViewIfNeeded()
  await placeCaretAtEnd(last)
  await page.keyboard.type(' edited')
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.notes?.[0]?.items.at(-1)?.text
  })).toBe('Line 80 edited')

  const caretItem = () => page.evaluate(() =>
    document.getSelection()?.focusNode?.parentElement?.closest<HTMLElement>('[data-note-item-id]')?.dataset.noteItemId)

  // Undo after moving the caret to the top brings the change back into view.
  await editors.first().scrollIntoViewIfNeeded()
  await placeCaretAtEnd(editors.first())
  await expect(last).not.toBeInViewport()
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(last).toHaveText('Line 80')
  await expect(last).toBeInViewport()
  await expect.poll(caretItem).toBe('note_item_long_79')
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(last).toHaveText('Line 80 edited')
  await expect.poll(caretItem).toBe('note_item_long_79')

  // Undoing a new block at the bottom keeps the note there instead of jumping.
  await pressNoteKey(last, 'Enter')
  await expect(editors).toHaveCount(81)
  await page.keyboard.type('Brand new')
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('balance.appState.v1') || '{}')
    return state.notes?.[0]?.items.length
  })).toBe(81)
  for (let attempt = 0; attempt < 3 && await editors.count() > 80; attempt += 1) {
    await page.keyboard.press('ControlOrMeta+Z')
    await page.waitForTimeout(300)
  }
  await expect(editors).toHaveCount(80)
  await expect(last).toBeInViewport()
  await expect.poll(caretItem).toBe('note_item_long_79')
})

async function seedNotes(page: Page, notes: ReturnType<typeof createNote>[]) {
  const state = { ...createInitialState(), notes }
  await page.addInitScript((seed) => {
    if (!localStorage.getItem('balance.appState.v1')) localStorage.setItem('balance.appState.v1', JSON.stringify(seed))
  }, state)
  await page.goto('/')
  await openNotesView(page)
}

test('words on either side of a line break stay apart in the count, list and filter', async ({ page }) => {
  await seedNotes(page, [{ ...createNote('Broken lines'), items: [{ ...createNoteItem('call mombuy milk', 'paragraph'), html: 'call mom<br>buy milk' }] }])
  await expect(page.locator('.note-word-count')).toHaveText('4 words')
  await openNoteList(page)
  await expect(page.locator('.note-card span')).toHaveText(/call mom\s+buy milk/)
  await page.getByLabel('Filter notes').fill('mom buy')
  await expect(page.locator('.note-card')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('dialog', { name: 'Search Balance' })
  await search.getByRole('searchbox').fill('milk')
  await expect(search.locator('.search-preview')).toHaveText('call mom buy milk')
})

test('binning a note opens the next one in the list', async ({ page }) => {
  // Stored oldest first; the list shows the last edited first.
  const notes = ['Oldest', 'Middle', 'Newest'].map((title, index) => {
    const at = `2026-01-0${index + 1}T00:00:00.000Z`
    return { ...createNote(title), createdAt: at, updatedAt: at }
  })
  await seedNotes(page, notes)
  await openNoteList(page)
  await page.locator('.note-card').filter({ hasText: 'Middle' }).click()
  await page.locator('.note-actions').getByRole('button', { name: 'Bin it', exact: true }).click()
  await expect(page.getByLabel('Note title')).toHaveValue('Oldest')
})
