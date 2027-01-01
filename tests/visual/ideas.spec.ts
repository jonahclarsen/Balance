import { expect, test, type Page } from '@playwright/test'
import { generateDay, openView, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

test.use({ timezoneId: 'America/Vancouver' })

// 11 a.m. in Vancouver, well clear of the 5 a.m. day boundary.
const NOW = new Date('2026-10-08T18:00:00Z')

async function storeCall(page: Page, script: string) {
  return page.evaluate(async (body) => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    return new Function('plannerStore', body)(plannerStore)
  }, script)
}

async function groups(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let value: any
    plannerStore.subscribe((state: any) => { value = state })()
    return Object.fromEntries(value.ideaBuckets.map((group: any) => [group.kind, group.items.map((item: any) => item.text)]))
  })
}

async function open(page: Page) {
  await page.clock.install({ time: NOW })
  await page.goto('/')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
}

const card = (page: Page, kind: string) => page.locator(`.idea-group-card[data-idea-group="${kind}"]`)
const pane = (page: Page, kind: string) => page.locator(`.idea-group-pane[data-idea-pane="${kind}"]`)
const rows = (page: Page, kind: string) => pane(page, kind).locator('[data-plan-text-input]')
const selectedRows = (page: Page, kind: string) => pane(page, kind).locator('[data-plan-item-id].selected')
const sorter = (page: Page) => page.locator('.idea-sort[role="dialog"]')
// The sorter shows one card at a time; its progress bar counts the cards behind it.
async function expectIdea(page: Page, position: number, total: number) {
  const progress = sorter(page).getByRole('progressbar', { name: 'Ideas sorted' })
  await expect(progress).toHaveAttribute('aria-valuenow', String(position - 1))
  await expect(progress).toHaveAttribute('aria-valuemax', String(total))
  await expect(sorter(page).locator('.idea-sort-card')).toHaveCount(1)
}

test('group cards stay visible and each opens only its own ideas', async ({ page }, testInfo) => {
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic proposition')
    plannerStore.addIdea('Synthetic possible', 'possible')
    plannerStore.addIdea('Synthetic possible two', 'possible')
  `)
  await openView(page, 'Ideas')
  await expect(page.locator('.idea-group-card')).toHaveCount(5)
  await expect(card(page, 'proposition')).toHaveAttribute('aria-current', 'true')
  await expect(rows(page, 'proposition')).toHaveText(['Synthetic proposition'])
  await expect(card(page, 'possible').locator('.idea-group-count')).toHaveText('2')

  await card(page, 'possible').click()
  await expect(rows(page, 'possible')).toHaveText(['Synthetic possible', 'Synthetic possible two'])
  await expect(page.locator('.idea-group-pane [data-plan-text-input]')).toHaveCount(2)

  // Selection stays within the open group and is dropped on leaving it.
  if (testInfo.project.name !== 'mobile') {
    await pane(page, 'possible').getByRole('button', { name: 'Select item' }).first().click()
    await expect(selectedRows(page, 'possible')).toHaveCount(1)
    await card(page, 'genuine').click()
    await card(page, 'possible').click()
    await expect(selectedRows(page, 'possible')).toHaveCount(0)
  }

  // The open group survives leaving the page and reloading.
  await card(page, 'possible').click()
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await openView(page, 'Ideas')
  await expect(rows(page, 'possible')).toHaveCount(2)

  // Long pages keep the cards in reach.
  await storeCall(page, `for (let index = 0; index < 60; index += 1) plannerStore.addIdea('Synthetic filler ' + index, 'possible')`)
  // Rows still rendering can replace the last one mid-scroll.
  await expect(() => rows(page, 'possible').last().scrollIntoViewIfNeeded({ timeout: 1000 })).toPass()
  await expect(card(page, 'possible')).toBeInViewport()
})

test('links pasted into quick add are clickable, whatever their scheme', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    ;(window as any).openedURLs = []
    window.open = ((url: string) => { (window as any).openedURLs.push(String(url)); return null }) as typeof window.open
  })
  await page.getByRole('button', { name: 'Add idea', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'New idea' })
  await expect(input).toBeFocused()
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'See file:///tmp/synthetic.pdf, slack://channel?id=C1 and mailto:someone@example.com but not balance://nowhere.')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })

  await expect(input.locator('a')).toHaveText(['file:///tmp/synthetic.pdf', 'slack://channel?id=C1', 'mailto:someone@example.com'])
  await input.locator('a').first().click()
  await expect.poll(() => page.evaluate(() => (window as any).openedURLs)).toEqual(['file:///tmp/synthetic.pdf'])
})

test('an image pasted into quick add shows in the draft and saves without text', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Add idea', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'New idea' })
  await expect(input).toBeFocused()
  await input.evaluate(async (element) => {
    const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 60
    canvas.getContext('2d')!.fillRect(0, 0, 100, 60)
    const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([png], 'synthetic.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  const loaded = (image: HTMLImageElement) => image.complete && image.naturalWidth
  const draft = input.locator('img[data-balance-image]')
  await expect.poll(() => draft.evaluate(loaded)).toBe(100)

  // An unrelated change that updates the store's images keeps the draft's.
  await storeCall(page, `
    const id = 'a'.repeat(64)
    plannerStore.stageImage({ id, dataURL: 'data:image/png;base64,AAAA', width: 1, height: 1, bytes: 3 })
    plannerStore.addIdea('Synthetic other', 'possible', '<img data-balance-image="' + id + '" width="1" height="1">')
  `)
  await draft.dblclick()
  const viewer = page.getByRole('dialog', { name: 'Image viewer' })
  await expect.poll(() => viewer.getByAltText('Enlarged view').evaluate(loaded)).toBe(100)
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(input).toBeHidden()
  await page.reload()
  await openView(page, 'Ideas')
  await expect.poll(() => rows(page, 'proposition').locator('img[data-balance-image]').evaluate(loaded)).toBe(100)
})

test('quick-added ideas land in Proposition Party and move with timed unlocks', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)

  await page.keyboard.press('Alt+A')
  const input = page.getByRole('textbox', { name: 'New idea' })
  await expect(input).toBeFocused()
  await input.fill('Synthetic idea two')
  await input.press('Enter')
  await expect(input).toBeHidden()
  await page.getByRole('button', { name: 'Add idea', exact: true }).click()
  // The newest idea goes on top.
  await input.fill('Synthetic idea one')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  expect(await groups(page)).toEqual({ proposition: ['Synthetic idea one', 'Synthetic idea two'] })

  await openView(page, 'Ideas')
  await expect(rows(page, 'proposition')).toHaveText(['Synthetic idea one', 'Synthetic idea two'])
  await expect(pane(page, 'proposition').locator('.add-time')).toHaveCount(0)

  // A fresh selection ignores G until its delay passes; desktop shows no move buttons.
  await pane(page, 'proposition').getByRole('button', { name: 'Select item' }).first().click()
  await expect(selectedRows(page, 'proposition')).toHaveText([/Synthetic idea one/])
  await expect(page.getByRole('group', { name: 'Move idea to' })).toHaveCount(0)
  await page.keyboard.press('g')
  expect(await groups(page)).toEqual({ proposition: ['Synthetic idea one', 'Synthetic idea two'] })
  await page.clock.fastForward(3000)
  await page.keyboard.press('g')
  await expect(rows(page, 'proposition')).toHaveText(['Synthetic idea two'])
  await card(page, 'genuine').click()
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic idea one'])

  // Moves between the other groups are instant and undo restores them.
  await pane(page, 'genuine').getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('a')
  await expect(rows(page, 'genuine')).toHaveCount(0)
  await expect(card(page, 'afterlife').locator('.idea-group-count')).toHaveText('1')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic idea one'])

  // Rows edit like Today tasks and survive a reload.
  await rows(page, 'genuine').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' edited')
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await openView(page, 'Ideas')
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic idea one edited'])
})

test('Add item starts at the top of Proposition Party and the bottom of other groups', async ({ page }) => {
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic older')
    plannerStore.addIdea('Synthetic kept', 'genuine')
  `)

  await pane(page, 'proposition').getByRole('button', { name: '+ Add item' }).click()
  await expect(rows(page, 'proposition').first()).toBeFocused()
  await page.keyboard.type('Synthetic newest')
  await expect(rows(page, 'proposition')).toHaveText(['Synthetic newest', 'Synthetic older'])

  await card(page, 'genuine').click()
  await pane(page, 'genuine').getByRole('button', { name: '+ Add item' }).click()
  await expect(rows(page, 'genuine').last()).toBeFocused()
  await page.keyboard.type('Synthetic appended')
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic kept', 'Synthetic appended'])
})

test('long idea groups scroll below a pinned Add item, not the whole page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Phones keep page scrolling under the pinned card strip')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    for (let index = 0; index < 80; index += 1) plannerStore.addIdea('Synthetic idea ' + index, 'genuine')
  `)
  await card(page, 'genuine').click()

  const list = pane(page, 'genuine').locator('.idea-group-scroll')
  const add = pane(page, 'genuine').getByRole('button', { name: '+ Add item' })
  await expect.poll(() => list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  const addTop = (await add.boundingBox())!.y
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(rows(page, 'genuine').last()).toBeInViewport()
  expect((await add.boundingBox())!.y).toBe(addTop)
  expect(await page.locator('.workspace').evaluate((element) => element.scrollTop)).toBe(0)
})

test('Cmd+Shift+A selects the idea being edited', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic second')
    plannerStore.addIdea('Synthetic first')
  `)

  await rows(page, 'proposition').nth(1).click()
  await page.keyboard.press('Meta+Shift+A')
  await expect(pane(page, 'proposition').locator('[data-plan-item-id].selected')).toHaveText(/Synthetic second/)
  await expect(rows(page, 'proposition').nth(1)).not.toBeFocused()

  await page.keyboard.press('ArrowUp')
  await expect(pane(page, 'proposition').locator('[data-plan-item-id].selected')).toHaveText(/Synthetic first/)
})

test('nested ideas check off, select and leave editing like tasks on Today', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    const parent = plannerStore.addIdea('Synthetic parent', 'backlog')
    const child = plannerStore.addIdea('Synthetic child', 'backlog')
    plannerStore.moveIdeaItem('bucket_backlog', child, parent, 'inside')
  `)
  await card(page, 'backlog').click()
  const child = rows(page, 'backlog').nth(1)
  await expect(child).toHaveText('Synthetic child')
  const childDone = () => storeCall(page, "let value; plannerStore.subscribe((state) => { value = state })(); return value.ideaBuckets.find((group) => group.kind === 'backlog').items[0].children[0].done")

  await child.click()
  await page.keyboard.press('ControlOrMeta+d')
  await expect.poll(childDone).toBe(true)

  await child.click()
  await page.keyboard.press('ControlOrMeta+Shift+A')
  await expect(selectedRows(page, 'backlog')).toHaveCount(1)
  await expect(selectedRows(page, 'backlog')).toHaveText(/Synthetic child/)
  await page.keyboard.press('ControlOrMeta+d')
  await expect.poll(childDone).toBe(false)
  await expect(selectedRows(page, 'backlog')).toHaveCount(1)

  await page.keyboard.press('Escape')
  await expect(selectedRows(page, 'backlog')).toHaveCount(0)

  await child.click()
  await expect(child).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(child).not.toBeFocused()

  await page.keyboard.press('ControlOrMeta+a')
  await expect(selectedRows(page, 'backlog')).toHaveCount(2)
  await page.keyboard.press('Enter')
  await expect(rows(page, 'backlog')).toHaveCount(3)
  await expect(rows(page, 'backlog').nth(2)).toBeFocused()
  await expect(rows(page, 'backlog')).toHaveText(['Synthetic parent', 'Synthetic child', ''])
})

test('Tab indents selected ideas and Cmd+Shift+arrows select from the text, as on Today', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic third')
    plannerStore.addIdea('Synthetic second')
    plannerStore.addIdea('Synthetic first')
  `)
  const tree = () => storeCall(page, "let value; plannerStore.subscribe((state) => { value = state })(); const shape = (item) => item.children.length ? { [item.text]: item.children.map(shape) } : item.text; return value.ideaBuckets.find((group) => group.kind === 'proposition').items.map(shape)")

  await rows(page, 'proposition').nth(1).click()
  await page.keyboard.press('ControlOrMeta+Shift+ArrowDown')
  await expect(selectedRows(page, 'proposition')).toHaveCount(2)
  await page.keyboard.press('Tab')
  await expect.poll(tree).toEqual([{ 'Synthetic first': ['Synthetic second', 'Synthetic third'] }])
  await expect(selectedRows(page, 'proposition')).toHaveCount(2)

  await page.keyboard.press('Shift+Tab')
  await expect.poll(tree).toEqual(['Synthetic first', 'Synthetic second', 'Synthetic third'])

  // Shrinking back to where the selection started returns to editing it.
  await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
  await expect(selectedRows(page, 'proposition')).toHaveCount(0)
  await expect(rows(page, 'proposition').nth(1)).toBeFocused()
})

test('quick add reopens the idea saved within the last 5 minutes', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  const editLast = page.getByRole('button', { name: 'Edit last idea' })

  await page.keyboard.press('Alt+A')
  await expect(page.getByRole('textbox', { name: 'New idea' })).toBeFocused()
  await expect(editLast).toHaveCount(0)
  await page.keyboard.type('Synthetic draft')
  await page.keyboard.press('Enter')

  await page.clock.fastForward(280_000)
  await page.keyboard.press('Alt+A')
  await expect(editLast).toBeVisible()
  await page.keyboard.press('Alt+E')
  await expect(page.getByRole('dialog', { name: 'Edit idea' })).toBeVisible()
  await expect(editLast).toHaveCount(0)
  const input = page.getByRole('textbox', { name: 'Idea', exact: true })
  await expect(input).toHaveText('Synthetic draft')
  await expect(input).toBeFocused()
  await page.keyboard.type(' revised')
  await page.keyboard.press('Enter')
  await expect(input).toBeHidden()
  expect(await groups(page)).toEqual({ proposition: ['Synthetic draft revised'] })

  // Saving the edit restarts the window, so this is past five minutes since the idea was added.
  await page.clock.fastForward(280_000)
  await page.keyboard.press('Alt+A')
  await expect(editLast).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editLast).toHaveCount(0)

  await page.clock.fastForward(21_000)
  await page.keyboard.press('Alt+A')
  await expect(page.getByRole('dialog', { name: 'Add idea' })).toBeVisible()
  await expect(editLast).toHaveCount(0)
})

test('erasing the idea being edited and saving deletes it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await page.keyboard.press('Alt+A')
  await page.keyboard.type('Synthetic mistake')
  await page.keyboard.press('Enter')

  await page.keyboard.press('Alt+A')
  await page.keyboard.press('Alt+E')
  const input = page.getByRole('textbox', { name: 'Idea', exact: true })
  await expect(input).toHaveText('Synthetic mistake')
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await expect(input).toHaveText('')
  await page.getByRole('dialog', { name: 'Edit idea' }).getByRole('button', { name: 'Save' }).click()
  await expect(input).toBeHidden()
  expect(await groups(page)).toEqual({ proposition: [], trash: ['Synthetic mistake'] })

  // The deleted idea is no longer offered for editing.
  await page.keyboard.press('Alt+A')
  await expect(page.getByRole('dialog', { name: 'Add idea' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit last idea' })).toHaveCount(0)
})

test('Ideas reopens at Proposition Party after half an hour away', async ({ page }) => {
  await open(page)
  await openView(page, 'Ideas')
  await card(page, 'possible').click()
  await openView(page, 'Today')

  await page.clock.fastForward(20 * 60_000)
  await openView(page, 'Ideas')
  await expect(card(page, 'possible')).toHaveAttribute('aria-current', 'true')

  await openView(page, 'Today')
  await page.clock.fastForward(31 * 60_000)
  await openView(page, 'Ideas')
  await expect(card(page, 'proposition')).toHaveAttribute('aria-current', 'true')
})

test('a backdrop press keeps a half-written idea open', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Add idea', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'New idea' })
  await input.fill('Synthetic unsaved')
  await page.locator('.overlay-backdrop:has([aria-label="New idea"])').click({ position: { x: 4, y: 4 } })
  await expect(input).toHaveText('Synthetic unsaved')
  await page.keyboard.press('Escape')
  await expect(input).toBeHidden()
})

test('a new day sorts every proposition one card at a time', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic keep')
    plannerStore.addIdea('Synthetic drop')
    plannerStore.addIdea('Synthetic frag')
    plannerStore.addIdea('ment')
  `)

  const dialog = sorter(page)
  await generateDay(page)
  await expect(dialog).toBeVisible()
  await expect(page.getByText('Is this worth the time and attention it would cost')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]')).toHaveCount(0)

  await generateDay(page)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('y')
  const genuinely = page.getByRole('button', { name: /Genuinely Worth Doing/ })
  await page.keyboard.press('g')
  await expect(genuinely).toHaveClass(/shaking/)
  await expectIdea(page, 1, 4)
  await page.clock.fastForward(3000)
  await page.keyboard.press('g')
  await expectIdea(page, 2, 4)

  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 3, 4)
  await page.keyboard.press('b')
  await expectIdea(page, 2, 4)
  await page.keyboard.press('n')
  await page.clock.fastForward(1000)
  await page.keyboard.press('a')
  await expectIdea(page, 3, 4)
  await page.keyboard.press('e')
  await sorter(page).getByRole('textbox', { name: 'Plan item' }).fill('Synthetic frag edited')
  await page.keyboard.press('Escape')
  await page.keyboard.press('y')
  await page.clock.fastForward(3000)
  await page.keyboard.press('p')
  await expectIdea(page, 4, 4)
  await page.keyboard.press('m')
  await expect(dialog).toBeHidden()

  expect(await groups(page)).toEqual({
    proposition: [], genuine: ['Synthetic keep'], afterlife: ['Synthetic drop'], possible: ['Synthetic frag edited ment'], trash: [],
  })
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]').first()).toBeVisible()
})

test('sorting new ideas resumes after a reload until it is closed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)
  const choice =page.locator('.empty-state').getByRole('button', { name: 'Default day' })

  await page.keyboard.press('Meta+Shift+D')
  await expectIdea(page, 1, 2)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 2)

  await page.reload()
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic second')
  await expect(choice).toHaveClass(/selected/)

  await page.keyboard.press('Escape')
  await expect(sorter(page)).toBeHidden()
  await page.reload()
  await expect(choice).toHaveClass(/selected/)
  await expect(sorter(page)).toBeHidden()

  await choice.click()
  await expectIdea(page, 2, 2)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page)).toBeHidden()
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]').first()).toBeVisible()
  await page.reload()
  await expect(sorter(page)).toBeHidden()
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]').first()).toBeVisible()
})

test('Back undoes the previous sort decision so an idea never lands in two places', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)
  const state =() => page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let value: any
    plannerStore.subscribe((current: any) => { value = current })()
    const ideas = value.ideaBuckets.flatMap((group: any) => group.items.map((item: any) => `${group.kind}:${item.text}${item.dayAssignmentDate ? '@day' : ''}`))
    return { ideas, notes: value.notes.length }
  })
  const initial = await state()

  await generateDay(page)
  await expectIdea(page, 1, 2)
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  await expectIdea(page, 2, 2)
  await page.keyboard.press('b')
  await expectIdea(page, 1, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic first')
  expect(await state()).toEqual(initial)

  // The undone idea stays out of the new day once it is sorted elsewhere.
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page)).toBeHidden()
  expect(await groups(page)).toMatchObject({ proposition: [], trash: ['Synthetic second', 'Synthetic first'] })
  await expect(page.getByRole('region', { name: 'Daily plan' }).getByText('Synthetic first')).toHaveCount(0)
})

test('Back after a note or a group returns the idea to Proposition Party', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
    plannerStore.addIdea('Synthetic third')
  `)
  const notes = () => page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let value: any
    plannerStore.subscribe((current: any) => { value = current })()
    return value.notes.length
  })
  const initialNotes = await notes()

  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await page.keyboard.press('y')
  await page.clock.fastForward(3000)
  await page.keyboard.press('p')
  await page.keyboard.press('y')
  await page.keyboard.press('n')
  await openView(page, 'Ideas')
  await expectIdea(page, 3, 3)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic third')
  expect(await notes()).toBe(initialNotes + 1)

  await page.keyboard.press('b')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic second')
  expect(await notes()).toBe(initialNotes)
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic third', 'Synthetic second'], possible: ['Synthetic first'] })

  await page.keyboard.press('b')
  await expectIdea(page, 1, 3)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic first')
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic third', 'Synthetic second', 'Synthetic first'], possible: [] })
  await expect(sorter(page).getByRole('button', { name: 'Back' })).toBeDisabled()
})

test('the Proposition Party Sort button opens the sorter on demand', async ({ page }) => {
  await open(page)
  await openView(page, 'Ideas')
  const sort = page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true })
  await expect(sort).toBeDisabled()

  await storeCall(page, `
    plannerStore.addIdea('Synthetic sort one')
    plannerStore.addIdea('Synthetic sort two')
  `)
  await sort.click()
  await expectIdea(page, 1, 2)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 2)
  // A click outside the card closes the sorter, like every other modal.
  // On phones the header covers the backdrop's top edge.
  const backdrop = page.locator('.overlay-backdrop:has(.idea-sort)')
  const { height } = (await backdrop.boundingBox())!
  await backdrop.click({ position: { x: 4, y: height - 4 } })
  await expect(sorter(page)).toBeHidden()
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic sort two'], trash: ['Synthetic sort one'] })
})

test('X and mod+X cut selected ideas to Trash and the clipboard; mod+C copies them', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic cut three')
    plannerStore.addIdea('Synthetic cut two')
    plannerStore.addIdea('Synthetic cut one')
  `)
  const select = (text: string) => pane(page, 'proposition')
    .getByRole('listitem', { name: `Plan item: ${text}`, exact: true })
    .getByRole('button', { name: 'Select item' }).click()

  await select('Synthetic cut one')
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic cut one')
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic cut one', 'Synthetic cut two', 'Synthetic cut three'] })

  await page.keyboard.press('x')
  await expect(selectedRows(page, 'proposition')).toHaveCount(0)
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic cut two', 'Synthetic cut three'], trash: ['Synthetic cut one'] })

  await select('Synthetic cut two')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('ControlOrMeta+x')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic cut three')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic cut two')
  expect((await groups(page)).proposition).toEqual([])
})

test('a project name and task copied from project details paste at the idea being edited', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic last')
    plannerStore.addIdea('Synthetic target')
    plannerStore.addIdea('Synthetic first')
    const id = plannerStore.addProject('Synthetic project')
    const task = plannerStore.projectTasks.addRootPlanItem(id)
    plannerStore.projectTasks.patchPlanItem(id, task, { text: 'Synthetic project task', html: 'Synthetic project task' })
  `)
  await openView(page, 'Projects')
  await page.locator('.project-card', { hasText: 'Synthetic project' }).click()
  const details = page.locator('.project-details')
  await details.locator('[data-plan-text-input]').first().click()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(details.locator('[data-plan-item-id].selected')).toHaveCount(2)
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('<balance>')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()

  await openView(page, 'Ideas')
  const order = () => rows(page, 'proposition').allTextContents()
  const pasted = ['Synthetic project', 'Synthetic project task']
  await rows(page, 'proposition').filter({ hasText: 'Synthetic target' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(order).toEqual(['Synthetic first', 'Synthetic target', ...pasted, 'Synthetic last'])
  await expect(selectedRows(page, 'proposition').first()).toContainText('Synthetic project')

  // With rows selected, the paste follows them.
  await pane(page, 'proposition').getByRole('listitem', { name: 'Plan item: Synthetic last', exact: true })
    .getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(order).toEqual(['Synthetic first', 'Synthetic target', ...pasted, 'Synthetic last', ...pasted])

  // An empty idea gives way to the paste.
  await rows(page, 'proposition').filter({ hasText: 'Synthetic first' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect.poll(order).toEqual(['Synthetic first', '', 'Synthetic target', ...pasted, 'Synthetic last', ...pasted])
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(order).toEqual(['Synthetic first', ...pasted, 'Synthetic target', ...pasted, 'Synthetic last', ...pasted])
})

test('the sorter stays with its page and cuts ideas to Trash and the clipboard', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'The sidebar is a drawer on phones')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    const id = plannerStore.addIdea('Synthetic cut me', 'proposition', '<strong>Synthetic cut me</strong>')
    const child = plannerStore.addIdea('Synthetic cut child')
    plannerStore.moveIdeaItem('bucket_proposition', child, id, 'inside')
    plannerStore.addIdea('Synthetic stay')
  `)
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await expectIdea(page, 1, 2)

  // The sidebar stays usable; returning to the page resumes the same sort.
  await openView(page, 'Today')
  await expect(sorter(page)).toBeHidden()
  await openView(page, 'Ideas')
  await expect(sorter(page)).toBeVisible()
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic cut me')

  // The sidebar's shortcuts leave the sorter like its buttons do.
  await page.keyboard.press('y')
  await page.keyboard.press('Alt+KeyN')
  await expect(sorter(page)).toBeHidden()
  await expect(page.locator('[data-nav-view="notes"]')).toHaveClass(/active/)
  await page.keyboard.press('Alt+KeyB')
  await expect(sorter(page)).toBeVisible()
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic cut me')

  await page.keyboard.press('y')
  await page.keyboard.press('x')
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic stay')
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic stay'], trash: ['Synthetic cut me'] })
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic cut child')
  const cutIdea = await storeCall(page, `
    let state
    plannerStore.subscribe(value => { state = value })()
    return state.ideaBuckets.find(b => b.kind === 'trash').items[0]
  `)
  expect(cutIdea).toMatchObject({ html: '<strong>Synthetic cut me</strong>', children: [{ text: 'Synthetic cut child' }], bucketedAt: expect.any(String) })

  await page.keyboard.press('b')
  await expectIdea(page, 1, 2)
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic stay', 'Synthetic cut me'], trash: [] })
  await page.keyboard.press('y')
  await page.keyboard.press('x')
  await page.reload()
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic stay'], trash: ['Synthetic cut me'] })
})

test('sorting moves ideas into new notes with their formatting and children, and supports undo', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    const id = plannerStore.addIdea('Synthetic note', 'proposition', '<strong>Synthetic note</strong>')
    const child = plannerStore.addRootIdeaItem('bucket_proposition')
    plannerStore.patchIdeaItem('bucket_proposition', child, { text: 'Synthetic child', html: '<em>Synthetic child</em>', done: true })
    plannerStore.moveIdeaItem('bucket_proposition', child, id, 'inside')
    plannerStore.addIdea('Synthetic second note')
  `)
  // The note takes the default title for when the idea was written, not when it was sorted.
  const writtenTitle = await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/planner.ts')).formatDefaultNoteTitle())
  await page.clock.fastForward('02:00:00')
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await sorter(page).getByRole('button', { name: 'Yes', exact: true }).click()
  await sorter(page).getByRole('button', { name: 'Add to new note' }).click()
  // The new note opens, and the sort waits on the Ideas page.
  await expect(sorter(page)).toBeHidden()
  await expect(page.locator('.lexical-note-editor .note-text').first()).toHaveText('Synthetic note')
  await openView(page, 'Ideas')
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic second note')
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic second note'] })

  const notes = () => page.evaluate(async () => {
    const path = '/src/lib/store.ts'
    const { plannerStore } = await import(/* @vite-ignore */ path)
    let state: any
    plannerStore.subscribe((value: any) => { state = value })()
    return state.notes
  })
  const created = await notes()
  expect(created).toHaveLength(1)
  expect(created[0]).toMatchObject({ title: writtenTitle, items: [{
    text: 'Synthetic note', html: '<strong>Synthetic note</strong>', kind: 'checklist',
    children: [{ text: 'Synthetic child', html: '<em>Synthetic child</em>', done: true, kind: 'checklist' }],
  }] })
  await sorter(page).getByRole('button', { name: 'Yes', exact: true }).click()
  await page.keyboard.press('n')
  await expect(sorter(page)).toBeHidden()
  expect(await notes()).toHaveLength(2)

  await storeCall(page, 'return plannerStore.undo()')
  expect(await notes()).toEqual(created)
  expect(await groups(page)).toMatchObject({ proposition: ['Synthetic second note'] })
  await storeCall(page, 'return plannerStore.redo()')
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  expect((await notes()).map((note: any) => note.items[0]?.text).sort()).toEqual(['Synthetic note', 'Synthetic second note'])
  expect(await groups(page)).toMatchObject({ proposition: [] })
})

test('a day generation sort can add ideas to the new day', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic for today')
    plannerStore.addIdea('Synthetic later')
  `)

  // Sorts outside generation have no day to add to.
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await page.keyboard.press('y')
  await expect(sorter(page).getByRole('button', { name: 'Cut' })).toBeVisible()
  await expect(sorter(page).getByRole('button', { name: 'Add to day' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await generateDay(page)
  await expectIdea(page, 1, 2)
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic later')
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page)).toBeHidden()

  const plan = page.getByRole('region', { name: 'Daily plan' })
  await expect(plan.locator('[data-plan-text-input]').first()).toHaveText('Synthetic for today')
  expect(await groups(page)).toMatchObject({ proposition: [], trash: ['Synthetic later'] })
})

test('undoing a day transfer before regenerating does not duplicate a sorted idea', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Desktop keyboard flow')
  await open(page)
  await storeCall(page, "plannerStore.addIdea('Synthetic for today')")
  await generateDay(page)
  await expectIdea(page, 1, 1)
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  const inputs = page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]')
  const idea = inputs.filter({ hasText: 'Synthetic for today' })
  await expect(idea).toHaveCount(1)
  await inputs.nth(1).fill('Changed task')
  await page.keyboard.press('Meta+z')
  await expect(inputs.nth(1)).not.toHaveText('Changed task')
  await page.keyboard.press('Meta+z')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: ['Synthetic for today'] })
  page.once('dialog', dialog => dialog.accept())
  await generateDay(page)
  await expect(inputs.filter({ hasText: 'Wake up' })).toBeVisible()
  await expect(idea).toHaveCount(1)
  expect(await groups(page)).toMatchObject({ proposition: [] })
  await idea.press('End')
  await page.keyboard.press('Meta+Backspace')
  await expect(idea).toHaveCount(0)
})

test('undo through generation and delete sorted tasks after generating again', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Desktop keyboard flow')
  await open(page)
  await storeCall(page, "plannerStore.addIdea('Synthetic one'); plannerStore.addIdea('Synthetic two')")
  await generateDay(page)
  for (const i of [1, 2]) {
    await expectIdea(page, i, 2)
    await page.keyboard.press('y')
    await page.keyboard.press('d')
  }
  const plan = page.getByRole('region', { name: 'Daily plan' })
  const inputs = plan.locator('[data-plan-text-input]')
  await expect(inputs.first()).toHaveText(/Synthetic/)
  await inputs.nth(2).fill('Changed task')
  await page.keyboard.press('Meta+z')
  await expect(inputs.nth(2)).toHaveText('Wake up')
  await page.keyboard.press('Meta+z')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: ['Synthetic two', 'Synthetic one'] })
  await page.keyboard.press('Meta+Shift+z')
  await expect(inputs.filter({ hasText: /Synthetic/ })).toHaveCount(2)
  expect(await groups(page)).toMatchObject({ proposition: [] })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: ['Synthetic two', 'Synthetic one'] })
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.empty-state').getByRole('button', { name: 'Default day' })).toBeVisible()
  await generateDay(page)
  await expect(inputs.first()).toHaveText(/Synthetic/)
  await inputs.nth(1).press('End')
  await page.keyboard.press('Meta+Backspace')
  await page.keyboard.press('Meta+Backspace')
  await expect(inputs.filter({ hasText: /Synthetic/ })).toHaveCount(0)
})

test('day choices survive closing, navigation and reload without applying to another date', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic reserved')
    plannerStore.addIdea('Synthetic remaining')
  `)
  await generateDay(page)
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic remaining')
  await page.keyboard.press('Escape')

  await storeCall(page, 'return plannerStore.undo()')
  // Undo never reopens a sorter that was closed.
  await expect(sorter(page)).toBeHidden()
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic reserved')
  await page.keyboard.press('Escape')
  await storeCall(page, 'return plannerStore.redo()')

  await openView(page, 'Ideas')
  await page.reload()
  // The reservation is scoped to October 8; October 9 must ask again.
  await storeCall(page, "plannerStore.setActivePlanDate('2026-10-09')")
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic reserved')
  await page.keyboard.press('Escape')
  await storeCall(page, "plannerStore.setActivePlanDate('2026-10-08')")
  await generateDay(page)
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic remaining')
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page)).toBeHidden()
  const plan = page.getByRole('region', { name: 'Daily plan' })
  await expect(plan.locator('[data-plan-text-input]').first()).toHaveText('Synthetic reserved')
  expect(await groups(page)).toMatchObject({ proposition: [], trash: ['Synthetic remaining'] })
})

test('Option+Q/W leave a generation sort, which waits on its day for five minutes', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)
  const activeDate = () => storeCall(page, 'let value; plannerStore.subscribe((state) => { value = state.activePlanDate })(); return value')
  await generateDay(page)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 2)

  await page.keyboard.press('Alt+KeyW')
  await expect(sorter(page)).toBeHidden()
  expect(await activeDate()).toBe('2026-10-09')
  await page.keyboard.press('Alt+KeyQ')
  await expectIdea(page, 2, 2)
  expect(await activeDate()).toBe('2026-10-08')

  await page.keyboard.press('Alt+KeyQ')
  await expect(sorter(page)).toBeHidden()
  await page.clock.fastForward(5 * 60 * 1000)
  await page.keyboard.press('Alt+KeyW')
  expect(await activeDate()).toBe('2026-10-08')
  await expect(sorter(page)).toBeHidden()
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]')).toHaveCount(0)

  // The paused generation picks up where the sort left off.
  await generateDay(page)
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic second')
})

test('a day keeps its sort progress across trash, cut and reopening', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic trash')
    plannerStore.addIdea('Synthetic cut')
    plannerStore.addIdea('Synthetic later')
  `)
  const hint = sorter(page).locator('.paste-review-hint')
  await generateDay(page)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await page.keyboard.press('y')
  await page.keyboard.press('x')
  await expectIdea(page, 3, 3)
  await expect(hint).toHaveText('2 sorted · 1 remaining')
  await page.keyboard.press('Escape')

  // Reopening the same day continues, and a new idea joins the total.
  await storeCall(page, "plannerStore.addIdea('Synthetic new')")
  await generateDay(page)
  await expectIdea(page, 3, 4)
  await expect(hint).toHaveText('2 sorted · 2 remaining')
})

// Pastes into the import list the way another app's clipboard arrives.
async function pasteImport(page: Page, html: string, text: string) {
  await page.getByRole('textbox', { name: 'Ideas to import' }).evaluate((element, [html, text]) => {
    const data = new DataTransfer()
    if (html) data.setData('text/html', html!)
    data.setData('text/plain', text!)
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [html, text])
}

async function openImport(page: Page) {
  await page.locator('.ideas-panel').getByRole('button', { name: 'Import', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Ideas to import' })).toBeFocused()
}

test('a pasted list is edited in place with its formatting, then imports to Backlog', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  const list = page.getByRole('textbox', { name: 'Ideas to import' })
  const importRows = list.locator('.note-text')

  await openImport(page)
  await pasteImport(page,
    '<div>Synthetic gamma<br>Synthetic delta</div><ul><li><p>Synthetic <b>beta</b></p></li><li><a href="https://example.com/alpha">Synthetic alpha</a><ul><li>Synthetic alpha child</li></ul></li></ul>',
    'Synthetic gamma\nSynthetic delta\nSynthetic beta\nSynthetic alpha\n  Synthetic alpha child')
  await expect(importRows).toHaveText(['Synthetic gamma', 'Synthetic delta', 'Synthetic beta', 'Synthetic alpha', 'Synthetic alpha child'])
  await expect(importRows.nth(2).locator('strong')).toHaveText('beta')
  const dialog = page.getByRole('dialog', { name: 'Import to Backlog' })
  const count = dialog.getByRole('status')
  await expect(count).toHaveText('4 ideas (5 with sub-items) · 11 words')

  // Rows are edited in the list, and undo stays within it.
  await page.keyboard.type(' typed')
  await expect(count).toHaveText('4 ideas (5 with sub-items) · 12 words')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(count).toHaveText('4 ideas (5 with sub-items) · 11 words')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(importRows.last()).toHaveText('Synthetic alpha child typed')

  // A press outside keeps the draft.
  await page.mouse.click(testInfo.project.use.viewport!.width - 6, 6)
  await expect(list).toBeVisible()

  await list.press('ControlOrMeta+Enter')
  await expect(list).toBeHidden()
  await expect(sorter(page)).toHaveCount(0)
  await expect(rows(page, 'backlog')).toHaveText(['Synthetic gamma', 'Synthetic delta', 'Synthetic beta', 'Synthetic alpha', 'Synthetic alpha child typed'])
  await expect(rows(page, 'backlog').nth(2).locator('strong')).toHaveText('beta')
  await expect(rows(page, 'backlog').nth(3).locator('a')).toHaveAttribute('href', 'https://example.com/alpha')
  expect((await groups(page)).backlog).toEqual(['Synthetic gamma', 'Synthetic delta', 'Synthetic beta', 'Synthetic alpha'])

  // Balance task blocks, Apple Notes markup and plain lists all become rows, in one go.
  await openImport(page)
  await pasteImport(page, '', '<balance>\n- Synthetic **task** one\n  - Synthetic sub task\n- Synthetic task two\n</balance>')
  await expect(importRows).toHaveText(['Synthetic **task** one', 'Synthetic sub task', 'Synthetic task two'])
  await list.press('Enter')
  await pasteImport(page, `<html><head><style>p.p1 {font: 20px 'Helvetica Neue'} li.li2 {font: 13px 'Helvetica Neue'}</style></head><body><p class="p1"><b>Synthetic apple title</b></p><ul class="ul1"><li class="li2">Synthetic apple bullet</li><li class="li2">Synthetic apple <i>second</i></li></ul></body></html>`,
    'Synthetic apple title\n\t• Synthetic apple bullet\n\t• Synthetic apple second')
  await expect(importRows).toHaveCount(6)
  await list.press('Enter')
  const plain = Array.from({ length: 12 }, (_, index) => `- Synthetic plain ${index}`)
  await pasteImport(page, '', plain.join('\n'))
  await expect(importRows).toHaveCount(18)
  await expect(importRows.last()).toHaveText('Synthetic plain 11')
  await expect(count).toContainText('17 ideas')
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(rows(page, 'backlog')).toHaveCount(23)
  await expect(rows(page, 'backlog').nth(10).locator('em')).toHaveText('second')
})

test("an idea's children check off in the sorter; trash clears after 30 days", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    const parent = plannerStore.addIdea('Synthetic alpha')
    const child = plannerStore.addIdea('Synthetic alpha child')
    plannerStore.moveIdeaItem('bucket_proposition', child, parent, 'inside')
    plannerStore.addIdea('Synthetic delta')
  `)
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  const child = sorter(page).locator('.idea-sort-child')
  await expect(child).toHaveText(['Synthetic alpha child'])
  // Children check off like the idea itself, without advancing.
  await child.getByRole('checkbox', { name: 'Complete item' }).check()
  await expect(child.locator('.idea-sort-child-text')).toHaveClass(/done/)
  await expectIdea(page, 1, 2)
  await expect.poll(() => storeCall(page, "let value; plannerStore.subscribe((state) => { value = state })(); return value.ideaBuckets.find((group) => group.kind === 'proposition').items.find((item) => item.text === 'Synthetic alpha').children[0].done")).toBe(true)
  await page.keyboard.press('Escape')

  await pane(page, 'proposition').locator('[data-plan-item-id]').filter({ hasText: 'Synthetic delta' }).getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('t')
  await expect(card(page, 'trash').locator('.idea-group-count')).toHaveText('1')
  await card(page, 'trash').click()
  await expect(rows(page, 'trash')).toHaveText(['Synthetic delta'])
  // The minute sweep runs against the moved clock.
  await page.clock.setSystemTime(new Date(NOW.getTime() + 29 * 24 * 60 * 60 * 1000))
  await page.clock.fastForward(60_000)
  await expect(rows(page, 'trash')).toHaveText(['Synthetic delta'])
  await page.clock.setSystemTime(new Date(NOW.getTime() + 31 * 24 * 60 * 60 * 1000))
  await page.clock.fastForward(60_000)
  await expect(rows(page, 'trash')).toHaveCount(0)
})

test('the Genuinely review button sorts every idea in the group', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, "plannerStore.addIdea('Synthetic reviewed', 'genuine'); plannerStore.addIdea('Synthetic later', 'genuine')")
  await openView(page, 'Ideas')
  await card(page, 'genuine').click()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expectIdea(page, 1, 2)
  // Editing starts with the caret after the text rather than selecting it.
  await page.keyboard.press('e')
  const editor = sorter(page).getByRole('textbox', { name: 'Plan item' })
  await expect(editor).toBeFocused()
  await page.keyboard.type('!')
  await expect(editor).toHaveText('Synthetic later!')
  await sorter(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic later')
  await expect(sorter(page).locator('.idea-sort-card')).not.toContainText('!')
  // Reviews keep the unlock delay, counted from the card, plus a third of it after Yes.
  await page.clock.fastForward(5000)
  await page.keyboard.press('y')
  const genuinely = sorter(page).getByRole('button', { name: /Genuinely Worth Doing/ })
  await page.keyboard.press('g')
  await expect(genuinely).toHaveClass(/shaking/)
  await expectIdea(page, 1, 2)
  await page.clock.fastForward(1000)
  await page.keyboard.press('g')
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic reviewed')
  await page.keyboard.press('y')
  await page.clock.fastForward(3000)
  await page.keyboard.press('g')
  await expect(sorter(page)).toBeHidden()
  // Keeping an idea in Genuinely requeues it at the end of the group.
  expect((await groups(page)).genuine).toEqual(['Synthetic later', 'Synthetic reviewed'])
})

test('completed ideas stay in their group behind Show completed; reviews can mark them done', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, "plannerStore.addIdea('Synthetic shipped', 'genuine'); plannerStore.addIdea('Synthetic pending', 'genuine')")
  await openView(page, 'Ideas')
  await card(page, 'genuine').click()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic pending')
  await page.keyboard.press('c')
  await expectIdea(page, 2, 2)
  await page.keyboard.press('b')
  await expectIdea(page, 1, 2)
  await expect(sorter(page).locator('.idea-sort-card')).not.toHaveClass(/done/)
  await sorter(page).getByRole('button', { name: /Done/ }).click()
  await expectIdea(page, 2, 2)
  await page.keyboard.press('Escape')

  // Done ideas leave the list and count but keep their place in the group.
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic shipped'])
  await expect(card(page, 'genuine').locator('.idea-group-count')).toHaveText('1')
  expect((await groups(page)).genuine).toEqual(['Synthetic shipped', 'Synthetic pending'])
  const toggle = pane(page, 'genuine').getByRole('button', { name: /Show completed/ })
  await toggle.click()
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic shipped', 'Synthetic pending'])
  // Unchecking returns it to the list.
  await pane(page, 'genuine').locator('.completed-ideas').getByRole('checkbox', { name: 'Complete item' }).click()
  await expect(pane(page, 'genuine').locator('.completed-toggle')).toHaveCount(0)
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic shipped', 'Synthetic pending'])
  await expect(card(page, 'genuine').locator('.idea-group-count')).toHaveText('2')
})

test('each scheduled group sets its review cadence from its card', async ({ page }, testInfo) => {
  // Phones show only the open group's cadence, in the page header.
  const mobile = testInfo.project.name === 'mobile'
  await open(page)
  await storeCall(page, "plannerStore.addIdea('Synthetic keep', 'genuine')")
  await openView(page, 'Ideas')
  await expect(page.getByRole('spinbutton', { name: /review days/ })).toHaveCount(mobile ? 0 : 3)
  if (mobile) await card(page, 'genuine').click()
  else await expect(page.getByRole('spinbutton', { name: 'Possibly Worth Doing review days' })).toHaveAttribute('aria-valuenow', '45')
  const genuine = page.getByRole('spinbutton', { name: 'Genuinely Worth Doing review days' })
  await expect(genuine).toHaveAttribute('aria-valuenow', '10')
  await expect(genuine).toHaveText('Every 10 days')
  // Dragging up raises the cadence, dragging down lowers it, one day per step.
  const box = (await genuine.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 56, { steps: 4 })
  await expect(genuine).toHaveText('Every 3 days')
  await page.mouse.up()
  await expect(genuine).toHaveAttribute('aria-valuenow', '3')
  // Arrow keys step it too.
  await genuine.focus()
  await page.keyboard.press('ArrowUp')
  await expect(genuine).toHaveAttribute('aria-valuenow', '4')
  await page.keyboard.press('ArrowDown')
  await expect(genuine).toHaveAttribute('aria-valuenow', '3')
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await openView(page, 'Ideas')
  await expect(genuine).toHaveAttribute('aria-valuenow', '3')

  await page.clock.setSystemTime(new Date(NOW.getTime() + 3 * 24 * 60 * 60 * 1000))
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-intro')).toContainText('Every 3 days')
})

test('generating a day sorts the set number of Backlog ideas after new ones', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    for (const name of ['one', 'two', 'three', 'four']) plannerStore.addIdea('Synthetic ' + name, 'backlog')
    plannerStore.addIdea('Synthetic new')
  `)
  await openView(page, 'Ideas')
  const perDay = page.getByRole('spinbutton', { name: 'Backlog ideas per day' })
  await expect(perDay).toHaveText('5 per day')
  const box = (await perDay.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 24, { steps: 3 })
  await page.mouse.up()
  await expect(perDay).toHaveText('2 per day')

  const ideaCard = sorter(page).locator('.idea-sort-card')
  const trash = async () => {
    await page.keyboard.press('n')
    await page.keyboard.press('t')
  }
  await openView(page, 'Today')
  await generateDay(page)
  await expect(ideaCard).toContainText('Synthetic new')
  await trash()
  await expect(sorter(page)).toContainText('Sort Backlog')
  await expect(sorter(page).locator('.idea-sort-intro')).toContainText('2 per day')
  await page.keyboard.press('Enter')
  await expectIdea(page, 1, 2)
  await expect(ideaCard).toContainText('Synthetic one')
  await trash()
  await expect(ideaCard).toContainText('Synthetic two')
  await page.keyboard.press('Escape')
  await expect(sorter(page)).toBeHidden()

  // Closing midway leaves only the rest of the day's share.
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-intro')).toContainText('1 idea')
  await page.keyboard.press('Enter')
  await expectIdea(page, 2, 2)
  await expect(ideaCard).toContainText('Synthetic two')
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  await expect(sorter(page)).toBeHidden()
  await expect(page.getByRole('region', { name: 'Daily plan' }).locator('[data-plan-text-input]').first()).toHaveText('Synthetic two')
  expect(await groups(page)).toMatchObject({ backlog: ['Synthetic three', 'Synthetic four'] })
})

test('Backlog shows once it holds an idea and sorts from the top', async ({ page }) => {
  await open(page)
  await openView(page, 'Ideas')
  await expect(card(page, 'proposition')).toBeVisible()
  await expect(card(page, 'backlog')).toHaveCount(0)
  await storeCall(page, "plannerStore.addIdea('Synthetic one', 'backlog'); plannerStore.addIdea('Synthetic two', 'backlog')")
  await expect(page.locator('.idea-group-card').first()).toContainText('Backlog')
  await card(page, 'backlog').click()
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic one')
})

test('a due review blocks day generation until every older idea is sorted', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic keep', 'genuine')
    plannerStore.addIdea('Synthetic today', 'genuine')
    plannerStore.addIdea('Synthetic maybe', 'possible')
  `)
  await page.clock.setSystemTime(new Date(NOW.getTime() + 10 * 24 * 60 * 60 * 1000))
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  // Ideas placed on the due day wait for the next review.
  await storeCall(page, "plannerStore.addIdea('Synthetic fresh', 'genuine')")
  const generated = () => page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).plans.some((plan: any) => plan.date === '2026-10-18'))

  const intro = sorter(page).locator('.idea-sort-intro')
  await generateDay(page)
  await expect(sorter(page)).toContainText('Review Genuinely Worth Doing')
  await expect(intro).toContainText('2 ideas')
  await expect(intro).toContainText('Every 10 days')
  await page.keyboard.press('Escape')
  await expect(sorter(page)).toBeHidden()
  expect(await generated()).toBe(false)

  await generateDay(page)
  await page.keyboard.press('Enter')
  await expectIdea(page, 1, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic today')
  await page.keyboard.press('y')
  await page.clock.fastForward(3000)
  await page.keyboard.press('g')
  await expectIdea(page, 2, 2)
  await page.keyboard.press('Escape')
  expect(await generated()).toBe(false)

  // Decisions stick, so the review resumes with the rest.
  await generateDay(page)
  await expect(intro).toContainText('1 idea')
  await page.keyboard.press('Enter')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic keep')
  await page.keyboard.press('y')
  await page.keyboard.press('d')
  await expect(sorter(page)).toBeHidden()
  const plan = page.getByRole('region', { name: 'Daily plan' })
  await expect(plan.locator('[data-plan-text-input]').first()).toHaveText('Synthetic keep')
  expect(await groups(page)).toMatchObject({ genuine: ['Synthetic fresh', 'Synthetic today'], possible: ['Synthetic maybe'] })
})

test('generating a day samples Idea Afterlife without repeats', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, "for (const name of ['one', 'two', 'three']) plannerStore.addIdea('Synthetic ' + name, 'afterlife')")
  await openView(page, 'Ideas')
  const count = page.getByRole('spinbutton', { name: 'Idea Afterlife ideas per review' })
  await expect(count).toHaveText('7 ideas')
  await expect(page.getByRole('spinbutton', { name: 'Idea Afterlife review days' })).toHaveText('every 10 days')
  await count.focus()
  for (let step = 0; step < 5; step += 1) await page.keyboard.press('ArrowDown')
  await expect(count).toHaveText('2 ideas')

  await page.clock.setSystemTime(new Date(NOW.getTime() + 24 * 60 * 60 * 1000))
  await page.reload()
  await expect(page.getByRole('region', { name: 'Daily plan' })).toBeVisible()
  await generateDay(page)
  await expect(sorter(page)).toContainText('Review Idea Afterlife')
  await expect(sorter(page).locator('.idea-sort-intro')).toContainText('2 ideas')
  await page.keyboard.press('Enter')
  const shown: string[] = []
  for (let index = 0; index < 2; index += 1) {
    shown.push((await sorter(page).locator('.idea-sort-card.current').textContent())!.trim())
    await page.keyboard.press('n')
    await page.clock.fastForward(1000)
    await page.keyboard.press('a')
  }
  await expect(sorter(page)).toBeHidden()
  const afterlife = await page.evaluate(() => JSON.parse(localStorage.getItem('balance.appState.v1')!).ideaBuckets.find((group: any) => group.kind === 'afterlife'))
  expect(afterlife.seenIdeaIds).toHaveLength(2)
  expect(new Set(shown).size).toBe(2)
})

test('sort new ideas leaves a long idea readable with every control in reach', async ({ page }) => {
  await open(page)
  const words = Array.from({ length: 140 }, (_, index) => `synthetic${index}`).join(' ')
  await storeCall(page, `plannerStore.addIdea(${JSON.stringify(words)})`)
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  const list = sorter(page).locator('.paste-review-list')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('synthetic0')
  const box = await list.boundingBox()
  expect(box!.height).toBeGreaterThan(180)
  await expect(sorter(page).getByRole('button', { name: 'Yes', exact: true })).toBeInViewport()
  await expect(sorter(page).locator('.paste-review-hint')).toBeInViewport()
})

test('a huge idea swings in without the costly warp filter; short ones keep it', async ({ page }) => {
  await open(page)
  const lines = Array.from({ length: 300 }, (_, index) => `Synthetic line ${index} of a very long pasted idea`)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic short')
    plannerStore.addIdea(${JSON.stringify(lines.join('\n'))}, 'proposition', ${JSON.stringify(lines.join('<br>'))})
    plannerStore.addIdea('Synthetic short two')
  `)
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  const card = sorter(page).locator('.idea-sort-card')
  await expect(card).toContainText('Synthetic short')
  const warp = () => page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.idea-sort-card')!
    return { moving: card.getAnimations().length > 0, filtered: card.style.filter.includes('idea-sort-warp') }
  })

  // Hold each warp on its first frame. Filtering a huge card dropped WebKit to
  // a few frames per warp.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(card).toContainText('Synthetic line 299')
  expect(await warp()).toEqual({ moving: true, filtered: false })

  await page.clock.resume()
  await expect.poll(async () => (await warp()).moving).toBe(false)
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(card).toContainText('Synthetic short two')
  expect(await warp()).toEqual({ moving: true, filtered: true })
})

test('sort new ideas opens web links by click and Option-G without advancing', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    const id = plannerStore.addIdea('Synthetic first and second')
    let state
    plannerStore.subscribe(value => { state = value })()
    const group = state.ideaBuckets.find(group => group.kind === 'proposition')
    plannerStore.patchIdeaItem(group.id, id, {
      html: 'Synthetic <a href="https://example.com/first">first</a> and <a href="https://example.com/second">second</a>',
    })
  `)
  await page.evaluate(() => {
    ;(window as any).openedURLs = []
    window.open = ((url?: string | URL) => {
      ;(window as any).openedURLs.push(String(url))
      return null
    }) as typeof window.open
  })
  await generateDay(page)
  await expect(sorter(page)).toBeVisible()
  await sorter(page).getByRole('link', { name: 'second', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).openedURLs)).toEqual(['https://example.com/second'])
  await page.evaluate(() => {
    const shortcut = { key: '©', code: 'KeyG', altKey: true, bubbles: true, cancelable: true }
    window.dispatchEvent(new KeyboardEvent('keydown', shortcut))
    window.dispatchEvent(new KeyboardEvent('keydown', shortcut))
  })
  await expect.poll(() => page.evaluate(() => (window as any).openedURLs))
    .toEqual(['https://example.com/second', 'https://example.com/first'])
  await expectIdea(page, 1, 1)
  await page.keyboard.press('e')
  await page.clock.fastForward(600)
  await page.keyboard.press('Alt+g')
  await expect.poll(() => page.evaluate(() => (window as any).openedURLs)).toHaveLength(3)
})

test('sort new ideas edits an idea and its subideas like a project', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic waiting')
    const parent = plannerStore.addIdea('Synthetic trip')
    const child = plannerStore.addIdea('Synthetic pack')
    plannerStore.moveIdeaItem('bucket_proposition', child, parent, 'inside')
  `)
  type Outline = (string | [string, Outline])[]
  const outline = () => storeCall<Outline>(page, `
    let state
    plannerStore.subscribe((value) => { state = value })()
    const read = (items) => items.map((item) => item.children.length ? [item.text, read(item.children)] : item.text)
    return read(state.ideaBuckets.find((group) => group.kind === 'proposition').items)
  `)
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await expectIdea(page, 1, 2)
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 2)
  const before = [['Synthetic trip', ['Synthetic pack']]]
  expect(await outline()).toEqual(before)

  const editors = sorter(page).getByRole('textbox', { name: 'Plan item' })
  await page.keyboard.press('e')
  await expect(editors.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(editors.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type('Synthetic socks')
  await page.keyboard.press('Tab')
  await expect.poll(outline).toEqual([['Synthetic trip', [['Synthetic pack', ['Synthetic socks']]]]])
  // Shift+Tab never makes a subidea an idea of its own.
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(outline).toEqual([['Synthetic trip', ['Synthetic pack', 'Synthetic socks']]])
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(outline).toEqual([['Synthetic trip', ['Synthetic socks', 'Synthetic pack']]])
  // Enter on the idea adds its first subidea.
  await editors.first().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Synthetic first')
  await expect.poll(outline).toEqual([['Synthetic trip', ['Synthetic first', 'Synthetic socks', 'Synthetic pack']]])

  // Rows select, and Escape clears the selection before it leaves the editor.
  await page.keyboard.press('Shift+ArrowDown')
  await expect(sorter(page).locator('.plan-row.selected')).toHaveCount(2)
  await page.keyboard.press('Backspace')
  await expect.poll(outline).toEqual(before)
  await sorter(page).getByRole('button', { name: '+ Add item' }).click()
  await page.keyboard.type('Synthetic last')
  await expect.poll(outline).toEqual([['Synthetic trip', ['Synthetic pack', 'Synthetic last']]])
  await page.keyboard.press('Shift+ArrowUp')
  await page.keyboard.press('Escape')
  await expect(sorter(page).locator('.plan-row.selected')).toHaveCount(0)
  await expect(editors).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(editors).toHaveCount(0)
  await expect(sorter(page).locator('.idea-sort-child')).toHaveText(['Synthetic pack', 'Synthetic last'])

  // Undo covers this edit and stops short of the sort's earlier decision.
  await page.keyboard.press('e')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ControlOrMeta+d')
  await expect(sorter(page).locator('.plan-row.done')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(sorter(page).locator('.plan-row.done')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  await expectIdea(page, 2, 2)
  expect(await outline()).toEqual([['Synthetic trip', ['Synthetic pack', 'Synthetic last']]])
  await expect(editors).toHaveCount(3)

  // Cancel puts the whole tree back.
  await editors.nth(2).click()
  await page.keyboard.type(' changed')
  await sorter(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(editors).toHaveCount(0)
  expect(await outline()).toEqual([['Synthetic trip', ['Synthetic pack', 'Synthetic last']]])
})

test('sort new ideas edits rich text, keeping line breaks and links', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    const id = plannerStore.addIdea('Synthetic linesite tail')
    let state
    plannerStore.subscribe(value => { state = value })()
    const group = state.ideaBuckets.find(group => group.kind === 'proposition')
    plannerStore.patchIdeaItem(group.id, id, {
      html: 'Synthetic line<br><a href="https://example.com/site">site</a> tail',
    })
  `)
  await page.evaluate(() => {
    ;(window as any).openedURLs = []
    window.open = ((url?: string | URL) => {
      ;(window as any).openedURLs.push(String(url))
      return null
    }) as typeof window.open
  })
  await generateDay(page)
  await expect(sorter(page)).toBeVisible()
  await page.keyboard.press('e')
  const editor = sorter(page).getByRole('textbox', { name: 'Plan item' })
  await expect(editor).toBeFocused()
  await expect(editor.locator('br')).toHaveCount(1)
  await editor.getByRole('link', { name: 'site', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).openedURLs)).toEqual(['https://example.com/site'])

  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Synthetic third')
  await page.keyboard.press('Escape')
  await expect(editor).toBeHidden()

  const card = sorter(page).locator('.idea-sort-card .paste-review-text')
  await expect(card.locator('br')).toHaveCount(2)
  await expect(card.getByRole('link', { name: 'site', exact: true })).toHaveAttribute('href', 'https://example.com/site')
  await expect(card).toContainText('Synthetic third')
  await expect(sorter(page)).toBeVisible()
})

for (const method of ['click', 'shortcut']) {
  test(`sort new ideas follows a Balance link by ${method}`, async ({ page }) => {
    await open(page)
    await storeCall(page, `plannerStore.addIdea('balance://projects')`)
    await generateDay(page)
    await expect(sorter(page).getByRole('link', { name: 'balance://projects', exact: true })).toBeVisible()
    if (method === 'click') await sorter(page).getByRole('link', { name: 'balance://projects', exact: true }).click()
    else await page.keyboard.press('Alt+g')
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
  })
}

test('I shows the idea being sorted on the Ideas page and the sort waits', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic viewed')
    plannerStore.addIdea('Synthetic other')
  `)
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic viewed')
  await page.keyboard.press('i')
  await expect(sorter(page)).toBeHidden()
  await expect(rows(page, 'proposition').filter({ hasText: 'Synthetic viewed' })).toBeVisible()

  await openView(page, 'Today')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic viewed')
})

test('an idea indented under another while the sort waits leaves the queue', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic indented')
    plannerStore.addIdea('Synthetic parent')
  `)
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic indented')
  await page.keyboard.press('i')
  await expect(sorter(page)).toBeHidden()
  const row = rows(page, 'proposition').filter({ hasText: 'Synthetic indented' })
  await row.click()
  await page.keyboard.press('Tab')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: ['Synthetic parent'] })

  await openView(page, 'Today')
  await expectIdea(page, 2, 2)
  await expect(sorter(page).locator('.idea-sort-card').first()).toContainText('Synthetic parent')
})

test('ideas decided outside the sort are skipped and count as sorted', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic later')
    plannerStore.addIdea('Synthetic decided')
    plannerStore.addIdea('Synthetic first')
  `)
  await generateDay(page)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic later')
  await page.keyboard.press('i')
  await expect(sorter(page)).toBeHidden()
  await storeCall(page, `
    let state
    plannerStore.subscribe(value => { state = value })()
    const idea = state.ideaBuckets.find(b => b.kind === 'proposition').items.find(item => item.text === 'Synthetic decided')
    plannerStore.moveIdeaToGroup(idea.id, 'possible')
  `)

  await openView(page, 'Today')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic later')
  await expectIdea(page, 2, 3)
  await page.keyboard.press('n')
  await page.clock.fastForward(3000)
  await page.keyboard.press('t')
  await expectIdea(page, 3, 3)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic first')
  await page.keyboard.press('b')
  await expectIdea(page, 2, 3)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic later')
})

test('idea deletion keeps content in Trash until it is deleted there', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    const parent = plannerStore.addIdea('Synthetic parent', 'genuine', '<strong>Synthetic parent</strong>')
    const child = plannerStore.addIdea('Synthetic child', 'genuine')
    plannerStore.moveIdeaItem('bucket_genuine', child, parent, 'inside')
    plannerStore.deleteIdeaItem('bucket_genuine', child)
  `)
  expect(await groups(page)).toMatchObject({ genuine: ['Synthetic parent'], trash: ['Synthetic child'] })
  await storeCall(page, `
    let state
    plannerStore.subscribe(value => { state = value })()
    const child = state.ideaBuckets.find(b => b.kind === 'trash').items[0]
    plannerStore.deleteIdeaItem('bucket_trash', child.id)
  `)
  expect(await groups(page)).toEqual({ genuine: ['Synthetic parent'], trash: [] })
  await storeCall(page, `
    let state
    plannerStore.subscribe(value => { state = value })()
    const parent = state.ideaBuckets.find(b => b.kind === 'genuine').items[0]
    const child = plannerStore.addIdea('Synthetic retained child', 'genuine')
    plannerStore.moveIdeaItem('bucket_genuine', child, parent.id, 'inside')
    plannerStore.deleteIdeaItemPreservingChildren('bucket_genuine', parent.id)
  `)
  expect(await groups(page)).toMatchObject({ genuine: ['Synthetic retained child'], trash: ['Synthetic parent'] })
  await page.reload()
  const trashed = await storeCall(page, `
    let state
    plannerStore.subscribe(value => { state = value })()
    return state.ideaBuckets.find(b => b.kind === 'trash').items[0]
  `)
  expect(trashed).toMatchObject({ html: '<strong>Synthetic parent</strong>', children: [], bucketedAt: expect.any(String) })
})

test('Cmd+D completes ideas into the hidden Completed section', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first', 'genuine')
    plannerStore.addIdea('Synthetic second', 'genuine')
  `)
  await openView(page, 'Ideas')
  await card(page, 'genuine').click()
  // Completing the idea being edited moves the caret to the idea below.
  await rows(page, 'genuine').first().click()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic second'])
  await expect(rows(page, 'genuine').first()).toBeFocused()

  // A selected idea completes and leaves the selection; undo brings it back.
  await pane(page, 'genuine').getByRole('button', { name: 'Select item' }).first().click()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(rows(page, 'genuine')).toHaveCount(0)
  await expect(selectedRows(page, 'genuine')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(rows(page, 'genuine')).toHaveText(['Synthetic second'])
  await expect(pane(page, 'genuine').getByRole('button', { name: /Show completed/ })).toContainText('1')
})

test('deleting ideas from the keyboard moves them to Trash; blank rows are discarded', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic selected', 'genuine')
    plannerStore.addIdea('Synthetic line end', 'genuine')
    plannerStore.addIdea('Synthetic cleared', 'genuine')
  `)
  await card(page, 'genuine').click()
  await expect(rows(page, 'genuine')).toHaveCount(3)

  await pane(page, 'genuine').locator('.select-handle').first().click()
  await page.keyboard.press('Backspace')
  expect(await groups(page)).toMatchObject({ genuine: ['Synthetic line end', 'Synthetic cleared'], trash: ['Synthetic selected'] })

  await rows(page, 'genuine').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Meta+Backspace')
  expect(await groups(page)).toMatchObject({ genuine: ['Synthetic cleared'], trash: ['Synthetic line end', 'Synthetic selected'] })

  await rows(page, 'genuine').first().click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  expect(await groups(page)).toMatchObject({ genuine: [], trash: ['Synthetic line end', 'Synthetic selected'] })

  // Deleting from Trash discards the idea.
  await card(page, 'trash').click()
  await pane(page, 'trash').locator('.select-handle').first().click()
  await page.keyboard.press('Backspace')
  expect(await groups(page)).toMatchObject({ trash: ['Synthetic selected'] })
})

test('the idea options menu copies, cuts and pastes ideas', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'The task options menu is phone-only')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page)
  await openView(page, 'Ideas')
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first', 'genuine')
    plannerStore.addIdea('Synthetic second', 'genuine')
  `)
  await card(page, 'genuine').click()
  const menuItem = async (text: string, action: string) => {
    await pane(page, 'genuine').getByRole('button', { name: `Task options for ${text}` }).first().click()
    await page.getByRole('menu', { name: `Options for ${text}` }).getByRole('menuitem', { name: action, exact: true }).click()
  }

  await menuItem('Synthetic first', 'Copy')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic first')
  await menuItem('Synthetic second', 'Paste')
  await expect.poll(async () => (await groups(page)).genuine).toEqual(['Synthetic first', 'Synthetic second', 'Synthetic first'])

  // Cut leaves the idea in Trash until it is pasted where it belongs.
  await menuItem('Synthetic second', 'Cut')
  await expect.poll(async () => (await groups(page)).trash).toEqual(['Synthetic second'])
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Synthetic second')
  await menuItem('Synthetic first', 'Paste')
  await expect.poll(async () => (await groups(page)).genuine).toEqual(['Synthetic first', 'Synthetic second', 'Synthetic first'])
})

test('Cmd+R folds focused and selected ideas, and returns focus from a child to its parent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    const parent = plannerStore.addIdea('Synthetic folding parent')
    const child = plannerStore.addIdea('Synthetic folding child')
    plannerStore.moveIdeaItem('bucket_proposition', child, parent, 'inside')
    plannerStore.addIdea('Synthetic leaf')
  `)
  await openView(page, 'Ideas')
  const parent = rows(page, 'proposition').filter({ hasText: 'Synthetic folding parent' })
  const child = rows(page, 'proposition').filter({ hasText: 'Synthetic folding child' })
  await parent.click()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(child).toHaveCount(0)
  await expect(parent).toBeFocused()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(child).toBeVisible()
  await child.click()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(child).toHaveCount(0)
  await expect(parent).toBeFocused()
  await pane(page, 'proposition').getByRole('listitem', { name: 'Plan item: Synthetic folding parent', exact: true }).getByRole('button', { name: 'Select item' }).click()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(child).toBeVisible()
  await expect(selectedRows(page, 'proposition')).toHaveCount(1)
  // A leaf still claims the shortcut without reloading.
  await rows(page, 'proposition').filter({ hasText: 'Synthetic leaf' }).click()
  await page.keyboard.press('ControlOrMeta+r')
  await expect(parent).toBeVisible()
  await expect(child).toBeVisible()
})

test('Add idea opens over the generation sorter and the idea joins the end of its queue', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)

  await generateDay(page)
  await expectIdea(page, 1, 2)
  await page.keyboard.press('Alt+A')
  const input = page.getByRole('textbox', { name: 'New idea' })
  await expect(input).toBeFocused()
  // Letters typed here are sort keys too; the sorter must ignore them.
  await page.keyboard.type('Synthetic tiny note')
  await page.keyboard.press('Enter')
  await expect(input).toBeHidden()
  await expectIdea(page, 1, 3)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic first')
  await expect(sorter(page).getByRole('button', { name: 'Back' })).toBeDisabled()

  // Back restores an earlier queue without dropping the added idea.
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 3)
  await page.keyboard.press('b')
  await expectIdea(page, 1, 3)
  for (const text of ['Synthetic first', 'Synthetic second', 'Synthetic tiny note']) {
    await expect(sorter(page).locator('.idea-sort-card')).toContainText(text)
    await page.keyboard.press('n')
    await page.keyboard.press('t')
  }
  await expect(sorter(page)).toBeHidden()
  expect(await groups(page)).toMatchObject({ proposition: [], trash: ['Synthetic tiny note', 'Synthetic second', 'Synthetic first'] })
})

test('ideas reaching Proposition Party any other way join the end of its sort', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)
  await openView(page, 'Ideas')
  await page.locator('.ideas-panel').getByRole('button', { name: 'Sort', exact: true }).click()
  await expectIdea(page, 1, 2)

  // As a recording, a multi-item paste or another device would add them.
  await storeCall(page, `plannerStore.importIdeas([
    { id: 'synthetic-pasted-a', text: 'Synthetic pasted A', html: 'Synthetic pasted A', done: false, children: [] },
    { id: 'synthetic-pasted-b', text: 'Synthetic pasted B', html: 'Synthetic pasted B', done: false, children: [] },
  ], 'proposition')`)
  await expectIdea(page, 1, 4)
  for (const text of ['Synthetic first', 'Synthetic second']) {
    await expect(sorter(page).locator('.idea-sort-card')).toContainText(text)
    await page.keyboard.press('n')
    await page.keyboard.press('t')
  }
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic pasted')
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic pasted')
  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expect(sorter(page)).toBeHidden()
  expect((await groups(page)).proposition).toEqual([])
})

test('Search opens over the idea sorter and keeps the letters typed into it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await storeCall(page, `
    plannerStore.addIdea('Synthetic first')
    plannerStore.addIdea('Synthetic second')
  `)

  await generateDay(page)
  await expectIdea(page, 1, 2)
  await page.keyboard.press('Alt+C')
  const search = page.getByRole('dialog', { name: 'Search Balance' })
  await expect(search).toBeVisible()
  // Letters typed here are sort keys too; the sorter must ignore them.
  await page.keyboard.type('nty')
  await expect(search.getByLabel('Search everything')).toHaveValue('nty')
  await page.keyboard.press('Escape')
  await expect(search).toBeHidden()
  await expectIdea(page, 1, 2)
  await expect(sorter(page).locator('.idea-sort-card')).toContainText('Synthetic first')
  expect(await groups(page)).toEqual({ proposition: ['Synthetic second', 'Synthetic first'] })

  // The shortcuts list owns the keyboard the same way.
  await page.keyboard.press('Shift+?')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts).toBeVisible()
  await page.keyboard.press('n')
  await page.keyboard.press('Escape')
  await expect(shortcuts).toBeHidden()
  await expectIdea(page, 1, 2)

  await page.keyboard.press('n')
  await page.keyboard.press('t')
  await expectIdea(page, 2, 2)
})

test('Option-G on the Ideas page opens the link at the mouse or caret', async ({ page }) => {
  await open(page)
  await storeCall(page, `
    const id = plannerStore.addIdea('Read alpha then beta.')
    let state
    plannerStore.subscribe(value => { state = value })()
    const group = state.ideaBuckets.find(group => group.kind === 'proposition')
    plannerStore.patchIdeaItem(group.id, id, {
      html: 'Read <a href="https://example.com/alpha">alpha</a> then <a href="https://example.com/beta">beta</a>.',
    })
  `)
  await page.evaluate(() => {
    ;(window as any).openedURLs = []
    window.open = ((url?: string | URL) => {
      ;(window as any).openedURLs.push(String(url))
      return null
    }) as typeof window.open
  })
  await openView(page, 'Ideas')
  const idea = rows(page, 'proposition').first()
  const opened = () => page.evaluate(() => (window as any).openedURLs)

  // Caret right after "beta", just before the full stop.
  await idea.click()
  await idea.evaluate((editor) => {
    const anchor = editor.querySelectorAll('a')[1]
    const range = document.createRange()
    range.setStartAfter(anchor)
    range.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  })
  await page.mouse.move(0, 0)
  await page.keyboard.press('Alt+g')
  await expect.poll(opened).toEqual(['https://example.com/beta'])
  await expect(idea).toHaveText('Read alpha then beta.')

  // Caret right before "alpha".
  await idea.evaluate((editor) => {
    const range = document.createRange()
    range.setStartBefore(editor.querySelector('a')!)
    range.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  })
  await page.clock.fastForward(600)
  await page.keyboard.press('Alt+g')
  await expect.poll(opened).toEqual(['https://example.com/beta', 'https://example.com/alpha'])

  // The mouse over a link wins over the caret.
  await idea.getByRole('link', { name: 'beta' }).hover()
  await page.clock.fastForward(600)
  await page.keyboard.press('Alt+g')
  await expect.poll(opened).toEqual(['https://example.com/beta', 'https://example.com/alpha', 'https://example.com/beta'])
})

test('ideas select by dragging or Shift+arrows, and move or delete together', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Pointer and keyboard selection are desktop flows')
  await open(page)
  await storeCall(page, `
    for (const name of ['first', 'second', 'third', 'fourth']) plannerStore.addIdea('Synthetic ' + name, 'genuine')
  `)
  await openView(page, 'Ideas')
  await card(page, 'genuine').click()
  const ideaRows = pane(page, 'genuine').locator('[data-plan-item-id]')
  const selectedTexts = () => pane(page, 'genuine').locator('[data-plan-item-id].selected [data-plan-text-input]').allTextContents()

  // Dragging from one handle to another row selects the range.
  const handle = ideaRows.nth(0).locator('.select-handle')
  const handleBox = (await handle.boundingBox())!
  const thirdBox = (await ideaRows.nth(2).boundingBox())!
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(thirdBox.x + thirdBox.width / 2, thirdBox.y + thirdBox.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(selectedTexts).toEqual(['Synthetic first', 'Synthetic second', 'Synthetic third'])

  // Shift+Up shrinks the range from its free end.
  await page.keyboard.press('Shift+ArrowUp')
  await expect.poll(selectedTexts).toEqual(['Synthetic first', 'Synthetic second'])

  // Cmd+Shift+Up from an idea's text selects it and the idea above.
  await rows(page, 'genuine').nth(3).click()
  await expect.poll(selectedTexts).toEqual([])
  await page.keyboard.press('Meta+Shift+ArrowUp')
  await expect.poll(selectedTexts).toEqual(['Synthetic third', 'Synthetic fourth'])
  await page.keyboard.press('Meta+Shift+ArrowUp')
  await expect.poll(selectedTexts).toEqual(['Synthetic second', 'Synthetic third', 'Synthetic fourth'])

  // The selection moves as one step, and one undo brings it back.
  await page.keyboard.press('p')
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic first'], possible: ['Synthetic second', 'Synthetic third', 'Synthetic fourth'] })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic first', 'Synthetic second', 'Synthetic third', 'Synthetic fourth'] })

  await ideaRows.nth(0).locator('.select-handle').click()
  await ideaRows.nth(1).locator('.select-handle').click({ modifiers: ['Shift'] })
  await page.keyboard.press('Backspace')
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic third', 'Synthetic fourth'], trash: ['Synthetic first', 'Synthetic second'] })
})

test('dragging an idea onto a group card moves it, with its selection and unlock delay', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Drag handles are pointer-driven on desktop')
  await open(page)
  await storeCall(page, `
    for (const name of ['alpha', 'beta']) plannerStore.addIdea('Synthetic ' + name, 'proposition')
    for (const name of ['first', 'second', 'third']) plannerStore.addIdea('Synthetic ' + name, 'genuine')
  `)
  await openView(page, 'Ideas')
  await card(page, 'proposition').click()
  const row = (kind: string, text: string) => pane(page, kind).locator('[data-plan-item-id]').filter({ has: page.locator('[data-plan-text-input]', { hasText: text }) }).first()

  async function dragTo(kind: string, text: string, target: string, beforeDrop?: () => Promise<void>) {
    const source = row(kind, text)
    await source.hover()
    const handle = (await source.locator('.drag-handle').first().boundingBox())!
    const destination = (await card(page, target).boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 8 })
    await expect(card(page, target)).toHaveClass(/drop-external/)
    await beforeDrop?.()
    await page.mouse.up()
  }

  // Leaving Proposition Party keeps its unlock delay, counted from the drag's start.
  await dragTo('proposition', 'Synthetic alpha', 'genuine')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: expect.arrayContaining(['Synthetic alpha']) })
  await dragTo('proposition', 'Synthetic alpha', 'genuine', () => page.clock.runFor(3_100))
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic first', 'Synthetic second', 'Synthetic third', 'Synthetic alpha'] })
  await dragTo('proposition', 'Synthetic beta', 'trash')
  await expect.poll(() => groups(page)).toMatchObject({ proposition: [], trash: ['Synthetic beta'] })

  // Dragging a selected idea carries the whole selection, as one undo step.
  await card(page, 'genuine').click()
  await row('genuine', 'Synthetic first').locator('.select-handle').click()
  await row('genuine', 'Synthetic second').locator('.select-handle').click({ modifiers: ['Shift'] })
  await dragTo('genuine', 'Synthetic second', 'possible')
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic third', 'Synthetic alpha'], possible: ['Synthetic first', 'Synthetic second'] })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => groups(page)).toMatchObject({ genuine: ['Synthetic first', 'Synthetic second', 'Synthetic third', 'Synthetic alpha'] })
  expect((await groups(page)).possible ?? []).toEqual([])
})

test('closing Import with Escape keeps the list for next time; Cancel discards it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Keyboard flow is covered on desktop')
  await open(page)
  await openView(page, 'Ideas')
  const list = page.getByRole('textbox', { name: 'Ideas to import' })
  const importRows = list.locator('.note-text')
  await openImport(page)
  await pasteImport(page, '', '- Synthetic one\n- Synthetic two')
  await expect(importRows).toHaveText(['Synthetic one', 'Synthetic two'])
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await openImport(page)
  await expect(importRows).toHaveText(['Synthetic one', 'Synthetic two'])
  await page.getByRole('dialog', { name: 'Import to Backlog' }).getByRole('button', { name: 'Cancel' }).click()
  await openImport(page)
  await expect(importRows).toHaveText([''])
})
