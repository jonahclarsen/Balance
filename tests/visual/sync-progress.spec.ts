import { expect, test, type Page } from '@playwright/test'

// A synthetic relay pass that stays open while the test reports download
// progress through the native event, as the Rust client does.
async function start(page: Page) {
  await page.addInitScript(() => {
    const runtime = window as any
    const callbacks = new Map<number, (event: unknown) => void>()
    let callbackId = 0
    runtime.isTauri = true
    runtime.__progressListeners = []
    runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    runtime.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (callback: (event: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId },
      unregisterCallback: () => {},
      invoke: async (command: string, args: any) => {
        if (command === 'plugin:event|listen') {
          if (args.event === 'balance-sync-progress') {
            runtime.__progressListeners.push((payload: unknown) => callbacks.get(args.handler)?.({ event: args.event, id: 1, payload }))
          }
          return args.handler
        }
        if (command === 'read_app_state_changes') {
          const plannerPath = '/src/lib/planner.ts'
          const { createInitialState } = await import(/* @vite-ignore */ plannerPath)
          return { state: { ...createInitialState(), canRedo: false } }
        }
        if (command === 'get_sync_settings') return { enabled: true, pairingCode: 'synthetic-pairing', relayUrl: 'https://relay.invalid/secret' }
        if (command === 'get_sync_network_offline') return false
        if (command === 'sync_relay_once') {
          return new Promise((resolve) => {
            runtime.__finishSync = () => resolve({
              pulledOperations: 0, pushedOperations: 0, stateChanged: false, checkpointCommitted: false, epoch: 'e', latestSequence: 0,
            })
          })
        }
        if (command === 'get_database_maintenance_status') return { due: false }
        if (command === 'get_recovery_key_status') return { confirmed: true, recoveryKey: null, databasePath: '/synthetic.sqlite3' }
        if (command === 'build_info') return { version: 'test', commit: 'test' }
        return null
      },
    }
  })
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishSync), { timeout: 10_000 }).toBe('function')
}

const report = (page: Page, receivedBytes: number, expectedBytes: number) =>
  page.evaluate(({ receivedBytes, expectedBytes }) => {
    for (const deliver of (window as any).__progressListeners) deliver({ receivedBytes, expectedBytes })
  }, { receivedBytes, expectedBytes })

test('a large download shows its progress until the pass ends', async ({ page }) => {
  await start(page)
  const indicator = page.getByRole('status', { name: /Sync status/ })
  await report(page, 3_200_000, 15_000_000)
  await expect(indicator).toHaveText('Syncing 21%')
  // A larger total found mid-pass never moves the percent back.
  await report(page, 4_000_000, 30_000_000)
  await expect(indicator).toHaveText('Syncing 21%')
  await report(page, 24_000_000, 30_000_000)
  await expect(indicator).toHaveText('Syncing 80%')
  await page.evaluate(() => (window as any).__finishSync())
  await expect(indicator).toBeHidden()
})
