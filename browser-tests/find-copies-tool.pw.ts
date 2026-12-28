import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { encodeTiffDocument } from '../src/codecs/tiff.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { damagedJpeg } from '../tests/helpers/damaged-jpeg.ts'
import { selectDirectory } from './directory-input.ts'

const files = 'docs-astro/public/demo-data/app'
async function ready(page: Page) {
  await expect(page.locator('#answer:not([inert])')).toBeVisible({ timeout: 30000 })
}
async function save(page: Page, name: string) {
  const event = page.waitForEvent('download')
  await page.getByRole('link', { name }).press('Enter')
  return readFile(await (await event).path(), 'utf8')
}
test('find copies on a phone with keys, reuse the index, zoom and compare a PDF figure', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const scripts: Promise<number>[] = []
  page.on('response', (r) => {
    if (r.request().resourceType() === 'script')
      scripts.push(r.body().then((d) => gzipSync(d).length))
  })
  await page.goto('/copies/')
  const inline = gzipSync(
    (await page.locator('script:not([src])').allTextContents()).join(''),
  ).length
  expect((await Promise.all(scripts)).reduce((a, b) => a + b, inline)).toBeLessThan(60000)
  expect(page.workers()).toHaveLength(0)
  await page.locator('#sample').press('Enter')
  await ready(page)
  const list = page.locator('#places')
  await expect(list).toContainText('Group 1 · 5 pictures')
  await expect(list).toContainText('Most pixels')
  await expect(list).toContainText('Only part')
  await expect(list).toContainText('Turned')
  await expect(list).toContainText('Cropped')
  await expect(list).toContainText('Smaller')
  await expect(page.locator('#command')).not.toContainText('--of')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(await save(page, 'Save CSV')).toContain('"paper.pdf#dataset=0","1"')
  await page.locator('#crop').press('Enter')
  await ready(page)
  await expect(page.locator('#message')).toContainText('7 reused')
  await expect(page.locator('#summary')).toContainText('5 places')
  await expect(page.locator('#command')).toContainText("--of './crop.jpg'")
  await expect(page.locator('#code')).toContainText('findCopies(')
  const pdf = page.locator('article').filter({ hasText: 'paper.pdf' })
  await pdf.scrollIntoViewIfNeeded()
  await expect(pdf).toContainText('Figure 0 · page 1')
  await expect(pdf.locator('.mark')).toBeVisible()
  await expect(pdf.locator('img')).toBeVisible()
  await expect(pdf.getByText('Zoom')).toHaveAccessibleName(/Zoom.*paper.pdf.*Figure 0/u)
  await expect(pdf.getByText('Compare')).toHaveAccessibleName(/Compare.*paper.pdf.*Figure 0/u)
  await pdf.getByText('Zoom').press('Enter')
  // The figure shows the crop of 368 x 274 pixels at half its size.
  await expect(page.getByRole('dialog')).toContainText('184 × 137 pixels')
  await expect(page.locator('dialog img')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pdf.getByText('Zoom')).toBeFocused()
  const popup = page.waitForEvent('popup', { timeout: 8000 })
  await pdf.getByText('Compare').press('Enter')
  const tab = await popup
  await ready(tab)
  await expect(tab.locator('#code')).toContainText('paper.pdf')
  await expect(tab.locator('#code')).toContainText('"dataset":0')
  await tab.close()
  const report = await save(page, 'Save JSON')
  expect(JSON.parse(report)).toMatchObject({
    reused: 7,
    failed: [],
    places: expect.arrayContaining([
      expect.objectContaining({ picture: { file: 'paper.pdf', dataset: 0 } }),
    ]),
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.locator('#groups').press('Enter')
  await ready(page)
  await expect(page.locator('#summary')).toContainText('1 group')
})

test('stop and recover, report a damaged file and accept a dropped question', async ({ page }) => {
  await page.goto('/copies/')
  await page.route('**/copies/*.jpg', () => {})
  await page.locator('#sample').press('Enter')
  await page.locator('#stop').press('Enter')
  await expect(page.locator('#message')).toContainText('Stopped')
  await page.unroute('**/copies/*.jpg')
  const data = await readFile(`${files}/before.png`)
  await page.locator('#files').setInputFiles([
    { name: '=example.png', mimeType: 'image/png', buffer: data },
    { name: 'same.png', mimeType: 'image/png', buffer: data },
    { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') },
  ])
  await ready(page)
  await expect(page.locator('#places')).toContainText('bad.json')
  await expect(page.locator('#places')).toContainText('Same bytes')
  expect(await save(page, 'Save CSV')).toContain("'=example.png")
  await page.locator('#query').evaluate((item, bytes) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(bytes)], 'question.png'))
    item.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }))
  }, Array.from(data))
  await ready(page)
  await expect(page.locator('#summary')).toContainText('2 places')
  await page.locator('#of').setInputFiles(`${files}/after.png`)
  await ready(page)
  await expect(page.locator('#message')).toContainText('3 reused')
})

test('a group of 2000 small files draws in batches and can check more candidates', async ({
  page,
}) => {
  test.setTimeout(60000)
  await page.goto('/copies/')
  const progress = await page.locator('#drop').evaluate(async (item) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 16
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done))
    if (!png) throw new Error('No PNG')
    const transfer = new DataTransfer()
    for (let i = 0; i < 2000; i++) transfer.items.add(new File([png], `picture-${i}.png`))
    const status = document.getElementById('message')
    if (!status) throw new Error('No status')
    return new Promise<string>((resolve) => {
      const observer = new MutationObserver(() => {
        const text = status.textContent ?? ''
        if (!text.startsWith('Reading ')) return
        observer.disconnect()
        document.getElementById('stop')?.click()
        resolve(text)
      })
      observer.observe(status, { childList: true })
      item.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }))
    })
  })
  expect(progress).toMatch(/of 2000 · picture-\d+\.png/u)
  await expect(page.locator('#message')).toContainText('Stopped')
  await expect.poll(() => page.workers()).toHaveLength(0)
  await page.locator('#run').press('Enter')
  await ready(page)
  await expect(page.locator('#places')).toContainText('2000 pictures')
  const articles = page.locator('#places article')
  const first = await articles.count()
  expect(first).toBeLessThan(100)
  await page.getByText('Show more pictures').scrollIntoViewIfNeeded()
  await expect.poll(() => articles.count()).toBeGreaterThan(first)
  await page.locator('#of').setInputFiles({
    name: 'query.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 16
        return canvas.toDataURL().split(',')[1] ?? ''
      }),
      'base64',
    ),
  })
  await ready(page)
  await expect(page.locator('#places')).toContainText('not checked')
  await page.getByText('Check more').press('Enter')
  await ready(page)
  await expect(page.locator('#summary')).toContainText('1024 places')
  await expect(page.locator('#command')).toContainText('--max-checks 1024')
  await expect(page.locator('#message')).toContainText('2000 reused')
})

test('folder picker keeps paths and a new collection lists layers and TIFF pages', async ({
  page,
  browserName,
}) => {
  // Three plain pictures show the names. The phone test searches the realistic sample.
  const album = test.info().outputPath('album')
  await mkdir(join(album, 'more'), { recursive: true })
  const plain = new PNG({ width: 16, height: 16 })
  await writeFile(join(album, 'other.png'), PNG.sync.write(plain))
  plain.data.fill(255)
  for (const name of ['one.png', 'more/two.png'])
    await writeFile(join(album, name), PNG.sync.write(plain))
  async function listed() {
    await ready(page)
    await expect(page.locator('#message')).toContainText('3 files')
    await expect(page.locator('#places')).toContainText('album/one.png')
    await expect(page.locator('#places')).toContainText('album/more/two.png')
    await expect(page.locator('#code')).toContainText('./album')
  }
  await page.goto('/copies/')
  if (browserName === 'chromium') {
    // A synthetic File in DataTransfer has no directory entry. Drop a real folder.
    const session = await page.context().newCDPSession(page)
    const box = await page.locator('#drop').boundingBox()
    if (!box) throw new Error('Missing drop area')
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
      await session.send('Input.dispatchDragEvent', {
        type,
        x: box.x + 60,
        y: box.y + 15,
        data: { items: [], files: [album], dragOperationsMask: 1 },
      })
    await listed()
    await session.detach()
    await page.goto('/copies/')
  }
  const event = page.waitForEvent('filechooser')
  await page.locator('#directory').press('Enter')
  await selectDirectory((await event).element(), album)
  await listed()
  const psb = await readFile('tests/fixtures/psd/32bit5x5.psb')
  const tiff = new Uint8ArraySink()
  await encodeTiffDocument(tiff, {
    runtime: nodeRuntime,
    options: { format: 'classic' },
    pages: [0, 1].map(() => ({
      width: 6,
      height: 4,
      pixelFormat: 'rgb8',
      blocks: {
        async *[Symbol.asyncIterator]() {
          yield {
            x: 0,
            y: 0,
            width: 6,
            height: 4,
            stride: 18,
            format: 'rgb8' as const,
            data: new Uint8Array(72).fill(99),
          }
        },
      },
    })),
  })
  await page.locator('#files').setInputFiles([
    { name: 'a.psb', mimeType: 'application/octet-stream', buffer: psb },
    { name: 'b.psb', mimeType: 'application/octet-stream', buffer: psb },
    { name: 'stack.tif', mimeType: 'image/tiff', buffer: Buffer.from(tiff.toUint8Array()) },
  ])
  await ready(page)
  await expect(page.locator('#message')).toContainText('10 pictures')
  await expect(page.locator('#places')).toContainText('Layer 3')
  await expect(page.locator('#places')).toContainText('TIFF page 2')
})

test('rejecting a new collection clears the old files and retry action', async ({ page }) => {
  await page.goto('/copies/')
  const picker = page.locator('#files')
  await picker.setInputFiles(`${files}/before.png`)
  await ready(page)
  const file = {
    name: 'same.png',
    mimeType: 'image/png',
    buffer: await readFile(`${files}/after.png`),
  }
  await picker.setInputFiles([file, file])
  await expect(page.locator('#message')).toContainText('Two names overlap')
  await expect(page.locator('#run')).toBeHidden()
  await expect(page.locator('#addresses')).toBeEmpty()
  await page.locator('#groups').press('Enter')
  await expect(page.locator('#message')).toContainText('Choose a folder')
  await expect(page.locator('#answer')).toBeHidden()
})

test('shows the damage warning beside each copy and in zoom', async ({ page }) => {
  await page.goto('/copies/')
  const buffer = await damagedJpeg()
  await page
    .locator('#files')
    .setInputFiles(['a.jpg', 'b.jpg'].map((name) => ({ name, mimeType: 'image/jpeg', buffer })))
  await ready(page)
  const card = page.locator('article').first()
  await expect(card.locator('.preview')).toContainText('damaged')
  await page.locator('#of').setInputFiles({ name: 'query.jpg', mimeType: 'image/jpeg', buffer })
  await card.getByText('Zoom').click()
  await expect(page.getByRole('dialog')).toContainText('damaged')
})
