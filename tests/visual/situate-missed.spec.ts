import { test, expect, type Page } from '@playwright/test'
import { openView } from '../helpers/navigation'
test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' })

// Synthetic archive rows only; the real archive never reaches browser tests.
async function setup(page: Page) {
  await page.clock.install({ time: new Date(2026, 9, 17, 12) })
  await page.addInitScript(() => {
    const runtime = window as any
    const at = new Date(2026, 9, 17, 11, 30).getTime()
    runtime.__opened = []
    runtime.__queries = []
    runtime.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        if (command !== 'situate_notifications') throw new Error('Not available in this fixture')
        if (args.action === 'open') { runtime.__opened.push(args.query.id); return {} }
        runtime.__queries.push(args.query)
        const rows = [
          { id: 3, app: 'com.whatsapp', appName: 'WhatsApp', blockedModes: ['dolo'], title: 'Sam', text: 'Dinner at 7?', received: at + 2 },
          { id: 2, app: 'com.discord', appName: 'Discord', blockedModes: ['dolo'], title: 'server', text: 'ping', received: at + 1 },
          { id: 1, app: 'com.instagram.android', appName: 'Instagram', blockedModes: ['dolo'], title: 'Alex', text: 'liked your post', received: at },
        ].filter(r => r.received >= args.query.since)
        return { rows, hasMore: false, apps: [] }
      },
    }
  })
  await page.goto('/')
  await openView(page, 'Situate')
}
async function passDolo(page: Page) {
  await page.getByRole('button', { name: 'Turn off Dolo', exact: true }).click()
  const quiz = page.getByRole('dialog', { name: 'Dolo quiz', exact: true })
  await quiz.getByRole('button', { name: 'Yes', exact: true }).click()
  await quiz.getByRole('button', { name: '5 min', exact: true }).click()
  await expect(quiz).toBeHidden()
}

test('turning off a mode offers what it silenced, without Discord, once', async ({ page }) => {
  await setup(page)
  await passDolo(page)
  const ask = page.getByRole('dialog', { name: '2 missed', exact: true })
  await ask.getByRole('button', { name: 'Show', exact: true }).click()
  const list = page.getByRole('dialog', { name: 'Missed during Dolo', exact: true })
  await expect(list.getByRole('heading', { name: 'WhatsApp' })).toBeVisible()
  await expect(list.getByRole('heading', { name: 'Instagram' })).toBeVisible()
  await expect(list.getByText('ping')).toHaveCount(0)
  await list.getByRole('button', { name: /Dinner at 7/ }).click()
  expect(await page.evaluate(() => (window as any).__opened)).toEqual([3])
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()

  // Already offered: the next pass in the same period has nothing new.
  await page.clock.fastForward(300001)
  await expect(page.getByRole('button', { name: 'Turn off Dolo', exact: true })).toBeVisible()
  await passDolo(page)
  await expect.poll(() => page.evaluate(() => (window as any).__queries.length)).toBe(2)
  await expect(page.getByRole('dialog', { name: /missed/ })).toHaveCount(0)
})

test('skipping the offer closes it', async ({ page }) => {
  await setup(page)
  await passDolo(page)
  const ask = page.getByRole('dialog', { name: '2 missed', exact: true })
  await ask.getByRole('button', { name: 'Skip', exact: true }).click()
  await expect(ask).toBeHidden()
})

test('the offer closes after one minute', async ({ page }) => {
  await setup(page)
  await passDolo(page)
  const ask = page.getByRole('dialog', { name: '2 missed', exact: true })
  await expect(ask).toBeVisible()
  await page.clock.fastForward(58_000)
  await expect(ask).toBeVisible()
  await page.clock.fastForward(2_000)
  await expect(ask).toBeHidden()
})

test('the list gets a fresh minute when opened', async ({ page }) => {
  await setup(page)
  await passDolo(page)
  const ask = page.getByRole('dialog', { name: '2 missed', exact: true })
  await expect(ask).toBeVisible()
  await page.clock.fastForward(55_000)
  await ask.getByRole('button', { name: 'Show', exact: true }).click()
  const list = page.getByRole('dialog', { name: 'Missed during Dolo', exact: true })
  await expect(list).toBeVisible()
  await page.clock.fastForward(58_000)
  await expect(list).toBeVisible()
  await page.clock.fastForward(2_000)
  await expect(list).toBeHidden()
})
