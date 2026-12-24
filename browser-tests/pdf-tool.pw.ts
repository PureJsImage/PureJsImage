import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { pdfBrowserExample } from '../docs-astro/src/data/pdf-examples.ts'
import { convert } from '../src/index.ts'
import { openPdfPages } from '../src/pdf-pages/node.ts'
import { objects, parts, twoPages } from '../tests/helpers/pdf.ts'
import { encrypted } from '../tests/helpers/pdf-encrypted.ts'
import { pageFile } from '../tests/helpers/pdf-page.ts'

const sample = 'docs-astro/public/demo-data/app/pdf/sample.pdf'
const message = (page: Page) => page.locator('#message')
const choose = (page: Page, buffer: Buffer, name = 'paper.pdf') =>
  page.locator('#files').setInputFiles({ name, mimeType: 'application/pdf', buffer })
async function ready(page: Page, words: string) {
  await expect(message(page)).toHaveText(words, { timeout: 30_000 })
}
async function save(page: Page, width: number) {
  await page.locator('#width').fill(String(width))
  const event = page.waitForEvent('download')
  await page.locator('#width').press('Enter')
  const file = await event
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}
/** The place of an element in parts of the drawn page. */
const place = (page: Page, selector: string) =>
  page.locator(selector).evaluate((item) => {
    const sheet = document.querySelector('#canvas')?.getBoundingClientRect()
    if (!sheet) throw new Error('No page')
    const box = item.getBoundingClientRect()
    return [
      (box.x - sheet.x) / sheet.width,
      (box.y - sheet.y) / sheet.height,
      box.width / sheet.width,
      box.height / sheet.height,
    ]
  })

test('open the sample on a phone with keys, find a word, change the page and save a PNG', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const scripts: Promise<number>[] = []
  const record = (r: import('@playwright/test').Response) => {
    if (r.request().resourceType() === 'script')
      scripts.push(r.body().then((bytes) => gzipSync(bytes).length))
  }
  page.on('response', record)
  await page.goto('/pdf/')
  page.off('response', record)
  const inline = await page.locator('script:not([src])').allTextContents()
  const bytes = (await Promise.all(scripts)).reduce(
    (a, b) => a + b,
    gzipSync(inline.join('')).length,
  )
  expect(bytes).toBeLessThan(60_000)
  expect(page.workers()).toHaveLength(0)

  await page.locator('#sample').press('Enter')
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  await expect(page.locator('#notes')).toHaveText(
    'Nothing on this page was skipped or drawn with another font.',
  )
  await expect(page.locator('#words')).toContainText('Short answer')
  await expect(page.locator('#previous')).toBeDisabled()
  await page.locator('#next').press('Enter')
  await ready(page, 'Page 2 of 2 in sample.pdf.')
  await expect(page.locator('#next')).toBeDisabled()
  await expect(page.locator('#number')).toHaveValue('2')
  await expect(page.locator('#words')).toContainText('Bits per pixel')

  // The search starts at the page on the screen, and Enter goes on to the next match.
  await page.locator('#phrase').fill('ciede2000')
  await page.locator('#phrase').press('Enter')
  await expect(page.locator('#hits')).toContainText('2 matches on 2 pages')
  await expect(page.locator('#list button')).toHaveCount(2)
  await expect(page.locator('#list button[aria-current=true]')).toContainText('Page 2')
  const paper = await openPdfPages(sample)
  try {
    const { width, height, lines } = await paper.text(2)
    const word = lines.flat().find(([text]) => text === 'CIEDE2000')
    if (!word) throw new Error('The sample has lost its word')
    const wanted = [word[1] / width, word[2] / height, word[3] / width, word[4] / height]
    const marked = await place(page, '.mark.hit')
    for (const [i, value] of wanted.entries()) expect(marked[i]).toBeCloseTo(value, 2)
    // Dark letters fill a part of the mark, and the paper to its right is empty.
    const ink = await page
      .locator('#canvas')
      .evaluate((item, [x = 0, y = 0, wide = 0, tall = 0]) => {
        if (!(item instanceof HTMLCanvasElement)) throw new Error('No canvas')
        const dark = (left: number) => {
          const { data } =
            item
              .getContext('2d')
              ?.getImageData(
                left * item.width,
                y * item.height,
                wide * item.width,
                tall * item.height,
              ) ?? {}
          return data ? (4 * data.filter((v, i) => i % 4 === 0 && v < 128).length) / data.length : 0
        }
        return [dark(x), dark(x + wide * 1.1)]
      }, wanted)
    expect(ink[0]).toBeGreaterThan(0.1)
    expect(ink[1]).toBe(0)

    const { name, bytes: png } = await save(page, 800)
    expect(name).toBe('sample-page-2.png')
    const drawn = await paper.draw(2, { width: 800 })
    const node = await convert(drawn, { format: 'png' })
    const [got, expected] = await Promise.all(
      [png, node.bytes].map((data) => sharp(data).raw().toBuffer({ resolveWithObject: true })),
    )
    expect(got?.info).toMatchObject({ width: 800, height: drawn.height, channels: 3 })
    expect(got?.data.equals(expected?.data ?? Buffer.alloc(0))).toBe(true)
    await expect(page.locator('#saved')).toContainText(`800 × ${drawn.height} pixels`)
  } finally {
    paper.close()
  }
  await page.locator('#width').fill('12')
  await page.locator('#width').press('Enter')
  await expect(page.locator('#saved')).toHaveText('Enter a whole number from 16 to 10000.')

  await page.locator('#phrase').press('Enter')
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  await expect(page.locator('#list button[aria-current=true]')).toContainText('Page 1')
  await expect(page.locator('.mark.hit')).toBeInViewport()
  await page.locator('#phrase').fill('zebra')
  await page.locator('#phrase').press('Enter')
  await expect(page.locator('#hits')).toHaveText(
    'No match for “zebra” in 2 pages. Try a shorter part of the word.',
  )
  await expect(page.locator('.mark')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('zoom in, copy the text and the boxes of a page', async ({ page, context, browserName }) => {
  if (browserName === 'chromium')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/pdf/')
  await page.locator('#sample').click()
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  const width = () => page.locator('#canvas').evaluate((item) => item.clientWidth)
  const before = await width()
  await page.locator('#larger').click()
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  await expect(page.locator('#zoom')).toHaveText('1.5×')
  expect((await width()) / before).toBeCloseTo(1.5, 1)
  await page.locator('#number').fill('2')
  await page.locator('#number').press('Enter')
  await ready(page, 'Page 2 of 2 in sample.pdf.')
  await expect(page.locator('#copied')).toContainText('words')
  if (browserName !== 'chromium') return
  await page.locator('#copy-text').click()
  await expect(page.locator('#copied')).toHaveText('Copied the text of page 2.')
  const copied = () => page.evaluate(() => navigator.clipboard.readText())
  expect(await copied()).toContain('Results\nTable 1. File size')
  await page.locator('#copy-boxes').click()
  await expect(page.locator('#copied')).toContainText('drawn 952 pixels wide')
  const paper = await openPdfPages(sample)
  try {
    const text = await paper.text(2, { width: 952 })
    expect(JSON.parse(await copied())).toEqual({ page: 2, ...text })
    await page.getByText('Do this in a terminal').click()
    await page.getByRole('button', { name: 'Copy commands' }).press('Enter')
    await expect.poll(copied).toBe(await page.locator('#command').textContent())
  } finally {
    paper.close()
  }
})

test('explain files that do not open, then open a good one', async ({ page }) => {
  await page.goto('/pdf/')
  await choose(page, Buffer.from('%PDF-1.7\nnothing else'), 'broken.pdf')
  await expect(message(page)).toContainText('broken.pdf is damaged and cannot be opened')
  await expect(page.locator('#viewer')).toBeHidden()
  await page.locator('#technical summary').press('Enter')
  await expect(page.locator('#original')).not.toBeEmpty()

  await choose(page, Buffer.from('GIF89a'), 'cat.gif')
  await expect(message(page)).toHaveText(/^Choose a PDF\. cat\.gif has another format/u)
  await choose(page, Buffer.alloc(0), 'nothing.pdf')
  await expect(message(page)).toHaveText('Choose another file. nothing.pdf is empty.')

  // The key check of this file fails for the empty password.
  const [, security = ''] = encrypted[0] ?? []
  const items = parts('', undefined, '', [security.replace(/\/U<../u, '/U<ff')])
  const id = '00'.repeat(16)
  await choose(page, objects(items, `/ID [<${id}><${id}>]/Encrypt 6 0 R`), 'locked.pdf')
  await expect(message(page)).toContainText('locked.pdf needs a password')
  await expect(page.locator('#viewer')).toBeHidden()

  await choose(page, await readFile(sample), 'good.pdf')
  await ready(page, 'Page 1 of 2 in good.pdf.')
  await expect(page.locator('#technical')).toBeHidden()
})

test('say when a page has no text layer and when a font is missing', async ({ page }) => {
  await page.goto('/pdf/')
  await choose(page, twoPages(), 'scan.pdf')
  await ready(page, 'Page 1 of 2 in scan.pdf.')
  await expect(page.locator('#copied')).toContainText('This page has no text layer')
  await expect(page.locator('#copied')).toContainText('OCR')
  await expect(page.locator('#copy-text')).toBeDisabled()
  await page.locator('#phrase').fill('word')
  await page.locator('#phrase').press('Enter')
  await expect(page.locator('#hits')).toContainText('has no text layer, so there is nothing to')

  await choose(
    page,
    pageFile('BT /A 20 Tf 10 40 Td (0110) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>'),
    'plain.pdf',
  )
  await ready(page, 'Page 1 of 1 in plain.pdf.')
  await expect(page.locator('#phrase')).toHaveValue('')
  await expect(page.locator('#hits')).toBeEmpty()
  await expect(page.locator('#notes')).toContainText(
    'The font Helvetica is missing or damaged in this file. 4 letters use plain built-in letters.',
  )
  const where = page.getByRole('button', { name: 'Show where' })
  await where.press('Enter')
  await expect(where).toHaveAttribute('aria-pressed', 'true')
  const [x = 0, y = 0, width = 0] = await place(page, '.mark.place')
  expect(x).toBeCloseTo(0.1, 1)
  expect(y).toBeGreaterThan(0.35)
  expect(y).toBeLessThan(0.62)
  expect(width).toBeGreaterThan(0.3)
  await where.press('Enter')
  await expect(page.locator('.mark')).toHaveCount(0)
})

test('stop the work and go on with the same file', async ({ page }) => {
  await page.goto('/pdf/')
  await page.locator('#sample').click()
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  // The width asks for a drawing that takes long enough to stop it.
  await page.locator('#width').fill('5000')
  await page.locator('#width').press('Enter')
  await expect(page.locator('#stop')).toBeVisible()
  await page.locator('#stop').press('Enter')
  await expect(message(page)).toHaveText('Stopped. Choose a page to go on.')
  await expect.poll(() => page.workers()).toHaveLength(0)
  await expect(page.locator('#working')).toBeHidden()
  await expect(page.locator('#save-button')).toBeEnabled()
  await page.locator('#next').click()
  await ready(page, 'Page 2 of 2 in sample.pdf.')
  await expect(page.locator('#words')).toContainText('Bits per pixel')
})

test('run the browser example of the page', async ({ page }) => {
  const bundle = await build({
    stdin: { contents: pdfBrowserExample, resolveDir: process.cwd() },
    tsconfigRaw: {}, // Resolve package exports from dist without the repository's source aliases.
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
  })
  const body = bundle.outputFiles[0]?.text ?? ''
  await page.route('/page.js', (route) => route.fulfill({ body, contentType: 'text/javascript' }))
  await page.route('/example.html', (route) =>
    route.fulfill({
      body: '<!doctype html><input type="file" id="pdf"><img id="page"><pre id="text"></pre><script type="module" src="/page.js"></script>',
      contentType: 'text/html',
    }),
  )
  await page.goto('/example.html')
  await page.locator('#pdf').setInputFiles(sample)
  await expect(page.locator('#text')).toContainText('Short answer', { timeout: 30_000 })
  const size = await page.locator('#page').evaluate(async (item) => {
    if (!(item instanceof HTMLImageElement)) throw new Error('No picture')
    await item.decode()
    return [item.naturalWidth, item.naturalHeight]
  })
  expect(size).toEqual([1200, 1553])
})

test('stop a page change without leaving the old page under the new number', async ({ page }) => {
  await page.goto('/pdf/')
  await page.locator('#sample').click()
  await ready(page, 'Page 1 of 2 in sample.pdf.')
  // Stop in the same turn so even a fast worker cannot finish the second page.
  await page.evaluate(() => {
    document.getElementById('next')?.click()
    document.getElementById('stop')?.click()
  })
  await expect(page.locator('#number')).toHaveValue('2')
  await expect(page.locator('#canvas')).toHaveAttribute('width', '1')
  await expect(page.locator('#canvas')).not.toHaveAttribute('aria-label', /Page 1/u)
  await page.locator('#previous').click()
  await ready(page, 'Page 1 of 2 in sample.pdf.')
})

test('keep the chosen file when a slower sample arrives', async ({ page }) => {
  await page.goto('/pdf/')
  const pending = new Promise<import('@playwright/test').Route>((resolve) => {
    void page.route('**/sample.pdf', resolve)
  })
  await page.locator('#sample').click()
  const route = await pending
  await choose(page, twoPages())
  await ready(page, 'Page 1 of 2 in paper.pdf.')
  await route.fulfill({ path: sample })
  await page.locator('#next').click()
  await ready(page, 'Page 2 of 2 in paper.pdf.')
})

test('keep navigation working after a fractional page number', async ({ page }) => {
  await page.goto('/pdf/')
  await choose(page, twoPages())
  await ready(page, 'Page 1 of 2 in paper.pdf.')
  await page.locator('#number').fill('1.5')
  await page.locator('#number').press('Enter')
  await expect(page.locator('#number')).toHaveValue('1')
  await page.locator('#next').click()
  await ready(page, 'Page 2 of 2 in paper.pdf.')
})

test('clear old hits as the query changes and keep the note marker', async ({ page }) => {
  await page.goto('/pdf/')
  await choose(
    page,
    pageFile('BT /A 20 Tf 10 40 Td (0110) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>'),
  )
  await ready(page, 'Page 1 of 1 in paper.pdf.')
  const phrase = page.locator('#phrase')
  await phrase.fill('0110')
  await phrase.press('Enter')
  await expect(page.locator('.mark.hit')).toHaveCount(1)
  const where = page.getByRole('button', { name: 'Show where' })
  await where.click()
  await phrase.fill('different')
  await expect(page.locator('#hits')).toBeEmpty()
  await phrase.press('Enter')
  await expect(page.locator('#hits')).toContainText('No match')
  await expect(where).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.mark.place')).toHaveCount(1)
})
