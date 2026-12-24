import { expect, test } from '@playwright/test'

test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' })

test('quitting the blocked app closes the quiz it asked for, but not one opened by hand', async ({ page }) => {
  await page.addInitScript(() => {
    const runtime = window as any
    runtime.isTauri = true
    const callbacks = new Map<number, (event: unknown) => void>()
    const listeners: { event: string; handler: number }[] = []
    runtime.__emit = (event: string, payload: unknown) => listeners.filter(l => l.event === event)
      .forEach(l => callbacks.get(l.handler)?.({ event, id: l.handler, payload }))
    runtime.__listening = (event: string) => listeners.some(l => l.event === event)
    runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    runtime.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'situate' }, currentWebview: { label: 'situate' } },
      transformCallback: (callback: (event: unknown) => void) => { callbacks.set(callbacks.size + 1, callback); return callbacks.size },
      unregisterCallback: () => {},
      invoke: async (command: string, args: any) => {
        if (command === 'plugin:event|listen') { listeners.push(args); return args.handler }
        return null
      },
    }
  })
  await page.goto('/situate.html')
  await expect.poll(() => page.evaluate(() => (window as any).__listening('situate-widget'))).toBe(true)
  const emit = (event: string, payload?: string) => page.evaluate(([event, payload]) => (window as any).__emit(event, payload), [event, payload])
  const quiz = page.getByRole('dialog', { name: 'Dolo quiz', exact: true })
  await emit('situate-widget', 'balance://situate?mode=dolo&from=Synthetic%20app')
  await expect(quiz.getByText('Opened Synthetic app')).toBeVisible()
  await emit('situate-app-quit')
  await expect(quiz).toBeHidden()
  await page.getByRole('button', { name: /^Dolo/ }).click()
  await expect(quiz).toBeVisible()
  await emit('situate-app-quit')
  await page.waitForTimeout(300)
  await expect(quiz).toBeVisible()
})
