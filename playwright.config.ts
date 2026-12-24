import { defineConfig, devices } from '@playwright/test'
import { browserFiles, chromiumOnly } from './scripts/browser-files.ts'

import { selectedFiles } from './scripts/ci-files.ts'

const files = selectedFiles()
const port = Number(process.env.PUREJSIMAGE_BROWSER_PORT ?? '4173')
const suite = process.env.PUREJSIMAGE_BROWSER_SUITE
const fullBrowserRun = Boolean(process.env.CI) || process.env.PUREJSIMAGE_BROWSER_FULL === '1'
function specs(suite?: string) {
  const selection = browserFiles(suite)
  if (files) selection.testMatch = [...files].map((file) => `**/${file}`)
  return selection
}
const nonChromium = specs(suite ?? (fullBrowserRun ? undefined : 'compatibility'))
nonChromium.testIgnore.push(...chromiumOnly)

export default defineConfig({
  testDir: './browser-tests',
  ...specs(suite),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: suite === 'photos' ? 1 : process.env.CI ? 4 : '50%',
  reporter: process.env.PJI_RECORD ? [['line'], ['./scripts/ci-skipped.ts']] : 'line',
  timeout: 120_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: { chromiumSandbox: true },
      },
    },
    {
      name: 'firefox',
      ...nonChromium,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      ...nonChromium,
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    env: process.env.PJI_RECORD ? { PJI_SERVER: `${process.env.PJI_RECORD}-server.json` } : {},
    command:
      suite === 'photos'
        ? 'node scripts/serve-browser-photos.ts'
        : 'node scripts/serve-browser-tests.ts',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
