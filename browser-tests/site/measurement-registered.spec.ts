import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { readZip } from '../../docs-astro/src/scripts/measurements/archive.ts'
import { examplePair } from '../../examples/registered-measurements/sample.ts'

const href = '/scientific/registered/'
const asset = (file: string) => resolve('benchmark/.tmp/docs-site/measurements/v1', file)
const control = (page: Page, id: string) => page.locator(`#rm-${id}`)

function acquisition(changed = false) {
  const files = examplePair()
  if (changed) new DataView(files.ipr.buffer).setFloat32(64, 2.25, true)
  const roles: [string, Uint8Array][] = [
    ['map.spd', files.spd],
    ['map.spc', files.spc],
    ['image.gsf', files.image],
    ['field.ipr', files.ipr],
  ]
  return roles.map(([name, buffer]) => {
    return { name, buffer: Buffer.from(buffer), mimeType: 'application/octet-stream' }
  })
}

test('@smoke count native pixels across a reflection, refit and reopen the stitched particle', async ({
  page,
  context,
}) => {
  await page.goto(href, { waitUntil: 'networkidle' })
  const c = (id: string) => control(page, id)
  await expect(c('total-A')).toHaveText('704')
  await expect(c('total-B')).toHaveText('44')
  await expect(c('indices')).toContainText('(2,1) (3,1) (2,2) (3,2)')
  const requests: string[] = []
  context.on('request', (request) => {
    if (/^https?:/u.test(request.url())) requests.push(request.url())
  })
  await context.setOffline(true)
  await c('tab-alignment').click()
  await expect(c('evidence')).toContainText('1 held out · RMS 0 px')
  await c('bad').click()
  await expect(c('total-A')).toHaveText('453')
  await expect(c('evidence')).toContainText('1 held out · RMS 1.3125 px')
  await c('fit-reset').click()
  await expect(c('total-A')).toHaveText('704')
  await c('test').click()
  await expect(c('sensitivity')).toContainText('Removed (')
  await c('tab-patches').click()
  await c('tiles').click()
  await expect(c('seam')).toContainText(
    '(20, 20) in base pixels touches 4 patches. Core owner · 15',
  )
  await expect(c('stitch')).toContainText('2000 of 2000 covered · core. 0 differing pixels')
  await c('particle').click()
  await expect(c('width')).toHaveValue('20')
  await expect(c('total-B')).toHaveText('44')
  await c('verify').click()
  await expect(page.locator('#mv-pair-total')).toContainText('748 counts · 4 native centers')
  await page.locator('#mv-replay').click()
  await expect(page.locator('#mv-subset')).toHaveText('Verified')
  await c('source').selectOption('C')
  await expect(c('status')).toHaveText('MISSING_ALIGNMENT')
  await expect(c('count')).toHaveText('—')
  await expect(c('save')).toBeDisabled()
  await expect(page.locator('#measurement-verifier')).toBeHidden()
  await c('source').selectOption('partial')
  await expect(c('status')).toHaveText('MISSING_SPATIAL_COUNTS')
  await expect(c('trace-label')).toContainText('70,261 counts')
  expect(requests).toEqual([])
  expect(await page.pageErrors()).toEqual([])
})

test('open the four original files, refuse changed calibration, cancel and recover offline', async ({
  page,
  context,
}) => {
  const c = (id: string) => control(page, id)
  const files = readZip(await readFile(asset('registered-example.zip')))
  const request = files.get('A/request.json')
  if (!request) throw new Error('Missing request')
  const json = { name: 'request.json', buffer: Buffer.from(request), mimeType: 'application/json' }
  await page.goto(href, { waitUntil: 'networkidle' })
  await expect(c('save')).toBeEnabled()
  await context.setOffline(true)
  const requests: string[] = []
  context.on('request', (r) => {
    if (/^https?:/u.test(r.url())) requests.push(r.url())
  })
  await c('files').setInputFiles(acquisition(true))
  await expect(c('status')).toHaveText('MISSING_ALIGNMENT')
  await c('request-file').setInputFiles(json)
  await expect(c('alert')).toContainText('PAIR_MISMATCH')
  await c('files').setInputFiles(acquisition())
  await expect(c('status')).toHaveText('MISSING_ALIGNMENT')
  await c('request-file').setInputFiles(json)
  await expect(c('total-A')).toHaveText('704')
  await page.evaluate(() => {
    document.getElementById('rm-save')?.click()
    document.getElementById('rm-cancel')?.click()
  })
  await expect(c('status')).toHaveText('Cancelled')
  await c('retry').click()
  await expect(c('save')).toBeEnabled()
  await c('tab-alignment').click()
  await page.getByLabel('Role of pair 2').selectOption('disabled')
  await expect(c('evidence')).toContainText('Minimal fit')
  await c('request-file').setInputFiles(asset('registered-result.zip'))
  await expect(c('evidence')).toContainText('4 fit pairs')
  await c('verify').click()
  await expect(page.locator('#mv-integrity')).toHaveText('Verified')
  await page.locator('#mv-original-input').setInputFiles(acquisition(true))
  await expect(page.locator('#mv-message')).toContainText('EDAX image-parameters identity mismatch')
  await page.locator('#mv-original-input').setInputFiles(acquisition())
  await expect(page.locator('#mv-original')).toHaveText('Verified')
  expect(requests).toEqual([])
  expect(await page.pageErrors()).toEqual([])
})

test('draw under zoom at phone width and distinguish bin, stored and shifted spectra', async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing site URL')
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 832 },
    deviceScaleFactor: 2,
  })
  try {
    const c = (id: string) => control(page, id)
    await page.goto(href)
    await expect(c('total-B')).toHaveText('44')
    await c('source').selectOption('B')
    await expect(c('total-A')).toHaveText('708')
    await expect(c('x')).toHaveValue('1')
    await c('source').selectOption('raw')
    await expect(c('unit')).toBeDisabled()
    await expect(c('unit')).toHaveValue('bin')
    await expect(c('total-A')).toHaveText('704')
    await c('zoom').selectOption('1.5')
    await c('image').scrollIntoViewIfNeeded()
    const box = await c('image').boundingBox()
    if (!box) throw new Error('Missing image')
    const scale = Math.min((box.width - 52) / 10, (box.height - 32) / 8)
    const move = (x: number, y: number) =>
      page.mouse.move(
        box.x + box.width / 2 + (x - 5) * scale,
        box.y + box.height / 2 + (y - 4) * scale,
      )
    await move(2, 2)
    await page.mouse.down()
    await move(4, 6)
    await page.mouse.up()
    await expect(c('width')).toHaveValue('2')
    await expect(c('total-A')).toHaveText('362')
    await expect(c('total-B')).toHaveText('23')
    await c('image').press('ArrowLeft')
    await expect(c('image-position')).toContainText('um')
    await expect(c('detector-position')).toContainText('µm')
    await c('shape').selectOption('polygon')
    await c('vertices').fill('2,2\n6,2\n6,6\n2,6')
    await expect(c('total-A')).toHaveText('704')
    await c('A-to').fill('1')
    await expect(c('total-A')).toHaveText('748')
    await c('source').selectOption('aggregate')
    await expect(c('trace-title')).toContainText('Stored spectrum')
    await expect(c('count')).toHaveText('—')
    await expect(c('save')).toBeDisabled()
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await page.pageErrors()).toEqual([])
  } finally {
    await page.close()
  }
})

test('inspect the edge mask, choose another channel and compare identity at native spacing', async ({
  page,
}) => {
  const c = (id: string) => control(page, id)
  await page.goto(`${href}#patches`)
  await expect(c('patch-info')).toContainText('196 of 256 valid')
  await c('channel').selectOption('1')
  await c('predict').selectOption('identity')
  await c('size').fill('20')
  await c('overlap').fill('6')
  await expect(c('stitch')).toContainText('mean. 0 differing pixels')
  await c('show').selectOption('error')
  await c('spacing').fill('1.5')
  await expect(c('stitch')).toContainText('Direct error view requires native spacing')
  await expect(c('patch-info')).toContainText('bilinear')
  await c('halo').fill('10')
  await expect(c('alert')).toBeVisible()
  await expect(c('save')).toBeDisabled()
  await c('halo').fill('2')
  await c('run').click()
  await expect(c('save')).toBeEnabled()
  expect(await page.pageErrors()).toEqual([])
})
