import sharp, { type Color } from 'sharp'
import { expect, it } from 'vitest'
import { allCodecs } from '../src/codec-entries/all.ts'
import { rectangle } from '../src/drawing.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary, type ImageOverlay } from '../src/index.ts'
import {
  blendMode,
  layers,
  pixelMask,
  rawOverlay,
  replaceChannel,
  roundedMask,
} from '../src/rgba.ts'

const images = createImageLibrary(allCodecs)
const flat = (width: number, height: number, background: Color) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer()
const base = sharp(new Uint8Array(24).fill(100), { raw: { width: 6, height: 4, channels: 1 } })
const grayPng = await base.clone().toColourspace('b-w').png().toBuffer()
const grayJpeg = await base.clone().toColourspace('b-w').jpeg({ quality: 100 }).toBuffer()
const red = await flat(2, 2, '#f00')
const placement = { left: 1, top: 1 }
const raw = (value: number) =>
  images.fromRaw(new Uint8Array(24).fill(value), { width: 6, height: 4, format: 'gray8' })

it('matches sharp for overlays on grayscale PNG and JPEG files', async () => {
  const overlays = [
    red,
    await flat(2, 2, { r: 255, g: 0, b: 0, alpha: 0.5 }),
    await flat(2, 2, { r: 0, g: 0, b: 0, alpha: 0 }),
    await sharp(new Uint8Array(4).fill(20), { raw: { width: 2, height: 2, channels: 1 } })
      .toColourspace('b-w')
      .png()
      .toBuffer(),
  ]
  for (const input of [grayPng, grayJpeg])
    for (const overlay of overlays) {
      const expected = await sharp(input)
        .composite([{ input: overlay, ...placement }])
        .removeAlpha()
        .raw()
        .toBuffer()
      const actual = await (await images.open(input)).composite(overlay, placement).toRaw()
      expect(actual.format).toBe('rgb8')
      // sharp drops the fraction of partly transparent pixels, and we round to the nearest level.
      const errors = Array.from(actual.data, (v, i) => Math.abs(v - Number(expected[i])))
      expect(Math.max(...errors)).toBeLessThanOrEqual(1)
    }
})

it('turns a grayscale canvas into RGB for every kind of overlay', async () => {
  const stamp = await (await images.open(red)).toRaw()
  const shape = rectangle({ x: 1, y: 1, width: 2, height: 2 }, '#ff0000')
  const stacks: ImageOverlay[][] = [
    [{ input: red, ...placement }],
    [{ input: rawOverlay(stamp), ...placement }],
    [{ input: shape }],
    [{ input: layers([{ input: stamp, ...placement }]) }],
  ]
  for (const stack of stacks) {
    const result = await raw(100).composite(stack).toRaw()
    expect(result.format).toBe('rgb8')
    expect([...result.data.subarray(18, 27)]).toEqual([100, 100, 100, 255, 0, 0, 255, 0, 0])
  }
  // Nothing visible still gives the same format, so it never depends on the overlay's pixels.
  const hidden = await raw(100).composite(red, { opacity: 0 }).toRaw()
  expect([hidden.format, ...new Set(hidden.data)]).toEqual(['rgb8', 100])
  const multiplied = await raw(100)
    .composite(red, { ...placement, blend: blendMode('multiply') })
    .toRaw()
  expect([...multiplied.data.subarray(21, 24)]).toEqual([100, 0, 0])
  const plane = await raw(7).toRaw()
  const joined = await raw(100).composite(replaceChannel('green', plane)).toRaw()
  expect([...joined.data.subarray(0, 3)]).toEqual([100, 7, 100])
  for (const mask of [pixelMask(plane), roundedMask({ radius: 1 }), replaceChannel('alpha', plane)])
    await expect(raw(100).composite(mask).toRaw()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
})

it('reports RGB before encoding and can return to grayscale afterwards', async () => {
  const drawn = (await images.open(grayPng)).composite(red, placement).png()
  expect(await drawn.metadata()).toMatchObject({ hasAlpha: false, colorSpace: 'rgb' })
  expect((await explainImage(drawn)).precision).toMatchObject({
    stages: expect.arrayContaining([
      expect.objectContaining({
        operation: 'composite',
        inputFormat: 'gray8',
        outputFormat: 'rgb8',
      }),
    ]),
  })
  const back = await (await images.open(grayPng)).composite(red, placement).grayscale().toRaw()
  expect([back.format, back.data[7]]).toEqual(['gray8', 54])
  const again = await (await images.open(grayPng)).grayscale().composite(red, placement).toRaw()
  expect(again.format).toBe('rgb8')
})

it('keeps color in animations made gray first', async () => {
  const frames = await sharp(new Uint8Array(6 * 8 * 3).fill(100).fill(120, 72), {
    raw: { width: 6, height: 8, channels: 3, pageHeight: 4 },
  })
    .gif({ delay: [50, 60] })
    .toBuffer()
  const output = await (await images.open(frames, { animated: true }))
    .grayscale()
    .composite(red, placement)
    .gif()
    .toUint8Array()
  for (const [frame, gray] of [100, 120].entries()) {
    const result = await (await images.open(output, { frame })).removeAlpha().toRaw()
    expect([...result.data.subarray(18, 24)]).toEqual([gray, gray, gray, 255, 0, 0])
  }
})
