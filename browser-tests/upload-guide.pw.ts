import { expect, test } from '@playwright/test'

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
  await page.goto('/homepage.html')
  const sample = page.locator('.upload-example a[href="/compress-image-before-upload/#try"]')
  const sizes = await page.locator('.upload-example dd').allTextContents()
  await sample.press('Enter')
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
  expect(sizes).toEqual(['231,879 bytes', `${output.size.toLocaleString('en-US')} bytes`])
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
