import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'

const route = '/tools/image-memory-calculator/#live'

test('resizes on demand, refuses collection and verifies a drained JPEG separately', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.goto(route)
  expect(
    requests.filter((url) =>
      /geyser|image-memory-worker|convert[.-]|jpeg[.-]|variants[.-]/.test(url),
    ),
  ).toEqual([])
  const status = page.locator('#memory-status')
  await page.getByRole('button', { name: 'Resize and collect' }).press('Enter')
  await expect(status).toContainText('Refused')
  await expect(status).toBeFocused()
  await expect(status).toContainText('maxManagedBytes')
  await expect(status).toContainText(
    /Needs [0-9.]+ MiB with 8 MiB available\..*The resize needs \d+ bytes, above maxManagedBytes \(8388608\)\./,
  )
  await expect(page.locator('#memory-buffers tr:last-child td')).toHaveText(['over', 'fits'])
  await expect(page.locator('#memory-code')).toContainText('8388608')
  await page.getByRole('button', { name: 'Retry with a draining sink' }).press('Enter')
  await expect(status).toContainText('Drained')
  await expect(page.locator('#memory-result-info')).toContainText('800 × 533 px · 84,236 bytes')
  await expect(page.locator('#memory-result-info')).toContainText(
    'b644bf9ddbc0aaf52de66fc948a63cc075d098e911c47037b1865cb662d3aa9d',
  )
  await expect(page.locator('#memory-preview')).toBeHidden()
  await page.getByRole('button', { name: 'Check against a separate resize' }).click()
  await expect(status).toContainText('16 MiB')
  await expect(status).toContainText('SHA-256 matches')
  const preview = page.getByAltText('JPEG from the separate reference resize')
  await expect(preview).toHaveJSProperty('naturalWidth', 800)
  await expect(preview).toHaveJSProperty('naturalHeight', 533)
  expect(requests.filter((url) => url.includes('geyser'))).toHaveLength(1)
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page.locator('#memory-preview')).not.toHaveAttribute('src')
  await expect(page.locator('#memory-plans')).toBeHidden()
})

test('checks local files, custom limits and progressive input without uploads', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(route)
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.url().includes('geyser')) requests.push(request.url())
  })
  const input = page.locator('#memory-file')
  const status = page.locator('#memory-status')
  const run = page.locator('#memory-run')
  await input.setInputFiles({ name: 'bad.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('bad') })
  await run.click()
  await expect(status).toContainText('Resize failed')
  await input.setInputFiles('benchmark/agent-tasks/inputs/geyser.jpg')
  await page.getByLabel('Working memory').fill('3')
  await run.click()
  await expect(status).toContainText('Increase the budget')
  await expect(page.locator('#memory-drain')).toBeHidden()
  await page.getByRole('button', { name: '16 MiB', exact: true }).click()
  await run.click()
  await expect(status).toContainText('Collected')
  await expect(page.locator('#memory-code')).toContainText('16777216')
  await page.locator('#memory-sample').selectOption({ index: 1 })
  await expect(page.locator('#memory-plans')).toBeHidden()
  await run.click()
  await expect(status).toContainText('Collected')
  await expect(page.locator('#memory-buffers')).toContainText('coefficients')
  await expect(page.locator('#memory-code')).toContainText('width: 160')
  await page.getByLabel('Target width').fill('800')
  await run.click()
  await expect(status).toContainText('Choose a smaller')
  await expect(page.locator('#memory-buffers')).toContainText('Unknown')
  await expect(page.locator('#memory-drain')).toBeHidden()
  expect(requests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('cancels and discards a stale request on edits', async ({ page }) => {
  await page.goto(route)
  let resume = () => {}
  const waiting = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route('**/geyser*', async (route) => {
    await waiting
    await route.abort()
  })
  const run = page.locator('#memory-run')
  await run.click()
  await page.locator('#memory-cancel').press('Enter')
  await expect(run).toBeFocused()
  await run.click()
  await page.getByLabel('Working memory').fill('16')
  await expect(run).toBeEnabled()
  await page.locator('#memory-file').setInputFiles('benchmark/agent-tasks/inputs/geyser.jpg')
  await run.click()
  resume()
  await expect(page.locator('#memory-status')).toContainText('Collected')
})

const progressive = 'benchmark/corpus/files/wpt-webcodecs-mozjpeg-yuv420.jpg'

test('counts an embedded profile and fixed-size JPEG quality trials', async ({ page }) => {
  await page.goto(route)
  const buffer = await sharp(progressive).withIccProfile('srgb').jpeg().toBuffer()
  await page
    .locator('#memory-file')
    .setInputFiles({ name: 'profile.jpg', mimeType: 'image/jpeg', buffer })
  await page.getByLabel('Target width').fill('160')
  await page.getByText('Limit the JPEG file size').press('Enter')
  await page.getByLabel('Fixed height').fill('120')
  await page.locator('#memory-run').press('Enter')
  await expect(page.getByLabel('File limit')).toBeFocused()
  await page.getByLabel('File limit').fill('2048')
  await page.locator('#memory-run').press('Enter')
  await expect(page.locator('#memory-status')).toContainText('Collected')
  await expect(page.locator('#memory-buffers')).toContainText('Color profile (ICC)')
  await expect(page.locator('#memory-buffers')).toContainText('Quality trials')
  await expect(page.locator('#memory-code')).toContainText('maxBytes: 2048')
  const output = await page.locator('#memory-preview').evaluate(async (image) => {
    if (!(image instanceof HTMLImageElement)) throw Error('Missing preview')
    return Array.from(new Uint8Array(await (await fetch(image.src)).arrayBuffer()))
  })
  expect(output.length).toBeLessThanOrEqual(2048)
  expect(await sharp(Buffer.from(output)).metadata()).toMatchObject({ width: 160, height: 120 })
})

test('offers a new file for a damaged progressive scan', async ({ page }) => {
  await page.goto(route)
  await page.locator('#memory-file').setInputFiles({
    name: 'damaged.jpg',
    mimeType: 'image/jpeg',
    buffer: readFileSync(progressive).subarray(0, -2),
  })
  await page.getByLabel('Target width').fill('160')
  await page.locator('#memory-run').click()
  await expect(page.locator('#memory-status')).toContainText('damaged. Choose an intact copy')
  await expect(page.locator('#memory-status')).not.toContainText('tolerantDecoding')
})

test('uses a bounded PNG resize for a sample or a local file', async ({ page }) => {
  await page.goto(route)
  await page.locator('#memory-sample').selectOption({ index: 2 })
  await page.locator('#memory-run').press('Enter')
  await expect(page.locator('#memory-status')).toContainText('Collected')
  await expect(page.locator('#memory-source-info')).toContainText('1200 × 630 PNG')
  await expect(page.locator('#memory-result-info')).toContainText('400 × 210')
  await expect(page.locator('#memory-code')).toContainText('format: "png"')
  await page.getByLabel('Target width').fill('200')
  await page
    .locator('#memory-file')
    .setInputFiles('docs-astro/public/assets/ome-zarr-open-graph.png')
  await expect(page.getByLabel('Target width')).toHaveValue('200')
  await page.locator('#memory-run').press('Enter')
  await expect(page.locator('#memory-result-info')).toContainText('200 × 105')
})

test('opens invalid JPEG settings and reports a box reduced to fit the source', async ({
  page,
}) => {
  await page.goto(route)
  await page.locator('#memory-sample').selectOption({ index: 1 })
  const summary = page.locator('#memory-live summary')
  const height = page.getByLabel('Fixed height')
  const run = page.locator('#memory-run')
  await summary.press('Enter')
  await height.fill('2500')
  await summary.press('Enter')
  await run.press('Enter')
  await expect(height).toBeFocused()
  await expect(page.locator('#memory-status')).toContainText('1 to 2400')
  await height.fill('400')
  await page.getByLabel('Target width').fill('480')
  await page.getByLabel('File limit').fill('100000')
  await run.press('Enter')
  await expect(page.locator('#memory-source-info')).toContainText('Planned output 288 × 240 px')
  await expect(page.locator('#memory-result-info')).toContainText('288 × 240 px')
})

test('gives a recovery step for each unsupported PNG and an unreadable file', async ({ page }) => {
  await page.goto(route)
  const small = sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })
  const cases: [Buffer, string][] = [
    [await small.clone().resize(1, 1).png().toBuffer(), 'one pixel wide'],
    [readFileSync('tests/fixtures/apng/edge/zero_delay.png'), 'Choose a still PNG'],
    [await small.clone().png({ progressive: true }).toBuffer(), 'without interlacing'],
    [await small.clone().toColourspace('rgb16').png().toBuffer(), '8 bits per channel'],
    [Buffer.alloc(0), 'Select it again'],
  ]
  for (const [buffer, help] of cases) {
    await page
      .locator('#memory-file')
      .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer })
    await page.locator('#memory-run').press('Enter')
    await expect(page.locator('#memory-status')).toContainText(help)
    await expect(page.locator('#memory-status')).not.toContainText('smaller')
  }
})
