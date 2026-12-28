import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { gsfHeightsBrowser, gsfHeightsExcerpt } from '../docs-astro/src/data/recipes.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { encodeTiffDocument, type TiffPageEncodeRequest } from '../src/tiff/index.ts'
import { holdSample } from './held-sample.ts'

const playbackTiff = async (): Promise<Buffer> => {
  const blocks = (width: number, height: number, data: Uint8Array): AsyncIterable<PixelBlock> => ({
    async *[Symbol.asyncIterator]() {
      yield { x: 0, y: 0, width, height, stride: width * 3, format: 'rgb8', data }
    },
  })
  const width = 512
  const height = 512
  const pages: TiffPageEncodeRequest[] = Array.from({ length: 4 }, (_, frame) => {
    const pixels = new Uint8Array(width * height * 3)
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      const offset = pixel * 3
      pixels[offset] = frame * 70
      pixels[offset + 1] = (pixel + frame * 40) & 0xff
      pixels[offset + 2] = 255 - frame * 60
    }
    return { width, height, pixelFormat: 'rgb8', blocks: blocks(width, height, pixels) }
  })
  const sink = new Uint8ArraySink()
  await encodeTiffDocument(sink, {
    runtime: nodeRuntime,
    options: { format: 'classic', rowsPerStrip: height },
    pages,
  })
  return Buffer.from(sink.toUint8Array())
}

test('links the homepage examples to recipes, task search and format support', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/homepage.html')

  await expect(page.locator('.home-hero a[href="/docs/"]')).toBeVisible()
  await expect(page.locator('.home-hero a[href="/docs/agents/#skill"]')).toBeVisible()
  await expect(page.locator('.home-hero a[href="/pdf/"]')).toBeVisible()
  await expect(page.locator('.thumbnail-example a[href="/docs/agents.md"]')).toBeVisible()
  await expect(page.locator('#real-files a[href="/demo/#demo-example-title"]')).toBeVisible()
  await expect(page.locator('.upload-example a[href="/recipes/upload.md"]')).toBeVisible()
  await expect(
    page.locator('.thumbnail-example a[href="/resize-image-nodejs/#file"]'),
  ).toBeVisible()
  await expect(page.locator('.thumbnail-example a[href="/recipes/lambda.md"]')).toBeVisible()
  await expect(page.locator('#features ~ #formats')).toBeVisible()
  await expect(page.locator('.headline-metrics')).toContainText('less peak RSS than Jimp')
  await expect(page.locator('.headline-metrics')).toContainText(
    'scientific benchmarks with stable timings',
  )
  await expect(page.locator('.headline-metrics')).toContainText('workloads tested')
  await expect(page.locator('main')).not.toContainText(/evidence/iu)
  await expect(page.locator('.metric-info')).toHaveCount(4)
  await expect(page.locator('.metric-info').nth(2)).toHaveAccessibleName(
    'About the 24 MP Jimp memory comparison',
  )
  await page.locator('.metric-info').nth(2).focus()
  await expect(page.locator('#metric-jimp-tooltip')).toContainText('24-megapixel JPEG resize')
  await expect(page.locator('#metric-jimp-tooltip')).toHaveCSS('opacity', '1')
  await expect(page.locator('.home-hero .hero-lede')).toContainText(
    'The same library reads microscopy, astronomy and satellite data in the browser.',
  )
  await expect(page.locator('.home-hero a[href="#real-files"]')).toBeVisible()
  const tools = page.getByRole('navigation', { name: 'Tools for one task' }).getByRole('link')
  await expect(tools).toHaveText([/^Inspect/, /^Convert/, /^Find/, /^Compare/, /^View/])
  expect(
    await page
      .locator('main > section')
      .evaluateAll((sections) =>
        sections.slice(1, 8).map((section) => section.id || section.className),
      ),
  ).toEqual([
    'old-faithful',
    'find-example',
    'agent-test',
    'real-files',
    'measure-heights',
    'features',
    'section home-wsi-showcase',
  ])
  await expect(page.locator('#real-files .gallery em')).toHaveText([
    'Switch between three Hubble filters and read pixel values.',
    'Read a window of a 351 MB scene with HTTP range requests.',
    'Convert the Leica stack to OME-Zarr and verify it.',
  ])
  await expect(page.locator('#measure-difference')).toHaveText('7.81 nm')
  await expect(page.locator('#measure-output')).toHaveText(
    '1.3661323237101897e-6 1.3583223790192278e-6 m\n7.81 nm',
  )
  await expect(page.locator('#measure-code')).toContainText(
    'gsfReader.open(createScientificFileContext(scan))',
  )
  // The scan shows the two pixels the code reads.
  const scan = page.locator('#measure-heights .scan img')
  await scan.scrollIntoViewIfNeeded()
  // The picture is lazy, so its request can start later. Firefox rejects decode() until then.
  await expect(scan).toHaveJSProperty('naturalWidth', 600)
  await expect(scan).toHaveJSProperty('naturalHeight', 600)
  await expect(page.locator('#measure-heights .scan svg text')).toHaveText([
    'a (144, 81)',
    'b (81, 144)',
  ])
  // The code opens folded to the excerpt. Copy always takes the full code.
  const excerpt = page.locator('#measure-excerpt')
  const fullCode = page.locator('#measure-code')
  const expandCode = page.locator('#measure-expand')
  await expect(excerpt).toBeVisible()
  expect(await excerpt.textContent()).toBe(gsfHeightsExcerpt)
  await expect(fullCode).toBeHidden()
  expect(await fullCode.textContent()).toBe(gsfHeightsBrowser)
  await expect(page.locator('#measure-heights [data-copy="measure-code"]')).toBeVisible()
  await expect(expandCode).toHaveText('Show full code')
  await expect(expandCode).toHaveAttribute('aria-expanded', 'false')
  await expandCode.click()
  await expect(fullCode).toBeVisible()
  await expect(excerpt).toBeHidden()
  await expect(expandCode).toHaveText('Show less')
  await expect(expandCode).toHaveAttribute('aria-expanded', 'true')
  await expandCode.click()
  await expect(excerpt).toBeVisible()
  await expect(fullCode).toBeHidden()
  await expect(expandCode).toHaveText('Show full code')
  await expect(page.locator('.home-wsi-showcase')).toContainText('Whole-slide microscopy')
  await expect(page.locator('.home-wsi-image img')).toHaveAttribute(
    'src',
    'assets/whole-slide-viewer-showcase.jpg',
  )

  await page.setViewportSize({ width: 390, height: 844 })
  // The five tasks are on the first screen of a phone.
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(tools.last()).toBeInViewport({ ratio: 1 })
  const metricBoxes = await page.locator('.headline-metrics > div').evaluateAll((metrics) =>
    metrics.map((metric) => {
      const bounds = metric.getBoundingClientRect()
      return { top: bounds.top, bottom: bounds.bottom }
    }),
  )
  expect(metricBoxes).toHaveLength(4)
  for (let index = 1; index < metricBoxes.length; index += 1) {
    expect(metricBoxes[index]?.top ?? 0).toBeGreaterThanOrEqual(metricBoxes[index - 1]?.bottom ?? 0)
  }
  // On a phone the excerpt fits the screen and the toggle still opens the full code.
  await expandCode.scrollIntoViewIfNeeded()
  expect(await excerpt.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await expandCode.click()
  await expect(fullCode).toBeVisible()
  await expect(excerpt).toBeHidden()
})

test.describe('homepage without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('shows the full measurement code and no toggle', async ({ page }) => {
    await page.goto('/homepage.html')
    await expect(page.locator('#measure-code')).toBeVisible()
    expect(await page.locator('#measure-code').textContent()).toBe(gsfHeightsBrowser)
    await expect(page.locator('#measure-excerpt')).toBeHidden()
    await expect(page.locator('#measure-expand')).toBeHidden()
  })
})

test('aligns the performance section heading with its methodology copy', async ({ page }) => {
  await page.goto('/performance/')

  const alignment = await page
    .locator('.performance-showcase .proof-heading')
    .evaluate((heading) => {
      const title = heading.querySelector('h2')
      const copy = heading.querySelector(':scope > p')
      if (!(title instanceof HTMLElement) || !(copy instanceof HTMLElement)) {
        throw new Error('Performance proof heading is incomplete')
      }
      return Math.abs(title.getBoundingClientRect().top - copy.getBoundingClientRect().top)
    })

  expect(alignment).toBeLessThan(80)
})

test('switches demo mode tabs with arrow keys, wrapping and moving focus', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  const view = page.locator('#demo-mode-view')
  const convert = page.locator('#demo-mode-convert')
  const viewPanel = page.locator('#demo-view-panel')
  const convertPanel = page.locator('#demo-convert-panel')

  await expect(view).toHaveAttribute('aria-selected', 'true')
  await expect(view).toHaveAttribute('tabindex', '0')
  await expect(convert).toHaveAttribute('aria-selected', 'false')
  await expect(convert).toHaveAttribute('tabindex', '-1')

  await view.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(view).toBeFocused()
  for (const key of ['ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(key)
    await expect(convert).toBeFocused()
    await expect(convert).toHaveAttribute('aria-selected', 'true')
    await expect(view).toHaveAttribute('aria-selected', 'false')
    await expect(convertPanel).toBeVisible()
    await expect(viewPanel).toBeHidden()
    await expect(convert).toHaveAttribute('tabindex', '0')
    await expect(view).toHaveAttribute('tabindex', '-1')

    await page.keyboard.press(key)
    await expect(view).toBeFocused()
    await expect(view).toHaveAttribute('aria-selected', 'true')
    await expect(convert).toHaveAttribute('aria-selected', 'false')
    await expect(viewPanel).toBeVisible()
    await expect(convertPanel).toBeHidden()
    await expect(view).toHaveAttribute('tabindex', '0')
    await expect(convert).toHaveAttribute('tabindex', '-1')
  }

  await convert.click()
  await expect(convertPanel).toBeVisible()
  await expect(convert).toHaveAttribute('tabindex', '0')
  await expect(view).toHaveAttribute('tabindex', '-1')
})

test('detects, transforms, converts, measures, and downloads from the docs demo', async ({
  page,
}) => {
  const requestedUrls: string[] = []
  page.on('request', (request) => requestedUrls.push(request.url()))
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()
  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')

  const input = await readFile('benchmark/.tmp/browser-tests/fixtures/benchmark-input.png')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/jpeg',
    name: 'misleading-extension.jpg',
  })

  await expect(page.locator('#demo-source-details')).toContainText('640 × 480')
  await expect(page.locator('#demo-source-badges')).toContainText('PNG')
  await expect(page.locator('#demo-controls')).toBeEnabled()
  const convertBox = await page.locator('#demo-convert').boundingBox()
  expect(convertBox).not.toBeNull()
  expect(convertBox?.y ?? -1).toBeGreaterThanOrEqual(0)
  expect((convertBox?.y ?? 0) + (convertBox?.height ?? 0)).toBeLessThanOrEqual(720)

  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-view-panel')).toBeHidden()

  await page.locator('#demo-output-format').selectOption('jpeg')
  await page.locator('#demo-resize-enabled').check()
  await page.locator('#demo-resize-width').fill('120')
  await page.locator('#demo-rotation').selectOption('90')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-result-summary')).toContainText('JPEG · 90 × 120')
  await expect(page.locator('#demo-download')).toHaveAttribute(
    'download',
    'misleading-extension-converted.jpg',
  )
  await expect(page.locator('#demo-metric-elapsed')).not.toHaveText('Not available')
  await expect(page.locator('#demo-metric-output')).not.toHaveText('Not available')
  await expect(page.locator('#demo-log-list')).toContainText('PNG detected from content')
  await expect(page.locator('#demo-log-list')).toContainText('Conversion time:')
  await expect(page.locator('#demo-log-list')).toContainText('Maximum observed JS heap:')
  await expect(page.locator('#demo-log-list')).toContainText('Known input + output file bytes:')

  const networkRequests = requestedUrls.filter((url) => /^https?:/.test(url))
  expect(networkRequests.length).toBeGreaterThan(0)
  expect(
    networkRequests.every((url) => url.startsWith('http://127.0.0.1:')),
    `Unexpected external request: ${networkRequests.find((url) => !url.startsWith('http://127.0.0.1:')) ?? 'unknown'}`,
  ).toBe(true)
})

for (const [ending, answer] of [
  ['arrives', undefined],
  ['fails', 503],
] as const) {
  test(`keeps the file of the user when an example ${ending} later`, async ({ page }) => {
    const example =
      'https://raw.githubusercontent.com/PureJsImage/PureJsImage/main/benchmark/corpus/files/webp-lossless-tux-386x395.webp'
    const body = await readFile('benchmark/corpus/files/webp-lossless-tux-386x395.webp')
    await page.route(example, (route) =>
      route.fulfill({
        body,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'content-length',
          'content-length': String(body.length),
          'content-type': 'image/webp',
        },
      }),
    )
    const sample = await holdSample(page, new URL(example).pathname)
    await page.goto('/demo/')
    await page.waitForFunction(() => window.pureJsImageDemoReady === true)
    const button = page.locator(`[data-sample-url="${example}"]`)
    await button.click()
    await expect(button).toHaveAttribute('aria-busy', 'true')
    const file = page.locator('#demo-file')
    await file.setInputFiles({
      buffer: await readFile('benchmark/.tmp/browser-tests/fixtures/benchmark-input.png'),
      mimeType: 'image/png',
      name: 'mine.png',
    })
    await expect(page.locator('#demo-source-details')).toContainText('640 × 480')

    await sample(answer)
    await expect(button).toBeEnabled()
    await expect(page.locator('#demo-source-name')).toHaveText('mine.png')
    await expect(page.locator('#demo-source-details')).toContainText('640 × 480')
    await expect(page.locator('#demo-example-status')).toContainText('you opened another file')
    // An empty field lets the user choose the same file once more.
    await expect(file).toHaveValue('')
  })
}

test('views, pans, zooms, and clips a TIFF without leaving the browser', async ({ page }) => {
  const requestedUrls: string[] = []
  page.on('request', (request) => requestedUrls.push(request.url()))
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()

  const input = await readFile('benchmark/corpus/files/libtiff-rgb-3c-8b.tiff')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/tiff',
    name: 'bounded-view.tiff',
  })

  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')
  await page.locator('#demo-mode-view').click()
  await expect(page.locator('#demo-mode-view')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-viewer')).toBeVisible()
  await expect(page.locator('#demo-viewer-dimensions')).toHaveText('157 × 151')
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('0')
  await expect(page.locator('#demo-viewer-canvas')).toHaveAttribute('data-rendered', 'true')
  await expect(page.locator('#demo-viewer-empty')).toBeHidden()
  await expect(page.locator('#demo-log-list')).toContainText(
    'TIFF document opened for bounded client-side viewport decoding',
  )

  const initialZoom = await page.locator('#demo-zoom-value').textContent()
  await page.locator('#demo-zoom-in').click()
  await expect(page.locator('#demo-zoom-value')).not.toHaveText(initialZoom ?? '')

  await expect(page.locator('#demo-viewer-region')).not.toHaveText('0, 0 · 157 × 151 px')
  await expect(page.locator('#demo-viewer-loading')).toBeHidden()
  const initialRegion = await page.locator('#demo-viewer-region').textContent()
  await page.locator('#demo-pan-down').click()
  await expect(page.locator('#demo-viewer-region')).not.toHaveText(initialRegion ?? '')

  const downloadPromise = page.waitForEvent('download')
  await page.locator('#demo-save-clip').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^bounded-view-\d+-\d+-\d+x\d+\.png$/)
  await expect(page.locator('#demo-viewer-status')).toContainText('Saved ')
  await expect(page.locator('#demo-log-list')).toContainText('PNG clip encoded and downloaded')

  await page.locator('#demo-mode-convert').click()
  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-convert-panel')).toBeVisible()
  await page.locator('#demo-output-format').selectOption('png')
  await page.locator('#demo-convert').click()
  await expect(page.locator('#demo-result-summary')).toContainText('PNG · 157 × 151')

  const networkRequests = requestedUrls.filter((url) => /^https?:/.test(url))
  expect(
    networkRequests.every((url) => url.startsWith('http://127.0.0.1:')),
    `Unexpected external request: ${networkRequests.find((url) => !url.startsWith('http://127.0.0.1:')) ?? 'unknown'}`,
  ).toBe(true)
})

test('plays and manually navigates a multi-image TIFF time series', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  const input = await playbackTiff()
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/tiff',
    name: 'four-frame-time-series.tiff',
  })

  await expect(page.locator('#demo-source-details')).toContainText('4 viewable images')
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('0')
  await expect(page.locator('#demo-viewer-previous')).toBeDisabled()
  await expect(page.locator('#demo-viewer-play')).toBeEnabled()
  await expect(page.locator('#demo-viewer-next')).toBeEnabled()

  const transition = await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('#demo-viewer-canvas')
    const next = document.querySelector<HTMLButtonElement>('#demo-viewer-next')
    const directory = document.querySelector<HTMLSelectElement>('#demo-viewer-directory')
    const status = document.querySelector<HTMLElement>('#demo-viewer-status')
    const context = canvas?.getContext('2d')
    if (!canvas || !next || !directory || !status || !context) {
      throw new Error('Viewer controls are missing')
    }
    const pixel = (): readonly number[] =>
      Array.from(context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data)
    const before = pixel()
    const samples: (readonly number[])[] = [before]
    let sampling = true
    const sampleFrame = (): void => {
      samples.push(pixel())
      if (sampling) requestAnimationFrame(sampleFrame)
    }
    requestAnimationFrame(sampleFrame)
    next.click()
    while (
      directory.value !== '1' ||
      JSON.stringify(pixel()) === JSON.stringify(before) ||
      !status.textContent?.includes('rendered in')
    ) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 5))
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    sampling = false
    return { before, after: pixel(), samples }
  })
  expect(transition.after).not.toEqual(transition.before)
  expect(
    transition.samples.every(
      (sample) =>
        JSON.stringify(sample) === JSON.stringify(transition.before) ||
        JSON.stringify(sample) === JSON.stringify(transition.after),
    ),
    `Viewer exposed a partial or blank frame: ${JSON.stringify(transition.samples)}`,
  ).toBe(true)
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('1')
  await expect(page.locator('#demo-viewer-status')).toContainText('rendered in')
  await page.locator('#demo-viewer-previous').click()
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('0')

  await page.locator('#demo-viewer-play').click()
  await expect(page.locator('#demo-viewer-play')).toHaveText('Pause')
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('1', { timeout: 3_000 })
  await page.locator('#demo-viewer-play').click()
  await expect(page.locator('#demo-viewer-play')).toHaveText('Play')
  const pausedImage = await page.locator('#demo-viewer-directory').inputValue()
  await page.waitForTimeout(1_000)
  await expect(page.locator('#demo-viewer-directory')).toHaveValue(pausedImage)

  await page.locator('#demo-viewer-directory').selectOption('2')
  await expect(page.locator('#demo-viewer-loading')).toBeHidden()
  await page.locator('#demo-viewer-play').click()
  await expect(page.locator('#demo-viewer-directory')).toHaveValue('3', { timeout: 3_000 })
  await expect(page.locator('#demo-viewer-play')).toHaveText('Play')
  await expect(page.locator('#demo-viewer-next')).toBeDisabled()
})

test('searches the expanded scientific sample library and keeps JPEG 2000 in the selected mode', async ({
  page,
}) => {
  const desktop = page.viewportSize()
  if (!desktop) throw new Error('Missing viewport')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)

  await expect(page.locator('[data-demo-sample-card]')).toHaveCount(31)
  const shortcuts = page.getByRole('navigation', { name: 'Real scientific examples' })
  await expect(shortcuts.getByRole('link')).toHaveCount(5)
  await expect(shortcuts.getByRole('link', { name: 'Apple' })).toBeInViewport()
  await page.setViewportSize(desktop)
  await page.locator('#demo-sample-search').fill('hyperspectral')
  await expect(page.getByRole('link', { name: 'Compare two apple spectra' })).toHaveAttribute(
    'href',
    '/scientific/?sample=apple',
  )
  await expect(page.locator('a[href*="bioformats-artificial"]')).toHaveCount(0)
  await page.locator('#demo-sample-search').fill('electron microscopy')
  await expect(page.locator('[data-demo-sample-card]:visible')).toHaveCount(6)
  await expect(
    page.locator('[data-demo-sample-card]:visible').filter({ hasText: 'Nickel dislocations' }),
  ).toContainText('Open here')

  await page.locator('#demo-sample-search').fill('C. elegans')
  const microscopy = page.locator('[data-demo-sample-card]:visible')
  await expect(microscopy).toHaveCount(2)
  await expect(microscopy.first()).toContainText('Actual biological sample')
  await expect(microscopy.first()).toContainText('20 timepoints')
  await expect(microscopy.first()).toContainText('multiphoton OME-TIFF')
  await expect(microscopy.first().locator('a').first()).toHaveAttribute(
    'href',
    'https://downloads.openmicroscopy.org/images/OME-TIFF/2016-06/tubhiswt-3D/tubhiswt_C0.ome.tif',
  )
  const input = await readFile('benchmark/corpus/files/jp2/loc-court-day-openjpeg-lossless.jp2')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/jp2',
    name: 'weird-lossless.jp2',
  })

  await expect(page.locator('#demo-mode-view')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-convert-panel')).toBeHidden()
  await expect(page.locator('#demo-viewer-canvas')).toHaveAttribute('data-rendered', 'true')

  await page.locator('#demo-mode-convert').click()
  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-controls')).toBeEnabled()
  await page.locator('#demo-output-format').selectOption('png')
  await page.locator('#demo-resize-enabled').check()
  await page.locator('#demo-resize-width').fill('120')
  await page.locator('#demo-convert').click()
  await expect(page.locator('#demo-result-summary')).toContainText('PNG · 120 ×')
})

test('toggles JPEG WASM acceleration and compares the same complete pipeline', async ({ page }) => {
  const requestedUrls: string[] = []
  page.on('request', (request) => requestedUrls.push(request.url()))
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()

  const input = await readFile('benchmark/.tmp/browser-tests/fixtures/wasm-input.jpg')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/jpeg',
    name: 'wasm-input.jpg',
  })

  await expect(page.locator('#demo-source-badges')).toContainText('JPEG')
  await expect(page.locator('#demo-controls')).toBeEnabled()
  await page.locator('#demo-output-format').selectOption('bmp')
  await expect(page.locator('#demo-convert-label')).toHaveText('Convert with TypeScript')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-metric-provider')).toHaveText('TypeScript')
  await expect(page.locator('#demo-metric-comparison')).toHaveText('Run WASM to compare')

  await page.locator('#demo-wasm-enabled').check()
  await expect(page.locator('#demo-accelerator-status')).toContainText(
    'Eligible full-image baseline YCbCr JPEGs use it',
  )
  await expect(page.locator('#demo-convert-label')).toHaveText('Convert with WASM enabled')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-metric-provider')).toHaveText('WASM enabled')
  await expect(page.locator('#demo-metric-comparison')).toHaveText(/% (?:faster|slower)/)
  await expect(page.locator('#demo-log-list')).toContainText(
    'Rust/WASM JPEG acceleration enabled for this run',
  )
  expect(requestedUrls.some((url) => url.endsWith('/assets/jpeg-decoder-simd.wasm'))).toBe(true)
})

test('views an animated input and explicitly converts its first frame', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()
  const input = await readFile('benchmark/.tmp/browser-tests/fixtures/animated.gif')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/gif',
    name: 'animated.gif',
  })

  await expect(page.locator('#demo-source-badges')).toContainText('2 frames')
  await expect(page.locator('#demo-mode-convert')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#demo-controls')).toBeEnabled()
  await expect(page.locator('#demo-operation-status')).toContainText(
    'Conversion uses the first image or frame',
  )
  await page.locator('#demo-output-format').selectOption('png')
  await page.locator('#demo-convert').click()
  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-log-list')).toContainText(
    'Conversion uses the first image or frame',
  )
})

test('converts the supported primary image from an MPF JPEG', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()
  const input = await readFile('benchmark/.tmp/browser-tests/fixtures/mpf-primary.jpg')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/jpeg',
    name: 'iphone-mpf.jpg',
  })

  await expect(page.locator('#demo-source-badges')).toContainText('2 images')
  await expect(page.locator('#demo-controls')).toBeEnabled()
  await expect(page.locator('#demo-operation-status')).toContainText(
    'more than one picture. Conversion uses the main one.',
  )
  await expect(page.locator('#demo-log-list')).toContainText(
    'JPEG holds 1 more picture, such as a gain map or a smaller size. Conversion uses the main one.',
  )

  await page.locator('#demo-output-format').selectOption('bmp')
  await page.locator('#demo-resize-enabled').check()
  await page.locator('#demo-resize-width').fill('200')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-result-summary')).toContainText('BMP · 200 × 150')
  await expect(page.locator('#demo-log-list')).toContainText('BMP output validated as 200×150')
})

test('decodes QOI and converts it to TGA in the browser demo', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()
  const input = await readFile('tests/fixtures/small-codecs/city-16x16-reference.qoi')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/qoi',
    name: 'city.qoi',
  })

  await expect(page.locator('#demo-source-badges')).toContainText('QOI')
  await page.locator('#demo-output-format').selectOption('tga')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-result-summary')).toContainText('TGA · 16 × 16')
  await expect(page.locator('#demo-log-list')).toContainText('TGA output validated as 16×16')
  await expect(page.locator('#demo-log-list')).not.toContainText('ERROR')
})

test('converts a progressive JPEG with AC-refinement ZRLs to WebP', async ({ page }) => {
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()
  const input = await readFile(
    'benchmark/corpus/files/jpeg-reference/generated-progressive-zrl.jpg',
  )
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/jpeg',
    name: 'progressive-zrl.jpg',
  })

  await expect(page.locator('#demo-source-badges')).toContainText('JPEG')
  await page.locator('#demo-output-format').selectOption('webp')
  await page.locator('#demo-webp-lossless').check()
  await page.locator('#demo-resize-enabled').check()
  await page.locator('#demo-resize-width').fill('200')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-result-summary')).toContainText('WebP · 200 × 133')
  await expect(page.locator('#demo-log-list')).toContainText('lossless WebP')
  await expect(page.locator('#demo-log-list')).toContainText('WebP output validated as 200×133')
  await expect(page.locator('#demo-log-list')).not.toContainText('ERROR')
})

test('converts to constrained AVIF and keeps original beside output on a large screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/demo/')
  await page.waitForFunction(() => window.pureJsImageDemoReady === true)
  await page.locator('#demo-mode-convert').click()

  const input = await readFile('benchmark/.tmp/browser-tests/fixtures/benchmark-input.png')
  await page.locator('#demo-file').setInputFiles({
    buffer: input,
    mimeType: 'image/png',
    name: 'compare-source.png',
  })

  await expect(page.locator('#demo-controls')).toBeEnabled()
  await expect(page.locator('#demo-output-format')).toContainText('AVIF')
  await page.locator('#demo-output-format').selectOption('avif')
  await expect(page.locator('#demo-avif-note')).toBeVisible()
  await page.locator('#demo-resize-enabled').check()
  await page.locator('#demo-resize-width').fill('64')
  await page.locator('#demo-convert').click()

  await expect(page.locator('#demo-result')).toBeVisible()
  await expect(page.locator('#demo-result-summary')).toContainText('AVIF · 64 ×')
  await expect(page.locator('#demo-convert-original-pane')).toBeVisible()
  await expect(page.locator('#demo-log-list')).toContainText('constrained AVIF')
  await expect(page.locator('#demo-log-list')).toContainText('AVIF output validated as 64×')
  await expect(page.locator('#demo-log-list')).not.toContainText('ERROR')

  const original = await page.locator('#demo-convert-original-pane').boundingBox()
  const converted = await page.locator('#demo-result').boundingBox()
  expect(original).not.toBeNull()
  expect(converted).not.toBeNull()
  expect(converted?.x ?? 0).toBeGreaterThan((original?.x ?? 0) + 80)
})

test('lets a reader step through a JPEG strip at a time with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/homepage.html#memory-model')
  const scan = page.locator('[data-jpeg-scan]')
  const slider = scan.getByRole('slider', { name: 'JPEG row group' })
  await expect(scan.getByRole('button', { name: 'Play scan' })).toBeVisible()
  await slider.press('End')
  await expect(scan.locator('[data-rows]')).toHaveText('Rows 249–256')
  await slider.press('Home')
  await expect(slider).toHaveAttribute('aria-valuetext', 'Rows 1–8')
  await scan.getByRole('button', { name: 'Play scan' }).click()
  await expect(slider).not.toHaveValue('1')
  await scan.getByRole('button', { name: 'Pause scan' }).click()
  await expect(scan.getByRole('button', { name: 'Play scan' })).toBeVisible()
})

test('plays the JPEG scan when a busy page reports it off and on screen at once', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    const Observer = window.IntersectionObserver
    window.IntersectionObserver = class extends Observer {
      constructor(callback: IntersectionObserverCallback) {
        // Put the opposite state before each entry, as if the page changed twice.
        const twice = (entry: IntersectionObserverEntry) => {
          const before: IntersectionObserverEntry = Object.create(entry, {
            isIntersecting: { value: !entry.isIntersecting },
          })
          return [before, entry]
        }
        super((entries, observer) => callback(entries.flatMap(twice), observer))
      }
    }
  })
  await page.goto('/homepage.html')
  const scan = page.locator('[data-jpeg-scan]')
  const slider = scan.getByRole('slider', { name: 'JPEG row group' })
  await slider.press('Home')
  await scan.getByRole('button', { name: 'Play scan' }).click()
  await expect(slider).not.toHaveValue('1')
})
