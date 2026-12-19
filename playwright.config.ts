import { defineConfig, devices } from '@playwright/test'

const port = process.env.PLAYWRIGHT_PORT ?? '5123'
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './tests/visual',
  outputDir: './artifacts/playwright',
  fullyParallel: false,
  // Agent sessions share one dev machine; CI keeps Playwright's default parallelism.
  workers: process.env.CI ? undefined : 1,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port}`,
    env: { VITE_BALANCE_START_VIEW: 'today' },
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    { name: 'webkit-days', testMatch: /(?:day(?:-generation|-editor-cache)|list-overlay-edit|ideas-trash|sticky-parents(?:-wrapped)?|task-alt-move)\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-notes', testMatch: /(?:notes(?:-paragraph-audit|-import)?|selection-quotes)\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-project-sort', testMatch: /project-sort-tabletop\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-images', testMatch: /images\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-copy', testMatch: /copy-code\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-quiz', testMatch: /(?:metric|day)-quiz\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-document-find', testMatch: /document-find\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 820 },
      },
    },
    {
      name: 'mobile',
      use: {
        ...devices['Pixel 7'],
      },
    },
  ],
})
