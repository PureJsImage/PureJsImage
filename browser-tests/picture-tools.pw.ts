import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import sharp from 'sharp'
import { twoPages } from '../tests/helpers/pdf.ts'
import { pageFile } from '../tests/helpers/pdf-page.ts'

const samples = 'docs-astro/public/demo-data/app'
async function save(page: Page, name: string) {
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name, exact: true }).click()
  const file = await download
  return readFile(await file.path())
}
async function ready(page: Page) {
  await expect(
    page.locator('#answer:not([inert])'),
    await page.locator('#message').innerText(),
  ).toBeVisible({ timeout: 20000 })
}
async function drag(page: Page) {
  const frame = page.locator('.frame').first()
  await frame.scrollIntoViewIfNeeded()
  const bounds = await frame.boundingBox()
  if (!bounds) throw new Error('No picture')
  const { x, y, width, height } = bounds
  await page.mouse.move(x + width * 0.15, y + height * 0.75)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.32, y + height * 0.9, { steps: 4 })
  await page.mouse.up()
  await ready(page)
}

for (const tool of ['view', 'compare']) {
  test(`${tool} starts small, stops and recovers from unreadable files`, async ({ page }) => {
    const scripts: Promise<number>[] = []
    const record = (r: import('@playwright/test').Response) => {
      if (r.request().resourceType() === 'script')
        scripts.push(r.body().then((bytes) => gzipSync(bytes).length))
    }
    page.on('response', record)
    await page.goto(`/${tool}/`)
    page.off('response', record)
    const inline = await page.locator('script:not([src])').allTextContents()
    const bytes = (await Promise.all(scripts)).reduce(
      (a, b) => a + b,
      gzipSync(inline.join('')).length,
    )
    expect(bytes).toBeLessThan(60000)
    expect(page.workers()).toHaveLength(0)
    await page.route('**/demo-data/app/*.png', () => {})
    await page.locator('#sample').press('Enter')
    await page.getByRole('button', { name: 'Stop' }).press('Enter')
    await expect(page.locator('#message')).toContainText('Stopped')
    await page
      .locator('#files')
      .setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('unreadable') })
    await expect(page.locator('#message')).toContainText('choose another file', { timeout: 20000 })
    await expect(page.locator('#answer')).toBeHidden()
    const details = page.locator('#technical')
    await details.locator('summary').press('Enter')
    await expect(details.locator('p')).toContainText('This looks like text')
    const bad = [
      ['error.json', Buffer.from('{"error":true}'), 'JSON text'],
      ['page.html', Buffer.from('<html></html>'), 'contains a web page'],
      ['empty.jpg', Buffer.alloc(0), 'empty.jpg is empty'],
      ['cut.png', Buffer.from('89504e470d0a1a0a', 'hex'), 'cut.png seems incomplete or damaged'],
    ] as const
    for (const [name, buffer, reason] of bad) {
      await page
        .locator('#files')
        .setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
      await expect(page.locator('#message')).toContainText(reason)
      await expect(details).toBeVisible()
      await expect(details.locator('p')).toBeHidden()
    }
    await page
      .locator('#files')
      .setInputFiles(
        tool === 'view'
          ? `${samples}/after.png`
          : [`${samples}/before.png`, `${samples}/after.png`],
      )
    await ready(page)
    await expect(details).toBeHidden()
    await expect(page.locator('#code')).toContainText('after.png')
    if (tool === 'compare') {
      await page.locator('#files').setInputFiles(`${samples}/before.png`)
      await expect(page.getByRole('button', { name: 'Choose a second file' })).toBeVisible()
      const event = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Choose a second file' }).press('Enter')
      await (await event).setFiles(`${samples}/after.png`)
      await ready(page)
      await expect(page.locator('#summary')).toContainText('1.7055%')
    }
  })
  test(`${tool} sample fits a phone, saves results and works with keys and a drag`, async ({
    page,
    context,
    browserName,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/${tool}/`)
    await page.locator('#sample').press('Enter')
    await ready(page)
    await page.getByText('Run this in Node.js').click()
    if (browserName === 'chromium') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      for (const id of ['command', 'code', 'prompt']) {
        const copy = page.locator(`[data-copy="${id}"]`)
        await copy.press('Enter')
        await expect(copy).toHaveText('Copied')
        const text = await page.locator(`#${id}`).textContent()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text)
        // The prompt is the same for everyone and never names the opened files.
        expect(text?.includes('.png')).toBe(id !== 'prompt')
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    for (const frame of await page.locator('.frame').all()) {
      expect(
        await frame.evaluate((f) => f.clientWidth <= (f.parentElement?.clientWidth ?? 0)),
      ).toBe(true)
    }
    const summary = page.locator('#summary')
    if (tool === 'view') {
      await expect(page.locator('.app-page')).toContainText('10 pixels')
      for (const caption of await page.locator('figcaption').all())
        expect(
          await caption.evaluate(
            (item) =>
              item.querySelector('button')?.offsetTop === item.querySelector('a')?.offsetTop,
          ),
        ).toBe(true)
      await expect(summary).toContainText('1389 × 868')
      await expect(page.locator('.stats').first()).toContainText('1550 tokens')
      for (const name of ['Save overview', 'Save detail']) {
        expect((await save(page, name)).subarray(1, 4).toString()).toBe('PNG')
      }
      await expect(page.getByRole('button', { name: 'Actual size' }).last()).toHaveAccessibleName(
        /Full detail/u,
      )
      await page.getByRole('button', { name: 'Actual size' }).first().click()
      expect(await page.locator('.actual img').evaluate((img) => img.clientWidth)).toBe(1389)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      )
      await page.getByRole('button', { name: 'Fit picture' }).click()
      await page.locator('#x').fill('31')
      await page.locator('#x').press('Enter')
      await expect(page.locator('#command')).toContainText('--zoom 31,640,320,320')
      await page.locator('.draw').click({ position: { x: 2, y: 2 } })
      await expect(page.locator('#command')).toContainText('--zoom 0,0,320,320')
      await drag(page)
      await expect(page.locator('#width')).not.toHaveValue('320')
      await page.locator('#model').selectOption('gpt')
      await ready(page)
      await expect(page.locator('#command')).toContainText('--for gpt')
    } else {
      await expect(summary).toContainText('1.7055%')
      await expect(page.locator('#places button')).toHaveCount(3)
      expect((await save(page, 'Save comparison')).subarray(1, 4).toString()).toBe('PNG')
      expect((await save(page, 'Save CSV')).toString()).toContain('0.0170546875')
      await page.locator('#places button').first().press('Enter')
      await expect(page.locator('.mark')).toHaveCount(3)
      await page.locator('#box button').press('Enter')
      await ready(page)
      await expect(summary).toContainText('0.96514%')
      await page.locator('#skips button').press('Enter')
      await ready(page)
      await expect(summary).toContainText('1.7055%')
      await drag(page)
      await expect(page.locator('#places button')).toHaveCount(2)
      await page.locator('#skips button').click()
      await ready(page)
      await page.locator('#mode').selectOption('fixed')
      await ready(page)
      await page.locator('#tolerance').fill('200')
      await page.locator('#tolerance').press('Tab')
      await ready(page)
      await expect(summary).toContainText('1.166%')
      await expect(page.locator('#command')).toContainText('"tolerance": 200')
    }
  })
}

test('compare two scans, explain unclear alignment, and compare layers and frames', async ({
  page,
}) => {
  await page.goto('/compare/')
  const files = page.locator('#files')
  await files.setInputFiles({ name: 'paper.pdf', mimeType: 'application/pdf', buffer: twoPages() })
  await expect(page.locator('#message')).toContainText('too few clear matches', { timeout: 20000 })
  await page.getByRole('button', { name: 'Compare without alignment' }).click()
  await ready(page)
  await expect(page.locator('#summary')).toContainText('100%')
  await page.locator('#align').uncheck()
  const buffer = pageFile(
    'BT /A 10 Tf 10 80 Td (Figure) Tj ET',
    '/Font<</A<</BaseFont/Helvetica>>>>',
  )
  await files.setInputFiles(
    ['old.pdf', 'new.pdf'].map((name) => ({ name, mimeType: 'application/pdf', buffer })),
  )
  await ready(page)
  await expect(page.locator('#summary')).toContainText('Helvetica')
  await expect(page.locator('#code')).toContainText('openPdfPages')
  await files.setInputFiles('tests/fixtures/psd/32bit5x5.psb')
  await ready(page)
  await page.getByLabel('After picture').selectOption('2')
  await ready(page)
  await page.getByLabel('Before picture').selectOption('1')
  await ready(page)
  await expect(page.locator('#summary')).toContainText('40%')
  const animation = await page.request.get('/demo-data/jpegxl-animation.jxl')
  await files.setInputFiles({
    name: 'motion.jxl',
    mimeType: 'image/jxl',
    buffer: await animation.body(),
  })
  await ready(page)
  await expect(page.locator('#summary')).toContainText('43.75%')
  await expect(page.locator('#code')).toContainText('"frame":1')
})

test('view local scans, drawings, measurements and maps', async ({ page }) => {
  await page.goto('/view/')
  const files = page.locator('#files')
  await files.setInputFiles({ name: 'paper.pdf', mimeType: 'application/pdf', buffer: twoPages() })
  await ready(page)
  await page.getByLabel('File picture').selectOption({ label: 'Page 2' })
  await ready(page)
  await expect(page.locator('#command')).toContainText('--page 2')
  await files.setInputFiles({
    name: 'drawing.pdf',
    mimeType: 'application/pdf',
    buffer: pageFile('BT /A 10 Tf 10 80 Td (Figure) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>'),
  })
  await ready(page)
  await expect(page.locator('#summary')).toContainText('Helvetica')
  await expect(page.locator('#code')).toContainText('openPdfPages')
  await expect(page.locator('#command')).toContainText('--page 1')
  for (const name of [
    'psd/transparentbg-gimp.psd',
    'exr/rgb.exr',
    'dng/sensor.dng',
    'cog/classic-deflate-rgb-nodata.tif',
  ]) {
    await files.setInputFiles(`tests/fixtures/${name}`)
    await ready(page)
    await expect(page.locator('#code')).toContainText(name.split('/')[1] ?? name)
  }
})

test('the smaller JPEG shows three edits even when almost every pixel differs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/compare/')
  const status = page.locator('#message')
  await status.evaluate((item) => {
    new MutationObserver(() => {
      item.setAttribute('data-steps', (item.getAttribute('data-steps') ?? '') + item.textContent)
    }).observe(item, { childList: true })
  })
  const mode = page.getByRole('combobox', { name: 'Tolerance' })
  const headline = page.locator('#summary strong')
  const list = page.locator('#places button')
  await expect(mode).toHaveValue('auto')
  await expect(page.locator('#tolerance')).toBeHidden()
  await page.locator('#jpeg').press('Enter')
  await ready(page)
  await expect(headline).toHaveText('3 likely changes')
  await expect(status).toHaveAttribute('data-steps', /Lining up and comparing the pictures…/u)
  await expect(page.locator('#summary p')).toContainText('99.936% of pixels differ')
  await expect(page.locator('#summary p')).toContainText(
    /A solid mark of \d+ x \d+ pixels in After that is \d+ of 255 levels darker or lighter/u,
  )
  await expect(list).toHaveText([/X 56, Y 184/, /X 320, Y 128/, /X 184, Y 24/])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  for (const id of ['code', 'command']) {
    await expect(page.locator(`#${id}`)).toContainText('after-small.jpg')
    await expect(page.locator(`#${id}`)).not.toContainText('tolerance')
  }
  await mode.selectOption({ label: 'Every difference' })
  await ready(page)
  await expect(page.locator('#tolerance')).toBeHidden()
  await expect(headline).toHaveText('99.936% of pixels changed')
  for (const id of ['code', 'command'])
    await expect(page.locator(`#${id}`)).toContainText('"tolerance": 0')
  await mode.selectOption('auto')
  await ready(page)
  for (let n = 2; n >= 0; n--) {
    await list.first().press('Enter')
    await page.locator('#box button').press('Enter')
    await ready(page)
    await expect(list).toHaveCount(n)
  }
  await expect(headline).toHaveText('No local change stands out from compression')
  await expect(page.locator('#summary p')).toContainText('99.')
})

test('say what differs in the whole scan and list only the changed place', async ({ page }) => {
  const [width, height] = [480, 320]
  const data = new Uint8Array(width * height * 3).fill(246)
  const box = (left: number, top: number, wide: number, tall: number) => {
    for (let y = top; y < top + tall; y++)
      data.fill(40, 3 * (y * width + left), 3 * (y * width + left + wide))
  }
  // Lines of words with different lengths.
  for (let y = 24, i = 0; y < 290; y += 22)
    for (let x = 24; x < 400; x += 50 + ((7 * i) % 23), i++) box(x, y, 18 + ((11 * i) % 25), 9)
  const raw = { width, height, channels: 3 as const }
  const before = await sharp(data, { raw }).png().toBuffer()
  box(432, 200, 30, 30)
  const after = await sharp(data, { raw })
    .linear([0.75, 0.72, 0.6], [12, 12, 12])
    .jpeg({ quality: 85 })
    .toBuffer()
  await page.goto('/compare/')
  await page.locator('#files').setInputFiles([
    { name: 'first.png', mimeType: 'image/png', buffer: before },
    { name: 'second.jpg', mimeType: 'image/jpeg', buffer: after },
  ])
  await ready(page)
  await expect(page.locator('#summary p').first()).toHaveText(
    'After is darker and warmer in color than Before, and it has less contrast. The places leave this out.',
  )
  await expect(page.locator('#summary strong')).toHaveText('1 likely change')
  await expect(page.locator('#places button')).toHaveText([/X 432, Y 200/])
})

test('explain unrelated pictures and different sizes without losing the original error', async ({
  page,
}) => {
  await page.goto('/compare/')
  await page.locator('#files').setInputFiles([`${samples}/before.png`, `${samples}/screenshot.png`])
  await expect(page.locator('#message')).toContainText('do not seem to show the same thing', {
    timeout: 20000,
  })
  await page.getByText('Error details').click()
  await expect(page.locator('#original')).toContainText('Cannot align these images (no)')
  await page.locator('#without').press('Enter')
  await expect(page.locator('#message')).toContainText('different sizes')
  await expect(page.locator('#without')).toBeHidden()
})

test('the outline covers the selected pixels of an enlarged image', async ({ page }) => {
  await page.goto('/view/')
  await page.locator('#files').setInputFiles('tests/fixtures/exr/rgb.exr')
  await ready(page)
  const frame = page.locator('.frame').first()
  const bounds = await frame.boundingBox()
  expect(bounds).toBeTruthy()
  expect(await frame.locator('.mark').boundingBox()).toEqual(bounds)
  await page.locator('#width').fill('1')
  await page.locator('#width').press('Enter')
  await ready(page)
  const mark = await frame.locator('.mark').boundingBox()
  expect(mark?.width).toBeCloseTo((bounds?.width ?? 0) / 2, 0)
  expect(mark?.x).toBe(bounds?.x)
})

for (const tool of ['view', 'compare', 'copies']) {
  test(`${tool} reports a second drop during a slow request`, async ({ page }) => {
    await page.goto(`/${tool}/`)
    await page.route('**/demo-data/app/**', () => {})
    await page.locator('#sample').press('Enter')
    await page.locator(tool === 'copies' ? '#query' : '#drop').evaluate((area) => {
      const data = new DataTransfer()
      data.items.add(new File(['{}'], 'second.json'))
      area.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true }))
    })
    await expect(page.locator('#progress')).toContainText('Drop again')
    await page.locator('#stop').press('Enter')
    await expect(page.locator('#progress')).not.toContainText('Drop again')
  })
}
