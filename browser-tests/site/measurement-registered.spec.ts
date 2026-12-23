import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { readZip } from '../../docs-astro/src/scripts/measurements/archive.ts'
import {
  detectorWindows,
  examplePair,
  particle,
} from '../../examples/registered-measurements/sample.ts'
import { parseRegisteredRequest } from '../../src/analysis/registered/request.ts'
import { encodeGsf } from '../../src/scientific/readers/gsf.ts'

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
  await expect(c('image-position')).toContainText('5 µm, 4.5 µm')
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
  await c('info').locator('summary').click()
  await c('limit').selectOption('1500000000')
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
  await expect(c('costs')).toContainText('Identity limit per pass · 1,500,000,000 bytes')
  const locked = await page.evaluate(() => {
    document.getElementById('rm-save')?.click()
    const disabled = document.querySelector<HTMLInputElement>('#rm-embed')?.disabled
    document.getElementById('rm-cancel')?.click()
    return disabled
  })
  expect(locked).toBe(true)
  await expect(c('embed')).toBeEnabled()
  await expect(c('status')).toHaveText('Cancelled')
  await c('retry').click()
  await expect(c('save')).toBeEnabled()
  await c('tab-alignment').click()
  await page.getByLabel('Role of pair 2').selectOption('disabled')
  await expect(c('evidence')).toContainText('Minimal fit')
  await c('request-file').setInputFiles(asset('registered-result.zip'))
  await expect(c('evidence')).toContainText('4 fit pairs')
  await expect(c('costs')).toContainText('Identity limit per pass · 536,870,912 bytes')
  await c('verify').click()
  await expect(page.locator('#mv-integrity')).toHaveText('Verified')
  await page.locator('#mv-original-input').setInputFiles(acquisition(true))
  await expect(page.locator('#mv-message')).toContainText('EDAX image-parameters identity mismatch')
  await page.locator('#mv-original-input').setInputFiles(acquisition())
  await expect(page.locator('#mv-original')).toHaveText('Verified')
  expect(requests).toEqual([])
  expect(await page.pageErrors()).toEqual([])
})

test('preserve unedited physical boundaries through window and region edits', async ({ page }) => {
  const c = (id: string) => control(page, id)
  const files = acquisition()
  const image = files.find((file) => file.name === 'image.gsf')
  if (!image) throw new Error('Missing GSF')
  image.buffer = Buffer.from(
    encodeGsf({
      width: 10,
      height: 8,
      values: new Float32Array(80),
      xReal: 8.5e-6,
      yReal: 8e-7,
      xyUnit: 'm',
    }),
  )
  await page.goto(href)
  await expect(c('save')).toBeEnabled()
  await c('files').setInputFiles(files)
  await expect(c('status')).toHaveText('MISSING_ALIGNMENT')
  await expect(c('details')).toContainText('first center 5e-8, step 1e-7 m')
  // Rounding the left edge through image pixels can give 2.5500000000000006e-6,
  // excluding two detector centers that are exactly on the edge.
  const roi = {
    ...particle,
    name: 'Edge',
    geometry: { kind: 'rectangle', x: 2.55e-6, y: 2e-7, width: 3.8e-6, height: 4e-7 },
  }
  const request = {
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset: 'surface',
    detectorDataset: 'map',
    alignment: {
      kind: 'supplied',
      pairId: await c('pair').inputValue(),
      direction: 'image-to-detector',
      matrix: [-0.5, 0, 5, 0, 0.5, 1e-9],
      reference: 'Known calibration',
    },
    recipe: { roi, windows: detectorWindows },
  }
  await c('request-file').setInputFiles({
    name: 'request.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(request)),
  })
  await expect(c('total-A')).toHaveText('1,026')
  await expect(c('matrix')).toContainText('0.5, 1e-9]')
  await expect(c('image-position')).toContainText('3.825 µm, 0.4 µm')
  await c('image').focus()
  await expect(c('image')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(c('image-position')).toContainText('4.675 µm, 0.45 µm')
  await c('A-to').fill('1.5')
  await expect(c('total-A')).toHaveText('1,089')
  await expect(c('count')).toHaveText('6')
  const pending = page.waitForEvent('download')
  await c('request').click()
  const exported: unknown = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(exported).toMatchObject({ recipe: { roi } })
  await c('height').fill('4.1')
  await expect(c('total-A')).toHaveText('1,089')
  await expect(c('count')).toHaveText('6')
  await c('x').fill('4')
  await expect(c('total-A')).toHaveText('704')
  await expect(c('count')).toHaveText('4')

  const points = [
    { x: 2.55e-6, y: 2e-7 },
    { x: 6.35e-6, y: 2e-7 },
    { x: 6.35e-6, y: 6e-7 },
    { x: 2.55e-6, y: 6e-7 },
  ]
  const polygon = { ...roi, geometry: { kind: 'polygon', points } }
  await c('request-file').setInputFiles({
    name: 'polygon.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({ ...request, recipe: { ...request.recipe, roi: polygon } }),
    ),
  })
  await expect(c('count')).toHaveText('6')
  const vertices = (await c('vertices').inputValue()).split('\n')
  // Shift just the top-right vertex. The opposite edge passes through two centers.
  vertices[1] = '7.5, 2'
  await c('vertices').fill(vertices.join('\n'))
  await expect(c('total-A')).toHaveText('1,026')
  await expect(c('count')).toHaveText('6')
  await c('shape').selectOption('rectangle')
  await c('shape').selectOption('polygon')
  await expect(c('vertices')).toHaveValue(vertices.join('\n'))
  await expect(c('total-A')).toHaveText('1,026')
})

test('assign a fractional seam once and clip the selected particle to the requested area', async ({
  page,
}) => {
  const c = (id: string) => control(page, id)
  await page.goto(`${href}#patches`)
  await expect(c('patch-info')).toContainText('196 of 256 valid')
  await c('spacing').fill('1.1')
  await expect(c('seam')).toContainText(
    '(19.8, 19.8) in base pixels touches 4 patches. Core owner · 15.',
  )
  const pending = page.waitForEvent('download')
  await c('request').click()
  const request = parseRegisteredRequest(
    JSON.parse(await readFile(await (await pending).path(), 'utf8')),
  )
  const patches = {
    ...request.patches,
    extent: { x: 0, y: 0, width: 25, height: 25 },
    spacing: { x: 7, y: 7, unit: 'pixel' },
    threshold: 0,
  }
  await c('request-file').setInputFiles({
    name: 'clipped.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...request, patches })),
  })
  await expect(c('stitch')).toContainText('16 of 16 covered')
  await c('particle').click()
  await expect(c('width')).toHaveValue('25')
  await expect(c('height')).toHaveValue('25')
  await expect(c('indices')).toContainText('(3,0) (4,0) (3,1) (4,1)')
  await expect(c('total-A')).toHaveText('344')
  await expect(c('total-B')).toHaveText('28')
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
    await expect(c('image-position')).toContainText('µm')
    await expect(c('detector-position')).toContainText('µm')
    await c('zoom').selectOption('3')
    await c('pan').click()
    await expect(c('image')).toHaveCSS('touch-action', 'auto')
    const viewport = page.locator('.rm-viewport').first()
    await viewport.scrollIntoViewIfNeeded()
    const rect = await viewport.boundingBox()
    if (!rect) throw new Error('Missing image viewport')
    await page.mouse.move(rect.x + rect.width * 0.75, rect.y + rect.height * 0.75)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width * 0.25, rect.y + rect.height * 0.25)
    await page.mouse.up()
    expect(await viewport.evaluate((v) => v.scrollLeft > 0 && v.scrollTop > 0)).toBe(true)
    await expect(c('width')).toHaveValue('2')
    await c('pan').click()
    await viewport.scrollIntoViewIfNeeded()
    const area = await viewport.boundingBox()
    if (!area) throw new Error('Missing panned viewport')
    const clientX = Math.floor(area.x + area.width * 0.96)
    const clientY = Math.floor(area.y + area.height / 2)
    await page.mouse.move(clientX, clientY)
    await c('image').focus()
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
    await expect(c('image-position')).toContainText('(9.5,')
    expect(await viewport.evaluate((v) => v.scrollLeft > v.clientWidth)).toBe(true)
    // WebKit can replay a stationary pointer after revealing the keyboard cursor.
    await c('image').dispatchEvent('pointermove', { isPrimary: true, clientX, clientY })
    await page.keyboard.press('ArrowLeft')
    await expect(c('image-position')).toContainText('(8.5,')
    await page.mouse.move(clientX - 30, clientY)
    await expect(c('image-position')).not.toContainText('(8.5,')
    await expect(c('total-A')).toHaveText('362')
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
  // A wide halo on the tiny GSF control makes the optional patch samples
  // exceed 16 MiB. Counts and the 10 × 8 stitch still fit comfortably.
  await c('source').selectOption('A')
  await expect(c('stitch')).toContainText('80 of 80 covered')
  await c('size').fill('132')
  await c('overlap').fill('1')
  await c('halo').fill('65')
  await c('run').click()
  await expect(c('subset-note')).toBeVisible()
  await expect(c('embed')).toBeDisabled()
  await expect(c('embed')).not.toBeChecked()
  await expect(c('patch-pair')).toBeHidden()
  await expect(c('stitch')).toContainText('80 of 80 covered')
  await expect(c('total-A')).toHaveText('704')
  await expect(c('save')).toBeEnabled()
  expect(await page.pageErrors()).toEqual([])
})
