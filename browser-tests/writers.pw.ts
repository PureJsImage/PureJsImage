import { expect, type Page, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const writers: typeof import('../tests/helpers/browser-writer-output.ts')

async function writeInPage(page: Page, address: string) {
  // Browser files need a page with an address.
  await page.route('**/writers-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Writers</title>' }),
  )
  await page.goto(address)
  await loadBundles(page, { writers: 'tests/helpers/browser-writer-output.ts' })
  return page.evaluate(() => writers.writeToBrowserFile())
}

test('a writer replaces earlier bytes of a file in the browser', async ({
  baseURL,
  browserName,
  page,
  playwright,
}, info) => {
  const address = new URL('/writers-test', baseURL).href
  const expected = { passes: 2, header: [73, 73, 42, 0, 8, 0, 0, 0], equal: true }
  if (browserName !== 'webkit') {
    expect(await writeInPage(page, address)).toEqual(expected)
    return
  }
  // WebKit has no private file storage without a profile on disk.
  const context = await playwright.webkit.launchPersistentContext(info.outputPath('profile'))
  try {
    expect(await writeInPage(await context.newPage(), address)).toEqual(expected)
  } finally {
    await context.close()
  }
})
