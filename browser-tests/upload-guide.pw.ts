import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

test('a JPEG fits the chosen limit and only the sample records a demo event', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'gtag', {
      value: (...args: unknown[]) => {
        const log = document.createElement('meta')
        log.name = 'recorded-event'
        log.content = JSON.stringify(args)
        document.head.append(log)
      },
    })
  })
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.goto('/homepage.html')
  const photo = await page
    .locator('#faithful-sample')
    .evaluate((link: HTMLAnchorElement) => link.href)
  expect(requests).not.toContain(photo)
  await page.getByRole('link', { name: 'Try Old Faithful' }).press('Enter')
  const download = page.locator('#faithful-save')
  await expect(download).toBeVisible({ timeout: 20_000 })
  expect(requests).toContain(photo)
  const result = page.locator('#faithful-result')
  await expect(result).toBeVisible()
  const size = await download.evaluate(
    async (link: HTMLAnchorElement) => (await (await fetch(link.href)).blob()).size,
  )
  expect(size).toBeGreaterThan(0)
  expect(size).toBeLessThanOrEqual(100_000)
  await expect(page.locator('#faithful-after')).toContainText(size.toLocaleString('en-US'))
  await page.locator('#faithful-before').press('Enter')
  await expect(result).toBeHidden()
  await expect(page.locator('#faithful-original')).toHaveAttribute('src', /^blob:/)
  await page.selectOption('#faithful-limit', '50000')
  await expect(download).not.toHaveAttribute('href', /.+/)
  await expect(page.locator('#faithful-code')).toContainText('compressPhoto(file, 50_000)')
  await page.locator('.upload-example a[href="/compress-image-before-upload/#try"]').press('Enter')
  await expect(page).toHaveURL(/\/compress-image-before-upload\/#try$/u)
  await page.evaluate(() => history.replaceState(null, '', '?private=do-not-log#try'))
  const run = page.locator('#upload-run')
  const save = page.locator('#upload-save')
  const events = page.locator('meta[name="recorded-event"]')
  await expect(events).toHaveCount(0)
  await run.click()
  await expect(save).toBeVisible({ timeout: 20_000 })
  const output = await page.evaluate(async () => {
    const link = document.querySelector('#upload-save')
    const preview = document.querySelector('#upload-preview')
    if (!(link instanceof HTMLAnchorElement && preview instanceof HTMLImageElement))
      throw new Error('Missing upload example')
    const blob = await (await fetch(link.href)).blob()
    return {
      size: blob.size,
      type: blob.type,
      dimensions: [preview.naturalWidth, preview.naturalHeight],
      fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    }
  })
  expect(output.size).toBeLessThanOrEqual(100_000)
  expect(output).toMatchObject({ type: 'image/jpeg', dimensions: [640, 395], fits: true })
  await expect(page.locator('#upload-status')).toContainText(output.size.toLocaleString('en-US'))
  await expect(page.locator('.compressor a[href="/recipes/upload.md"]')).toBeVisible()
  await expect(page.locator('.compressor a[href="#browser"]')).toBeVisible()
  await expect(page.locator('#compress-handler')).toContainText('compressPhoto(file, 100_000)')
  await expect(events).toHaveAttribute(
    'content',
    JSON.stringify(['event', 'demo_success', { page_path: '/compress-image-before-upload/' }]),
  )

  const picker = page.locator('#upload-file')
  await picker.setInputFiles('docs-astro/public/assets/readme/scientific-explorer.jpg')
  await expect(save).not.toHaveAttribute('href', /.+/)
  await page.selectOption('#upload-limit', '500000')
  await run.click()
  await expect(save).toBeVisible({ timeout: 20_000 })
  await picker.setInputFiles({
    name: 'private.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('bad data'),
  })
  await run.click()
  await expect(page.locator('#upload-status')).toContainText('Could not create a JPEG')
  await expect(save).toBeHidden()
  await expect(events).toHaveCount(1)
})

test('Node resize guide copies working code and links to the file size demo', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/resize-image-nodejs/')
  // The demo above the code changes its height until the first result appears.
  await expect(page.locator('#output-size')).toContainText('JPEG, 320 × 213', { timeout: 20_000 })
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text
        },
      },
    })
  })
  await page.getByRole('button', { name: 'Copy resize.mjs' }).click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    (await page.locator('#resize-file').innerText()).trim(),
  )
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)
  await expect(
    page.locator('#crop').getByRole('link', { name: 'choose a JPEG quality by file size' }),
  ).toHaveAttribute('href', '../compress-image-before-upload/')
})

test('the upload starter takes a photo only after its code has loaded', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['examples/jpeg-upload/main.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const loaded = Promise.withResolvers<void>()
  await page.route('**/starter/main.ts', async (route) => {
    await loaded.promise
    await route.fulfill({ contentType: 'text/javascript', body: outputFiles[0]?.text ?? '' })
  })
  await page.route('**/starter/', async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: await readFile('examples/jpeg-upload/index.html', 'utf8'),
    }),
  )
  await page.goto('/starter/', { waitUntil: 'commit' })
  const picker = page.getByLabel('Choose a JPEG')
  await expect(picker).toBeDisabled()
  loaded.resolve()
  await expect(picker).toBeEnabled()
  await picker.setInputFiles('docs-astro/public/assets/readme/whole-slide-viewer.jpg')
  const status = page.locator('output')
  await expect(status).toHaveText(/^Ready to upload \d+ bytes$/, { timeout: 20_000 })
  const bytes = Number((await status.innerText()).match(/\d+/)?.[0])
  expect(bytes).toBeGreaterThan(300_000)
  expect(bytes).toBeLessThanOrEqual(500_000)
})
