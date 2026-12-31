import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect as check, type Page, test } from '@playwright/test'
import sharp from 'sharp'
import { exampleCode } from '../docs-astro/src/scripts/upload-worker/program.ts'
import { defaults } from '../docs-astro/src/scripts/upload-worker/settings.ts'
import { checkPrograms, programTest } from './upload-programs.ts'

// Most checks wait for a conversion. WebKit can need more than five seconds on a busy CI machine.
const expect = check.configure({ timeout: 30000 })
const route = '/image-upload-test/'
const input = resolve('docs-astro/public/demo-data/upload/sideways.jpg')
async function largestDownload(page: Page) {
  const saved = await page
    .locator('#outputs a')
    .last()
    .evaluate(async (a) => {
      const bytes = await (await fetch(a.getAttribute('href') ?? '')).arrayBuffer()
      return Array.from(new Uint8Array(bytes))
    })
  return sharp(Buffer.from(saved))
}

for (const heic of [false, true])
  for (const format of ['webp', 'jpeg', 'avif'] as const)
    programTest(
      `packed programs with ${heic ? 'HEIC' : 'JPEG'} input and ${format} output`,
      async ({ page, consumer }) => {
        await checkPrograms(page, consumer, heic ? 'heic' : 'jpeg', format)
      },
    )

for (const source of ['svg', 'cut'] as const)
  programTest(`packed programs for ${source}`, async ({ page, consumer }) => {
    await checkPrograms(page, consumer, source, 'webp')
  })

test('only previews load at first and HEIC needs a new choice on every file', async ({
  page,
  browserName,
}) => {
  const requests: string[] = []
  page.on('request', (req) => requests.push(req.url()))
  await page.goto(route)
  await expect(page.locator('#drop')).toBeVisible()
  expect(requests.some((url) => /upload\/(?!thumbs|$)/.test(url))).toBe(false)
  await page.locator('[data-id=heic]').focus()
  await page.goto(`${route}?example=heic`)
  await expect(page.locator('#heicPreview')).toBeVisible()
  await expect(page.locator('#gate')).toContainText('patent rights')
  await expect(
    page.getByRole('button', { name: 'Load the experimental HEIC reader' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'All examples' })).toBeVisible()
  expect(requests.some((url) => /\/heic-[\w-]+\.js/.test(url))).toBe(false)
  await page.locator('#allow').click()
  await expect(page.locator('#outputs a')).toHaveCount(2)
  if (browserName === 'chromium')
    expect(requests.some((url) => /\/heic-[\w-]+\.js/.test(url))).toBe(true)
  await expect(page.locator('#embedded img')).toHaveCount(1)
  await page.locator('#pick').setInputFiles('docs-astro/public/demo-data/upload/galaxy.heic')
  await expect(page.locator('#allow')).toBeVisible()
  expect(
    requests.filter(
      (url) => /^https?:/.test(url) && new URL(url).origin !== new URL(page.url()).origin,
    ),
  ).toEqual([])
})

test('replacement, cancellation, page selection and refused limits', async ({ page }) => {
  await page.goto(route)
  await page.locator('[data-id=large]').click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('#gallery')).toBeVisible()
  await page.locator('[data-id=large]').click()
  await page.locator('#pick').setInputFiles(input)
  await expect(page.locator('#facts')).toContainText('Orientation 6')
  await page.locator('[name=limit]').selectOption('1')
  await expect(page.locator('#afterTitle')).toHaveText('No output')
  await expect(page.locator('#outputs a')).toHaveCount(0)
  await page.locator('#back').click()
  await page.locator('[data-id=fax]').click()
  await expect(page.locator('#afterTitle')).toContainText('Page 2')
  await page.getByRole('combobox', { name: 'Page', exact: true }).selectOption({ value: '0' })
  await expect(page.locator('#snippet')).toContainText('frame: 0')
  await expect(page.locator('#outputs a')).toHaveCount(2)
  await expect(page.locator('#heading')).toHaveText('Two-page fax')
  await expect(page.locator('#afterTitle')).toContainText('Page 1')
})
test('the examples and instructions work without scripts', async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 750 },
  })
  await page.goto(route)
  await expect(page.locator('#gallery img')).toHaveCount(40)
  await expect(page.locator('#more tbody a')).toHaveCount(20)
  await expect(page.locator('#quick')).toContainText('Your picture stays in this browser')
  await expect(page.locator('#snippet')).toHaveText(exampleCode(defaults, 'Browser'))
  await expect(page.locator('#drop')).toBeHidden()
  await expect(page.locator('#hosts')).toBeHidden()
  await expect(page.locator('#copy')).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.close()
})

for (const first of [0, 5, 10, 15])
  test(`examples ${first + 1} to ${first + 5} show the comparison and valid downloads`, async ({
    page,
  }) => {
    await page.goto(route)
    const buttons = page.locator('#gallery button')
    await expect(buttons).toHaveCount(20)
    for (const button of (await buttons.all()).slice(first, first + 5)) {
      const id = await button.getAttribute('data-id')
      if (id === 'heic') continue
      await button.click()
      await expect(page.locator('#report'), id ?? '').toBeVisible()
      await expect(page.locator('#progress')).toBeHidden()
      await expect(page.locator('#outputs a')).toHaveCount(
        id === 'cut' ? 0 : id === 'large' || id === 'screen' ? 3 : 2,
      )
      if (id === 'cut') {
        await expect(page.locator('#finding')).toContainText('255 of 480')
        await expect(page.locator('#snippet')).not.toContainText('tolerantDecoding')
        await page.getByRole('button', { name: 'Show the part that can be read' }).press('Enter')
        await expect(page.locator('#outputs a')).toHaveCount(2)
        await expect(page.locator('#snippet')).toContainText("tolerantDecoding: 'partial'")
        await expect(page.locator('#finding')).toContainText('damaged')
        await expect(page.locator('#lost')).toContainText('Detail in the damaged area')
        await expect(page.locator('#after img')).toHaveJSProperty('naturalWidth', 720)
        await expect(page.locator('#before img')).toHaveJSProperty('naturalWidth', 720)
        const recovered = await largestDownload(page)
        expect(await recovered.metadata()).toMatchObject({
          format: 'webp',
          width: 720,
          height: 480,
        })
        const lower = await recovered
          .extract({ left: 0, top: 400, width: 720, height: 80 })
          .raw()
          .toBuffer()
        expect(lower.every((value) => Math.abs(value - 128) < 4)).toBe(true)
      }
      await expect(page.locator('#before > *').first()).toBeVisible()
      await expect(page.locator('#after > *').first()).toBeVisible()
      await expect(page.locator('#answer')).toContainText('→')
      for (const img of await page.locator('#report img, #outputs img, #report video').all())
        await expect(img).toHaveAccessibleName(/\S/)
      expect(new URL(page.url()).searchParams.get('example')).toBe(id)
      if (['psd', 'fax', 'raw'].includes(id ?? '')) {
        await expect(page.locator('#step')).toHaveText('What <img> shows')
        await expect(page.locator('#embedded img')).toHaveCount(id === 'raw' ? 1 : 2)
      }
      if (['motion', 'depth', 'hdr'].includes(id ?? ''))
        await expect(page.locator('#step')).toHaveText('Also inside this file')
      if (id === 'raw') {
        await expect(page.locator('#kept')).toHaveText('Embedded JPEG preview')
        await expect(page.locator('#lost')).toContainText('Raw sensor data')
      }
      if (id === 'sunrise')
        await expect(page.getByRole('link', { name: 'Download 16-bit PNG' })).toBeVisible()
      if (id === 'renamed') await expect(page.locator('#before mark')).toHaveCount(16)
      if (id === 'screen') {
        await expect(page.locator('#before img')).toHaveJSProperty('naturalWidth', 720)
        await expect(page.locator('#after img')).toHaveAccessibleName(
          'Detail of the small WebP copy',
        )
        await expect(page.locator('#finding')).toContainText('90 × 60 pixels in both')
      }
      if (id === 'large') {
        await expect(page.locator('#before .square')).toContainText('96 MB')
        await expect(page.locator('#boundNote')).toBeVisible()
        await expect(page.locator('.square')).toHaveCount(2)
      }
      if (id === 'bmp') await expect(page.locator('.square')).toHaveCount(2)
      if (id !== 'cut') {
        await expect(page.locator('#checked summary')).toContainText('all rows decode')
        await expect(page.locator('#checks')).toContainText('large · format')
      }
      if (['p3', 'adobe', 'logo', 'sunrise'].includes(id ?? ''))
        await expect(page.locator('#slider')).toBeVisible()
      if (id === 'print' && page.context().browser()?.browserType().name() === 'chromium')
        await expect(page.locator('#method')).toHaveText('Adobe marker removed')
      if (id === 'sideways')
        await expect(page.locator('#answer')).toHaveText(
          /^JPEG, 35 kB, on its side → WebP, \d\d kB, upright, no camera tags$/,
        )
      if (id === 'logo')
        await expect(page.locator('#finding')).toContainText('47,532 partly transparent pixels')
      if (id === 'motion') await expect(page.locator('#before video')).toHaveCount(1)
      if (['apng', 'adobe', 'sideways', 'p3', 'logo', 'depth', 'hdr'].includes(id ?? ''))
        await expect(page.locator('#before img')).toHaveCount(1)
      await page.locator('#back').click()
    }
  })

test('a tiny mirrored photo reports its orientation and the downloaded byte count', async ({
  page,
}) => {
  const buffer = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'black' } })
    .withMetadata({ orientation: 2 })
    .jpeg()
    .toBuffer()
  await page.goto(route)
  await page.locator('#pick').setInputFiles({ name: 'mirror.jpg', mimeType: 'image/jpeg', buffer })
  await expect(page.locator('#answer')).toContainText('mirrored')
  const bytes = await page
    .locator('#outputs a')
    .evaluate(async (link) => (await (await fetch(link.getAttribute('href') ?? '')).blob()).size)
  await expect(page.locator('#answer')).toContainText(`WebP, ${bytes} B`)
})

test('small and large screens keep the controls, comparisons and code in view', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(route)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      // WebKit scrolls to the focused example a moment later, so scroll up until it stays.
      await expect(async () => {
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect(page.locator('[data-id=sideways] img').first()).toBeInViewport({
          timeout: 1000,
        })
      }).toPass({ timeout: 30000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.locator('[data-id=position]').press('Enter')
      await expect(page.locator('#heading')).toBeFocused()
      await expect(page.locator('#before')).toContainText('Position · Date · Camera')
      const lines = await page
        .locator('#answer')
        .evaluate((node) =>
          Math.round(node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)),
        )
      expect(lines).toBeLessThanOrEqual(width >= 768 ? 1 : 3)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.locator('#back').click()
      await expect(page.locator('[data-id=position]')).toBeFocused()
    }
  }
})
test('format, quality and the joint memory limit follow the latest settings', async ({ page }) => {
  await page.goto(route)
  await page.locator('[data-id=position]').click()
  await page.locator('[name=metadata]').selectOption('basic')
  await page.locator('[name=quality]').fill('72')
  await page.locator('[name=limit]').selectOption('128')
  await expect(page.locator('#progress')).toBeHidden()
  await expect(page.locator('#outputs a')).toHaveCount(2)
  await expect(page.locator('#written')).toContainText('Demo camera')
  await expect(page.locator('#plan')).toHaveText(
    /Upper bound for all copies · [\d,]+ bytes · 128\sMiB limit/,
  )
  await expect(page.locator('#bars .fill')).toHaveCount(2)
  for (const bar of await page.locator('#bars .fill').all()) await expect(bar).toBeVisible()
  for (const host of ['Worker · 128 MB', 'Lambda · 256 MB', 'Lambda · 512 MB'])
    await expect(page.locator('#bars')).toContainText(host)
  await expect(page.locator('#snippet')).toHaveText(
    exampleCode({ ...defaults, quality: 72, metadata: 'basic', limit: 128 }, 'Browser'),
  )
  await page.locator('[name=limit]').selectOption('0')
  await page.locator('[name=format]').selectOption('avif')
  await expect(page.locator('#afterTitle')).toContainText('AVIF')
  await expect(page.locator('#outputs a').last()).toHaveAttribute('download', 'large.avif')
  await page.locator('#back').click()
  await page.locator('[data-id=sunrise]').click()
  await expect(page.locator('#plan')).toContainText('Upper bound for all copies')
  await page.locator('#back').click()
  await page.locator('[data-id=fax]').click()
  await expect(page.locator('#plan')).toContainText('The TIFF reader has no managed memory bound.')
  await expect(page.locator('#bars')).toBeEmpty()
  await expect(page.locator('#boundNote')).toBeHidden()
})

test('a dropped file named position.jpg shows only what its pixels and tags support', async ({
  page,
}) => {
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || req.url().includes('position.jpg')) sent.push(req.url())
  })
  await page.goto(route)
  await expect(page.locator('#drop')).toBeVisible()
  const dataTransfer = await page.evaluateHandle((encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'position.jpg', { type: 'image/jpeg' }))
    return data
  }, readFileSync(input).toString('base64'))
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer })
  await expect(page.getByRole('heading', { name: 'position.jpg' })).toBeFocused()
  await expect(page.locator('#facts')).toContainText('Orientation 6')
  await expect(page.locator('#facts')).not.toContainText('position')
  await expect(page.getByRole('img', { name: 'Orientation tag removed' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Download large' })).toBeVisible()
  expect(sent).toEqual([])
  await page
    .locator('#pick')
    .setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('bad') })
  await expect(page.locator('#failure')).toContainText('text')
  await expect(page.locator('#outputs a')).toHaveCount(0)
})

test('share a comparison and reveal a local position only by choice', async ({ page }) => {
  await page.goto(`${route}?example=adobe`)
  const slider = page.getByRole('slider', { name: 'Compare pictures' })
  await expect(slider).toHaveValue('50')
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('51')
  await expect(page.locator('#bars .fill')).toHaveCount(2)
  await page.locator('#pick').setInputFiles('docs-astro/public/demo-data/upload/position.jpg')
  await expect(page.locator('#before')).toContainText('This photo says where it was taken')
  expect(new URL(page.url()).search).toBe('')
  await expect(page.locator('body')).not.toContainText('0.00000°')
  await page.getByRole('button', { name: 'Show the position' }).click()
  await expect(page.locator('#before')).toContainText('0.00000° N, 0.00000° E')
  await page.locator('#back').click()
  await expect(page.locator('body')).not.toContainText('0.00000°')
})

test('Basic lists the saved fields and the checks for both sizes', async ({ page }) => {
  await page.goto(`${route}?example=position`)
  await expect(page.locator('#widthNote')).toContainText('660 pixels wide')
  await expect(page.locator('#checked summary')).toContainText('no camera tags')
  await page.locator('[name=metadata]').selectOption('basic')
  await expect(page.locator('#written')).toContainText('Model · Demo camera')
  await expect(page.locator('#answer')).not.toContainText('no camera tags')
  await page.locator('#checked summary').press('Enter')
  await expect(page.locator('#checks')).toContainText('small · metadata · basic')
  await expect(page.locator('#checks')).toContainText('large · decodes · 300')
  const meta = await (await largestDownload(page)).metadata()
  expect(meta.exif?.includes('Demo camera')).toBe(true)
  await page.locator('[name=metadata]').selectOption('none')
  await expect(page.locator('#checked summary')).toContainText('no camera tags')
  await expect(page.locator('#written')).toBeHidden()
})
test('local 12 MP photo and wrong name stay private at 200% zoom', async ({ page }) => {
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' || r.url().includes('holiday')) sent.push(r.url())
  })
  await page.setViewportSize({ width: 780, height: 900 })
  await page.goto(route)
  await page.addStyleTag({ content: 'html{zoom:2}' })
  const picker = page.locator('#pick')
  await picker.setInputFiles('benchmark/corpus/files/hdr-surgery-synthetic-12mp.jpg')
  await expect(page.locator('#outputs a')).toHaveCount(3)
  await expect(page.locator('#facts')).toContainText('4000 × 3000')
  for (const width of [320, 800, 1600])
    await expect(page.locator('#outputs')).toContainText(`${width} ×`)
  await picker.setInputFiles({
    name: 'holiday.jpg',
    mimeType: 'image/jpeg',
    buffer: readFileSync('docs-astro/public/demo-data/upload/island.webp'),
  })
  await expect(page.locator('#before mark')).toHaveCount(16)
  await expect(page.locator('#facts')).toContainText('file name does not match')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(780)
  expect(sent).toEqual([])
})
test('the bytes explain why a file cannot open as a picture', async ({ page }) => {
  await page.goto(route)
  for (const [buffer, reason] of [
    [Buffer.alloc(0), 'empty'],
    [Buffer.from('An ordinary text file.'), 'text'],
    [Buffer.from('<html><title>404</title></html>'), 'web page'],
    [Buffer.from('PK\x03\x04'), 'archive'],
    [Buffer.from('RIFF0000AVI '), 'video'],
    [Buffer.from('ID3'), 'audio file'],
    [Buffer.from('0000ftypisom'), 'audio or video'],
    [Buffer.from('d0cf11e0a1b11ae1', 'hex'), 'Word document'],
    [Buffer.alloc(32 * 1024 ** 2 + 1), 'up to 32 MiB'],
  ] as const) {
    await page
      .locator('#pick')
      .setInputFiles({ name: 'picture.jpg', mimeType: 'image/jpeg', buffer })
    await expect(page.locator('#failure')).toContainText(reason)
    await expect(page.locator('#recover')).toBeHidden()
    await expect(page.locator('#outputs a')).toHaveCount(0)
  }
})

test('only SVG content loads the drawing code and the web copy reports its size', async ({
  page,
  browserName,
}) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  const svg = () => requests.some((url) => /\/svg-[\w-]+\.js/.test(url))
  await page.goto(`${route}?example=logo`)
  await expect(page.locator('#outputs a')).toHaveCount(2)
  expect(svg()).toBe(false)
  await page.locator('#pick').setInputFiles({
    name: 'drawing.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('<svg viewBox="0 0 48 30"><rect width="48" height="30" fill="red"/></svg>'),
  })
  await expect(page.locator('#answer')).toContainText('SVG,')
  await expect(page.locator('#finding')).toContainText('48 × 30 pixels')
  await expect(page.locator('#outputs a')).toHaveCount(1)
  await expect(page.locator('#snippet')).toContainText("import('purejsimage/svg')")
  if (browserName === 'chromium') expect(svg()).toBe(true)
  await page.locator('[name=limit]').selectOption('128')
  await expect(page.locator('#outputs a')).toHaveCount(0)
  await expect(page.locator('#plan')).toContainText('pixel reader')
  await expect(page.locator('#targetNote')).toContainText('No copies')
  await page.locator('#pick').setInputFiles(input)
  await expect(page.locator('#facts')).toContainText('Orientation 6')
  await expect(page.locator('#snippet')).not.toContainText('rasterizeSvg')
})

test('keyboard focus warms the reader without fetching the example', async ({
  page,
  browserName,
}) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.goto(route)
  await expect(page.locator('#drop')).toBeVisible()
  const bmp = () => requests.some((url) => /\/bmp-[\w-]+\.js/.test(url))
  expect(bmp()).toBe(false)
  await page.locator('[data-id=bmp]').focus()
  // Only Chromium exposes dedicated worker requests to this listener.
  if (browserName === 'chromium') await expect.poll(bmp).toBe(true)
  expect(requests.some((url) => url.endsWith('/billing.bmp'))).toBe(false)
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    'content',
    'https://purejsimage.com/assets/upload-test.jpg',
  )
})
