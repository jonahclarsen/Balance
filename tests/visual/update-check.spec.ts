import { expect, test } from '@playwright/test'
import { openView } from '../helpers/navigation'

test('Settings checks for updates on request', async ({ page }) => {
  await page.addInitScript(() => {
    const runtime = window as any
    runtime.isTauri = true
    runtime.__checks = 0
    runtime.__opened = []
    runtime.__installed = []
    runtime.__updateResults = [
      null,
      new Error('Could not check GitHub Releases: offline'),
      { version: '99.0.0', url: 'https://github.invalid/releases/latest' },
    ]
    runtime.__callbacks = []
    runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined }
    runtime.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (callback: (event: unknown) => void) => {
        runtime.__callbacks.push(callback)
        return runtime.__callbacks.length - 1
      },
      invoke: async (command: string, args: any) => {
        switch (command) {
          case 'plugin:event|listen': return 1
          case 'check_for_update': {
            const result = runtime.__updateResults[runtime.__checks++]
            if (result instanceof Error) throw result.message
            return result
          }
          case 'install_android_update': runtime.__installed.push(args.version); return null
          case 'open_external_url': runtime.__opened.push(args.url); return null
          case 'get_recovery_key_status': return { confirmed: true, recoveryKey: null, databasePath: '/tmp/synthetic.sqlite3' }
          case 'get_sync_settings': return { enabled: false, pairingCode: null, relayUrl: '' }
          case 'pending_deep_links': return []
          case 'build_info': return { version: '1.0.0', commit: 'synthetic' }
          case 'get_export_settings': return { exportDirectory: '/tmp', defaultExportDirectory: '/tmp', usesDefaultExportDirectory: true }
          case 'get_database_maintenance_status': return { due: false }
          default: return null
        }
      },
    }
  })
  await page.goto('/')
  await openView(page, 'Settings')
  const about = page.locator('[data-cp="about"]')
  await expect(about).toContainText('Balance 1.0.0')

  await about.getByRole('button', { name: 'Check for updates' }).click()
  await expect(about.getByRole('button', { name: 'Up to date' })).toBeVisible()

  await about.getByRole('button', { name: 'Up to date' }).click()
  await expect(about).toContainText('Could not check GitHub Releases: offline')

  await about.getByRole('button', { name: 'Check for updates' }).click()
  await about.getByRole('button', { name: 'Update to 99.0.0' }).click()
  const android = await page.evaluate(() => /android/i.test(navigator.userAgent))
  if (android) {
    await expect.poll(() => page.evaluate(() => (window as any).__installed)).toEqual(['99.0.0'])
  } else {
    await expect.poll(() => page.evaluate(() => (window as any).__opened)).toEqual(['https://github.invalid/releases/latest'])
  }
})
