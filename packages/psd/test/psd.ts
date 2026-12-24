import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { type TestContext, test } from 'node:test'
import { openPsd, psdToImage } from '@purejsimage/psd'
import { convert } from 'purejsimage'
import { makePsd } from '../../../tests/support/make-psd.ts'
import { pixelsOf, same, sha256 } from '../../shared/test/pixels.ts'

const fixtures = new URL('../../../tests/fixtures/', import.meta.url)
const file = (path: string) => new URL(path, fixtures).pathname
const masks = file('psd/mask-density-layervectormask.psd')
const groups = file('format-check/ordinary_normal.psd')

async function open(t: TestContext, ...args: Parameters<typeof openPsd>) {
  const psd = await openPsd(...args)
  t.after(() => psd.close())
  return psd
}

/** An option that TypeScript would refuse. */
const unknown = (options: object) => options

const color = (width: number, height: number, value: number) =>
  [0, 1, 2].map((id) => [id, new Uint8Array(width * height).fill(value)] as const)

test('the merged picture has the pixels that ImageMagick reads', async (t) => {
  const psd = await open(t, masks)
  assert.deepEqual([psd.width, psd.height, psd.layers.length], [32, 32, 5])
  const image = await psd.toImage()
  assert.deepEqual([image.width, image.height, image.mimeType], [32, 32, 'image/png'])
  // magick 'mask-density-layervectormask.psd[0]' -strip rgb:- | sha256sum
  assert.equal(
    sha256((await pixelsOf(image.bytes)).data),
    'f196f488c9befdde300fa6813951d061adba26df095ac1c77f725e6900a9c2b5',
  )
  same(image.bytes, (await convert(masks, { format: 'png' })).bytes)
  same((await psdToImage(masks)).bytes, image.bytes)
  const small = await psdToImage(masks, { width: 16, format: 'jpeg' })
  assert.deepEqual([small.width, small.height, small.mimeType], [16, 16, 'image/jpeg'])
})

test('layers have a name, a place and a group, and become a PNG with transparency', async (t) => {
  const psd = await open(t, groups)
  assert.deepEqual(
    psd.layers.map(({ layer, name, kind, groups, x, y, width, height, visible, hasPixels }) => [
      ...[layer, name, kind, groups, x, y, width, height, visible, hasPixels],
    ]),
    [
      [0, 'child', 'pixels', ['base'], 2, 2, 12, 6, true, true],
      [1, 'base', 'group', undefined, undefined, undefined, undefined, undefined, true, false],
      [2, 'clip', 'pixels', undefined, 8, 1, 7, 8, true, true],
    ],
  )
  const { data, components } = await pixelsOf((await psd.toImage(0)).bytes)
  assert.equal(components.length, 4)
  // magick 'ordinary_normal.psd[1]' -strip rgba:- | sha256sum
  assert.equal(sha256(data), '05d66740624d9537fdbb012e820a2cd5e70674815b9dc8052e7fbef9a2d839e4')
  const { notes } = await psd.toImage(2)
  assert.match(notes.join(), /drawn alone\. Not applied: the opacity of 50%, the clipping/)
  const flat = await psd.toImage(0, { format: 'jpeg' })
  assert.match(flat.notes.join(), /Transparent parts were filled with #ffffff/)
})

test('a drawing with many layers lists all of them', async (t) => {
  const layers = Array.from({ length: 95 }, (_, i) => ({
    name: `Layer ${i}`,
    left: i % 8,
    width: 1,
    height: 1,
    hidden: i === 90,
    channels: color(1, 1, i),
  }))
  const planes = [0, 1, 2].map(() => new Uint8Array(48))
  const psd = await open(t, makePsd({ width: 8, height: 6, planes, layers }))
  assert.equal(psd.layers.length, 95)
  assert(psd.layers.every(({ layer, name }, i) => layer === i && name === `Layer ${i}`))
  assert.equal(psd.layers[90]?.visible, false)
  assert.equal((await pixelsOf((await psd.toImage(94)).bytes)).data[0], 94)
})

test('a PSD without a merged picture says what it has', async (t) => {
  const psd = await open(t, file('psd/layer-name-emoji.psd'))
  assert.equal(psd.layers[0]?.name, '\u{1F47D}')
  await assert.rejects(
    psd.toImage(),
    /no merged picture\. .+"Maximize Compatibility" on.+"preview"/,
  )
  await assert.rejects(psdToImage(file('psd/layer-name-emoji.psd')), /no merged picture/)
  const preview = await psd.toImage('preview')
  assert.match(preview.notes.join(), /small preview/)
  assert.equal((await psd.toImage(0)).width, 4)
})

test('a File, a Blob and bytes give the same picture', async (t) => {
  const bytes = await readFile(masks)
  const expected = (await psdToImage(masks)).bytes
  for (const input of [bytes, new Blob([bytes]), new File([bytes], 'a.psd')])
    same((await (await open(t, input)).toImage()).bytes, expected)
  const big = await open(t, file('psd/32bit5x5.psb'))
  assert.equal(big.layers.length, 3)
  assert.equal((await big.toImage(2)).height, 3)
})

test('errors say what to do', async (t) => {
  const psd = await open(t, groups)
  for (const layer of [-1, 3, 0.5])
    await assert.rejects(psd.toImage(layer), {
      code: 'INVALID_INPUT',
      message: /has no layer .+Use a number from 0 to 2/,
    })
  await assert.rejects(
    psd.toImage(1),
    /Layer 1, "base", has no pixels of its own\. Its kind is group/,
  )
  await assert.rejects(psd.toImage('preview'), /There is no small preview/)
  await assert.rejects(psd.toImage(0, unknown({ dataset: 2 })), /Remove "dataset"/)
  await assert.rejects(openPsd('/nowhere/art.psd'), /There is no file at "\/nowhere\/art\.psd"/)
  await assert.rejects(openPsd(file('program-checks/colors.tif')), {
    code: 'UNSUPPORTED_FORMAT',
    message: 'This file is TIFF and not PSD. Use openTiff from @purejsimage/tiff.',
  })
  const whole = await readFile(masks)
  await assert.rejects(openPsd(whole.subarray(0, 20)), {
    name: 'ImageError',
    message: /incomplete/,
  })
  await assert.rejects(psdToImage(whole.subarray(0, whole.length - 200)), { name: 'ImageError' })
})

test('a signal and close() end the work', async (t) => {
  const reason = new Error('Enough')
  await assert.rejects(openPsd(masks, { signal: AbortSignal.abort(reason) }), reason)
  await assert.rejects(psdToImage(masks, { signal: AbortSignal.abort(reason) }), reason)
  const psd = await open(t, masks)
  await assert.rejects(psd.toImage(0, { signal: AbortSignal.abort(reason) }), reason)
  const running = psd.toImage()
  psd.close()
  await assert.rejects(running, /This PSD is closed\. Open it again/)
  await assert.rejects(psd.toImage(0), /This PSD is closed/)
})
