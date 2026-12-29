import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'

test('the tiled sample reads four exact byte ranges and preserves 16-bit values', async ({
  page,
  request,
}) => {
  const fixture = await (await request.get('/xray/tiles.tif')).body()
  expect(createHash('sha256').update(fixture).digest('hex')).toBe(
    '750c358c080db3ff27b28976e50a8a9f6c1c48892ff8a0feb5e99ca37f9a124a',
  )
  await page.goto('/xray/')
  await page.locator('#xray-tiles').press('Enter')
  await expect(page.locator('#xray-status')).toContainText('Fetched 14,494 of 664,517 bytes.')
  await expect(page.locator('#xray-total')).toContainText('4 repeated bytes')
  await expect(page.locator('#xray-values')).toContainText(
    '4,096 16-bit values sum to 137,226,496. The largest is 35,092.',
  )
  await page.keyboard.press('Tab')
  await expect(page.locator('#xray-region summary')).toBeFocused()
  await page.keyboard.press('Enter')
  const ranges = page.locator('#xray-ranges')
  await expect(ranges).toBeVisible()
  expect((await ranges.innerText()).split('\n').sort()).toEqual([
    'bytes=0-3  (4 bytes)',
    'bytes=0-4095  (4,096 bytes)',
    'bytes=309906-315103  (5,198 bytes)',
    'bytes=351488-356683  (5,196 bytes)',
  ])
  await page.locator('#xray-sample').press('Enter')
  await expect(page.locator('#xray-region')).toBeHidden()
})

for (const width of [390, 1280]) {
  test(`keyboard navigation, history and lazy loading at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const errors: string[] = []
    const early: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
    page.on('request', (request) => {
      if (
        /xray-worker|tiles\.tif|geyser|image-memory-worker|results\.json|ome-zarr-open-graph\.png/.test(
          request.url(),
        )
      )
        early.push(request.url())
    })
    const check = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      const focused = page.locator(':focus-visible')
      await expect(focused).toHaveCount(1)
      await expect(focused).not.toHaveCSS('outline-style', 'none')
    }
    await page.goto('/xray/')
    await page.locator('#xray-sample').focus()
    await page.keyboard.press('Tab')
    await expect(page.locator('#xray-tiles')).toBeFocused()
    await check()
    await page.goto('/benchmarks/memory/')
    await page.locator('#task').focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.locator('#thumbnail')).toBeVisible()
    await page.keyboard.press('Tab')
    await check()
    await page.locator('main a[href="/tools/image-memory-calculator/#live"]').press('Enter')
    await expect(page.locator('#memory-live')).toBeVisible()
    await page.locator('#memory-limit').focus()
    await page.keyboard.press('Tab')
    await check()
    await page.goBack()
    await expect(page.locator('#thumbnail')).toBeVisible()
    await page.goForward()
    await expect(page.locator('#memory-status')).toHaveAttribute('role', 'status')
    expect(early).toEqual([])
    expect(errors).toEqual([])
  })
}

test('links to the demo and matrix from each entry point', async ({ request }) => {
  for (const route of ['/', '/performance/', '/tools/', '/guides/isolates/']) {
    const html = await (await request.get(route)).text()
    expect(html).toContain('href="/tools/image-memory-calculator/#live"')
    expect(html).toContain('href="/benchmarks/memory/')
  }
})

test('finds runtime memory and keeps both upload downloads in the article on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(
    page.locator('.hero-actions a[href="/tools/image-memory-calculator/#live"]'),
  ).toBeVisible()
  await page.locator('[data-open-search]').click()
  await page.locator('#docs-search input').fill('runtime memory')
  await expect(page.locator('#docs-search a[href="/benchmarks/memory/"]')).toBeVisible()
  await page.goto('/guides/image-memory/#resize-an-upload')
  for (const name of ['photo.mjs', 'geyser.jpg']) {
    await expect(page.locator(`article a[download="${name}"]`)).toBeInViewport()
  }
})
