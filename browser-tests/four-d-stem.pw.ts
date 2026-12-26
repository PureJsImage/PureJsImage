import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

test('reverses contrast with native Merlin counts and resets the practice detector', async ({
  page,
}) => {
  await page.goto('/4d-stem/')
  const counts = page.locator('#stem-counts')
  // The status comes first, because it also says what went wrong.
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await expect(counts).toHaveText(/6,?460 counts\s+Top left · 3,?973/)
  await expect(page.locator('#stem-cursor-summary')).toContainText('original (41, 82)')
  const pattern = () =>
    page.locator('#stem-diffraction').evaluate((canvas) => {
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing diffraction canvas')
      return canvas.toDataURL()
    })
  const center = await pattern()
  // A detector change in the same turn supersedes a pending cursor move.
  await page.locator('#stem-navigation').evaluate((canvas) => {
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    document.getElementById('stem-disk')?.click()
  })
  await expect(counts).toHaveText(/19,?085 counts\s+Top left · 25,?190/)
  await expect(page.locator('#stem-cursor-summary')).toContainText('original (41, 82)')
  expect(await pattern()).toBe(center)
  const scan = page.locator('#stem-navigation')
  // Drag back from the last pixel. Two positions catch the dropped edge without reducing all 144.
  const box = await scan.boundingBox()
  if (!box) throw new Error('Missing navigation map')
  await scan.dragTo(scan, {
    sourcePosition: { x: box.width - 2, y: box.height - 2 },
    targetPosition: { x: (box.width * 10.5) / 12, y: box.height - 2 },
  })
  await expect(page.locator('#stem-detector-summary')).toHaveText('Scan region · mean')
  const download = page.waitForEvent('download')
  await page.locator('#stem-export-evidence').click()
  const record: unknown = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(record).toMatchObject({
    cursor: [6, 6],
    value: 19085,
    detector: { roi: { innerRadius: 0, outerRadius: 15 }, reduction: 'sum' },
    scanRegion: { roi: { kind: 'rectangle', x: 10, y: 11, width: 2, height: 1 } },
    credit: expect.stringContaining('10.5281/zenodo.5113449'),
    license: 'https://creativecommons.org/licenses/by/4.0/',
  })
  await page.locator('#stem-navigation').press('ArrowLeft')
  await expect(counts).toContainText(/19,?102 counts/)
  expect(await pattern()).not.toBe(center)
  await page.locator('#stem-load-fixture').click()
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await expect(page).toHaveURL(/sample=practice/)
  await expect(page.locator('#stem-merlin')).toBeHidden()
  await expect(page.locator('#stem-detector-outer')).toHaveValue('6')
  await expect(counts).not.toContainText('Top left')
})

test('opens the deterministic MIB fixture and links scan and detector space', async ({ page }) => {
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await expect(page.locator('#stem-source-summary')).toContainText(
    'purejsimage/mib@1.0.0 · uint16 · scan 7 × 5',
  )
  await expect(page.locator('#stem-source-summary')).toContainText('detector 17 × 15')
  await expect(page.locator('#stem-navigation')).toHaveJSProperty('width', 7)
  await expect(page.locator('#stem-navigation')).toHaveJSProperty('height', 5)
  await expect(page.locator('#stem-diffraction')).toHaveJSProperty('width', 17)
  await expect(page.locator('#stem-diffraction')).toHaveJSProperty('height', 15)
  await expect(page.locator('#stem-evidence-reads')).not.toHaveText('0 reads · 0 B')
  await expect(page.locator('#stem-evidence-transfers')).toHaveText(
    'Local source · no network transfer',
  )
  await expect(page.locator('#stem-evidence-cache')).toContainText('hits')
  await expect(page.locator('#stem-evidence-memory')).toContainText('peak')
  await expect(page.locator('#stem-evidence-coverage')).toContainText('unique')
  await expect(page.locator('#stem-evidence-provider')).toContainText(
    'purejsimage.analysis.four-d-stem.reference@1',
  )
})

test('moves the scan cursor with pointer and keyboard input', async ({ page }) => {
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  const canvas = page.locator('#stem-navigation')
  await canvas.click({ position: { x: 440, y: 120 } })
  await expect(page.locator('#stem-cursor-summary')).toContainText('Scan 6, 2')
  await canvas.press('ArrowRight')
  await expect(page.locator('#stem-cursor-summary')).toContainText('Scan 7, 2')
  await canvas.press('ArrowDown')
  await expect(page.locator('#stem-cursor-summary')).toContainText('Scan 7, 3')
})

test('draws detector and scan ROIs through bounded worker reductions', async ({ page }) => {
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  const originalNavigationRange = await page.locator('#stem-navigation-range').textContent()
  const diffraction = page.locator('#stem-diffraction')
  await diffraction.dragTo(diffraction, {
    sourcePosition: { x: 250, y: 180 },
    targetPosition: { x: 410, y: 310 },
  })
  await expect(page.locator('#stem-status')).toContainText('bounded worker reads and tiles')
  await expect(page.locator('#stem-navigation-range')).not.toHaveText(originalNavigationRange ?? '')
  const originalDiffractionRange = await page.locator('#stem-diffraction-range').textContent()
  const navigation = page.locator('#stem-navigation')
  // Change the next operation after the drag submits its mean, before the worker can reply.
  await navigation.evaluate((canvas) => {
    canvas.addEventListener(
      'pointerup',
      () => {
        const control = document.getElementById('stem-scan-reduction')
        if (control instanceof HTMLSelectElement) control.value = 'sum'
      },
      { once: true },
    )
  })
  const region = {
    sourcePosition: { x: 100, y: 90 },
    targetPosition: { x: 420, y: 300 },
  }
  await navigation.dragTo(navigation, region)
  await expect(page.locator('#stem-status')).toContainText('bounded worker reads and tiles')
  await expect(page.locator('#stem-diffraction-range')).not.toHaveText(
    originalDiffractionRange ?? '',
  )
  await expect(page.locator('#stem-scan-reduction')).toHaveValue('sum')
  await expect(page.locator('#stem-detector-summary')).toHaveText('Scan region · mean')
  const meanRange = await page.locator('#stem-diffraction-range').textContent()
  await navigation.dragTo(navigation, region)
  await expect(page.locator('#stem-detector-summary')).toHaveText('Scan region · sum')
  await expect(page.locator('#stem-diffraction-range')).not.toHaveText(meanRange ?? '')
})

test('cancels stale interaction work and leaves the latest request visible', async ({ page }) => {
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await page.locator('#stem-navigation').evaluate((canvas) => {
    for (let index = 0; index < 5; index += 1) {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    }
    for (let index = 0; index < 5; index += 1) {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    }
  })
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await expect(page.locator('#stem-cursor-summary')).toContainText('Scan 7, 5')
  await expect(page.locator('#stem-evidence-cancellations')).not.toHaveText('0')
})

test('keeps the linked workspace inside a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
  await expect(page.locator('#stem-navigation')).toBeVisible()
  await expect(page.locator('#stem-diffraction')).toBeVisible()
})

test('applies an explicit annulus, exports results, and releases worker state', async ({
  page,
}) => {
  const mutatingRequests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      mutatingRequests.push(`${request.method()} ${request.url()}`)
    }
  })
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await page.locator('#stem-detector-shape').selectOption('annulus')
  await page.locator('#stem-detector-x').fill('7.5')
  await page.locator('#stem-detector-y').fill('6.5')
  await page.locator('#stem-detector-inner').fill('2')
  await page.locator('#stem-detector-outer').fill('5')
  await page.locator('#stem-apply-detector-roi').click()
  await expect(page.locator('#stem-status')).toContainText('bounded worker reads and tiles')

  const png = page.waitForEvent('download')
  await page.locator('#stem-download-navigation').click()
  await expect((await png).suggestedFilename()).toBe('purejsimage-4d-stem-navigation.png')
  const json = page.waitForEvent('download')
  await page.locator('#stem-export-evidence').click()
  await expect((await json).suggestedFilename()).toBe('purejsimage-4d-stem-evidence.json')
  expect(mutatingRequests).toEqual([])

  await page.locator('#stem-close').click()
  await expect(page.locator('#stem-status')).toContainText('Closed')
  await expect(page.locator('#stem-source-summary')).toContainText('resources and retained tiles')
})

test('runs the opt-in parallax phase preview without replacing the virtual detector map', async ({
  page,
}) => {
  await page.goto('/4d-stem/?sample=practice')
  await expect(page.locator('#stem-status')).toContainText('Ready')
  await page.getByText('Experimental parallax phase preview', { exact: true }).click()
  for (const [field, value] of Object.entries({
    step: '1',
    'detector-step': '10',
    wavelength: '0.002',
    defocus: '0',
    x: '8',
    y: '7',
    radius: '1',
  })) {
    await page.locator(`#stem-parallax-${field}`).fill(value)
  }
  const run = page.getByRole('button', { name: 'Run phase preview' })
  await run.click()
  await expect(page.locator('#stem-parallax-status')).toContainText('nonzero defocus')
  await expect(page.locator('#stem-parallax-canvas')).toBeHidden()
  await page.locator('#stem-parallax-defocus').fill('-25')
  const start = Date.now()
  await run.click()
  await expect(page.locator('#stem-parallax-status')).toContainText('7 × 5 positions')
  const wallMs = Date.now() - start
  await test.info().attach('synthetic-preview-timing', {
    body: JSON.stringify({
      wallMs,
      status: await page.locator('#stem-parallax-status').textContent(),
    }),
    contentType: 'application/json',
  })
  const canvas = page.locator('#stem-parallax-canvas')
  await expect(canvas).toBeVisible()
  await expect(canvas).toHaveJSProperty('width', 14)
  await expect(canvas).toHaveJSProperty('height', 10)
  const levels = await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) return 0
    const pixels = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data
    return new Set(pixels?.filter((_, index) => index % 4 === 0)).size
  })
  expect(levels).toBeGreaterThan(5)
  await expect(page.locator('#stem-navigation')).toHaveJSProperty('width', 7)
  await expect(page.locator('#stem-diffraction')).toHaveJSProperty('width', 17)
})
