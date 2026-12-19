import { expect, test, type Page } from '@playwright/test'
import { openView, skipCalendarCheck } from '../helpers/navigation'

test.beforeEach(({ page }) => skipCalendarCheck(page))

const clipboardText = (page: Page) => page.evaluate(() => navigator.clipboard.readText())

async function openDay(page: Page, rows: { text: string; html: string }[]) {
  await page.goto('/')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate((rows) => {
    localStorage.clear()
    const date = new Date().toISOString().slice(0, 10)
    localStorage.setItem('balance.appState.v1', JSON.stringify({
      schemaVersion: 1, deviceId: 'copy-code-test', localSequence: 0, historyRevision: 0,
      activePlanDate: date, templates: [], operations: [],
      plans: [{ id: 'copy-code-plan', date, dailyReminder: '', items: rows.map((row, index) => ({
        id: `row-${index}`, ...row, children: [], done: false, startMinutes: null, endMinutes: null,
      })) }],
    }))
  }, rows)
  await page.reload()
}

test('copied tasks keep backticks around code and paste back as code', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop keyboard clipboard')
  await openDay(page, [
    { text: 'Run pnpm test[0] now', html: 'Run <code><strong>pnpm</strong> test[0]</code> now' },
    { text: 'Second', html: 'Second' },
  ])
  const tasks = page.locator('[data-plan-text-input]')
  await page.getByRole('button', { name: 'Select item' }).filter({ visible: true }).first().click()
  await page.keyboard.press('Meta+C')
  await expect.poll(() => clipboardText(page)).toBe('Run `pnpm test[0]` now')

  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Meta+C')
  await expect.poll(() => clipboardText(page)).toBe('<balance>\n- Run `pnpm test[0]` now\n- Second\n</balance>')

  // Reload drops the structured clipboard, so only the text is pasted.
  await page.reload()
  await tasks.last().focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Meta+V')
  await expect(tasks).toHaveCount(4)
  await expect(tasks.locator('code')).toHaveText(['pnpm test[0]', 'pnpm test[0]'])
})

test('selected task text keeps backticks when copied or cut', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop keyboard clipboard')
  await openDay(page, [{ text: 'Run pnpm test now', html: 'Run <code>pnpm test</code> now<br>then rest' }])
  const task = page.locator('[data-plan-text-input]').first()
  await task.focus()
  await task.evaluate((element) => document.getSelection()!.selectAllChildren(element))
  await page.keyboard.press('Meta+C')
  await expect.poll(() => clipboardText(page)).toBe('Run `pnpm test` now\nthen rest')

  // Part of the code, with the selection entirely inside it.
  await task.locator('code').evaluate((code) => document.getSelection()!.setBaseAndExtent(code.firstChild!, 0, code.firstChild!, 4))
  await page.keyboard.press('Meta+X')
  await expect.poll(() => clipboardText(page)).toBe('`pnpm`')
  expect(await page.evaluate(async () => (await (await navigator.clipboard.read())[0].getType('text/html')).text())).toMatch(/<code[ >]/)
  await expect(task.locator('code')).toHaveText(/^\s*test$/)
  await page.keyboard.press('Meta+Z')
  await expect(task.locator('code')).toHaveText(['pnpm test'])
})

test('copied list and day rows keep backticks around code', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop keyboard clipboard')
  await page.goto('/')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  for (const [view, button, selector] of [
    ['Lists', 'New list', '[data-list-template-text-input]'],
    ['Days', 'New day', '[data-template-option-text-input]'],
  ] as const) {
    await openView(page, view)
    await page.getByRole('button', { name: button, exact: true }).last().click()
    const input = page.locator(selector).first()
    await input.fill('')
    await page.keyboard.type(`${view} \`pnpm test\` now`)
    await expect(input.locator('code')).toHaveText('pnpm test')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Meta+C')
    await expect.poll(() => clipboardText(page)).toContain(`${view} \`pnpm test\` now`)
  }
})

test('code in portable task text survives awkward characters', async ({ page }) => {
  await page.goto('/')
  const rows = [
    '<code>a[0] \\n</code> and [b] `c',
    '<code>echo `date`</code>',
    '<a href="https://example.com/" target="_blank" rel="noreferrer">see <code>x]y</code></a> end',
    '<code>one<br>two</code>',
  ]
  const result = await page.evaluate(async (rows) => {
    // @ts-expect-error Loaded by the test Vite server.
    const { parsePlainTaskClipboard, planItemsClipboardText } = await import('/src/lib/taskClipboard.ts')
    const text = planItemsClipboardText(rows.map((html) => ({ html, text: '', children: [] })), true)
    return { text, html: parsePlainTaskClipboard(text).map((item: any) => item.html) }
  }, rows)
  expect(result.html).toEqual(rows)
  expect(result.text).toContain('- `a[0] \\n` and \\[b\\] \\`c\n- `` echo `date` ``\n')
})

test('selected read-only text keeps backticks, and other code elements copy as is', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.app-shell, main').first()).toBeVisible()
  const copy = (html: string) => page.evaluate((html) => {
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.append(host)
    document.getSelection()!.selectAllChildren(host)
    const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })
    host.dispatchEvent(event)
    host.remove()
    return { handled: event.defaultPrevented, text: event.clipboardData!.getData('text/plain') }
  }, html)
  expect(await copy('<div>Run <code>pnpm test</code></div><div><span style="-webkit-user-select:none;user-select:none">•</span>Next</div>'))
    .toEqual({ handled: true, text: 'Run `pnpm test`\nNext' })
  expect((await copy('<div><code class="sync-code">pairing</code></div>')).handled).toBe(false)
})

test('a task copied with code stays formatted everywhere inside Balance', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop keyboard clipboard')
  await openDay(page, [{ text: 'Run pnpm test nowthen rest', html: '<strong>Run</strong> <code>pnpm test</code> now<br>then <code>rest</code>' }])
  await page.getByRole('button', { name: 'Select item' }).filter({ visible: true }).first().click()
  await page.keyboard.press('Meta+C')
  await expect.poll(() => clipboardText(page)).toBe('Run `pnpm test` now\nthen `rest`')

  await openView(page, 'Notes')
  await page.getByRole('button', { name: '+ New note' }).click()
  await page.locator('[data-note-text-input]').focus()
  await page.keyboard.press('Meta+V')
  const rows = page.locator('.note-text')
  await expect(rows).toHaveText(['Run pnpm test now', 'then rest'])
  await expect(rows.locator('code')).toHaveText(['pnpm test', 'rest'])
  await expect(rows.first().locator('strong')).toHaveText('Run')

  // Matching style drops the bold but keeps the code.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Meta+Alt+Shift+V')
  await expect(rows.locator('code')).toHaveText(['pnpm test', 'rest', 'pnpm test', 'rest'])
  await expect(rows.locator('strong')).toHaveCount(1)

  // A title can't hold code, so it gets neither formatting nor backticks.
  const title = page.locator('textarea.note-title')
  await title.fill('')
  await title.press('Meta+V')
  await expect(title).toHaveValue(/^Run pnpm test now\sthen rest$/)

  // The same characters from another app are plain text.
  await page.evaluate(() => navigator.clipboard.writeText('Other `app` text'))
  await title.fill('')
  await title.press('Meta+V')
  await expect(title).toHaveValue('Other `app` text')
})

test('selected code stays formatted when pasted over another task', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop keyboard clipboard')
  await openDay(page, [{ text: 'Run pnpm test', html: 'Run <code>pnpm test</code>' }, { text: 'Then ', html: 'Then ' }])
  const tasks = page.locator('[data-plan-text-input]')
  await tasks.first().focus()
  await tasks.first().evaluate((element) => document.getSelection()!.selectAllChildren(element))
  await page.keyboard.press('Meta+C')
  await expect.poll(() => clipboardText(page)).toBe('Run `pnpm test`')
  await tasks.last().focus()
  await page.keyboard.press('End')
  for (const [index, keys] of ['Meta+V', 'Meta+Alt+Shift+V'].entries()) {
    await page.keyboard.press(keys)
    await expect(tasks.last().locator('code')).toHaveCount(index + 1)
    await expect(tasks.last()).not.toContainText('`')
  }
})

test('copied code imports as formatted ideas', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const { rememberCopiedCode } = await load('/src/lib/copiedCode.ts')
    const { parseIdeaImport, parseSingleIdea } = await load('/src/lib/ideas.ts')
    const text = '- Run `a < b`\n  - then `c`'
    const shape = (items: any[]): unknown => items.map((item) => [item.text, item.html, shape(item.children)])
    const outside = shape(parseSingleIdea('Run `x`'))
    rememberCopiedCode(text)
    const tree = shape(parseIdeaImport('', text))
    const single = shape(parseSingleIdea(text))
    rememberCopiedCode('`one\ntwo`')
    return { outside, tree, single, split: shape(parseIdeaImport('', '`one\ntwo`')) }
  })
  expect(result).toEqual({
    outside: [['Run `x`', 'Run `x`', []]],
    tree: [['Run a < b', 'Run <code>a &lt; b</code>', [['then c', 'then <code>c</code>', []]]]],
    single: [['Run a < b then c', 'Run <code>a &lt; b</code> then <code>c</code>', []]],
    split: [['one', '<code>one</code>', []], ['two', '<code>two</code>', []]],
  })
})
