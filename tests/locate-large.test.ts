import sharp from 'sharp'
import { expect, it } from 'vitest'
import { locate } from '../src/index.ts'
import { nodeFormats } from '../src/inspect/node-formats.ts'
import type { DisplayPolicy } from '../src/inspect/preview.ts'
import { closerView, outputBand, search } from '../src/locate/large.ts'

const width = 1416,
  height = 360
const raw = { raw: { width, height, channels: 1 } } as const

/** Soft spots of about six pixels. At a third of the size, not much is left of them. */
async function spots(seed: number) {
  let state = seed
  const data = Uint8Array.from({ length: (width / 6) * Math.ceil(height / 6) }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state >>> 24
  })
  return sharp(data, { raw: { width: width / 6, height: Math.ceil(height / 6), channels: 1 } })
    .resize(width, height, { fit: 'fill' })
    .extractChannel(0)
    .raw()
    .toBuffer()
}
const whole = await spots(1)
const cut = (pixels: Buffer, left: number, top: number, w: number, h: number) =>
  sharp(pixels, raw).extract({ left, top, width: w, height: h })

it('finds a small part of a large picture', async () => {
  // Mirrored, larger, brighter and compressed again.
  const part = await cut(whole, 900, 170, 100, 90)
    .flop()
    .resize(200, 180)
    .linear(0.6, 70)
    .jpeg({ quality: 75 })
    .toBuffer()
  const found = await locate(part, { in: await sharp(whole, raw).jpeg().toBuffer() })
  expect(found).toMatchObject({ answer: 'yes', kind: 'copy', mirrored: true })
  if (found.answer !== 'yes') return
  const [first, , last] = found.corners
  for (const [corner, x, y] of [
    [first, 1000, 170],
    [last, 900, 260],
  ] as const)
    expect(Math.hypot(Number(corner?.x) - x, Number(corner?.y) - y)).toBeLessThan(2)
})

it('names the smallest copy that it would have found', async () => {
  const other = await spots(2)
  const large = await sharp(whole, raw).png().toBuffer()
  const part = await cut(other, 300, 160, 200, 160).png().toBuffer()
  expect(await locate(part, { in: large })).toMatchObject({
    answer: 'no',
    reason: expect.stringContaining('smaller than 120 pixels could be missed'),
  })
})

it.each([420, 1110])('does not choose between two places with a copy at %i', async (left) => {
  const place = { left, top: 90, width: 104, height: 96 }
  const input = await cut(whole, 900, 170, 104, 96).png().toBuffer()
  const large = await sharp(whole, raw)
    .composite([{ input, ...place }])
    .png()
    .toBuffer()
  expect(await locate(input, { in: large })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringContaining('Several places'),
  })
})

it('reads tall pictures in bands without a seam', async () => {
  const w = 1040,
    h = 4500
  // A slope and a line every 500 rows show a band that is moved or has its own black and white.
  const pixels = Uint16Array.from({ length: w * h }, (_, i) => {
    const y = Math.floor(i / w)
    return y % 500 < 8 ? 9000 : 500 + y + (i % w)
  })
  const image = sharp(pixels, { raw: { width: w, height: h, channels: 1 } }).toColourspace('grey16')
  const input = await image
    .tiff({ compression: 'lzw', tile: true, tileWidth: 256, tileHeight: 256 })
    .toBuffer()
  const display = { method: 'percentile', min: 0, max: 10_200 } as unknown as DisplayPolicy
  const first = { width: 185, height: 800, data: new Uint8Array(), display }
  const view = await closerView(
    { ...first, originalWidth: w, originalHeight: h },
    { input, options: {} },
    nodeFormats,
  )
  expect(view).toMatchObject({ width: w, height: h })
  let worst = 0
  for (let i = 0; i < pixels.length; i++)
    worst = Math.max(worst, Math.abs(Number(view?.data[i]) - Number(pixels[i]) / 40))
  expect(worst).toBeLessThan(1.5)
})

it('keeps a thin part that has no corners at half its size', async () => {
  const view = { width, height: 60, data: new Uint8Array(whole.subarray(0, width * 60)) }
  const data = await cut(whole, 900, 0, 200, 60).extractChannel(0).raw().toBuffer()
  const found = await search({ width: 200, height: 60, data: new Uint8Array(data) }, view)
  expect(found?.answer).toBe('yes')
  if (found?.answer === 'yes') expect(found.toWhole(0, 0).x).toBeCloseTo(900, 0)
})

it('stops between tiles', async () => {
  const stop = new AbortController(),
    reason = new Error('No longer needed')
  const picture = { width, height, data: new Uint8Array(whole) }
  const running = search({ width: 200, height: 160, data: picture.data }, picture, stop.signal)
  stop.abort(reason)
  await expect(running).rejects.toBe(reason)
})

it('skips a final row that rounds away and keeps flipped bands together', () => {
  // A 4096 by 20481 scan leaves one row after twenty bands of 1024 rows.
  for (const flip of [false, true])
    expect(outputBand(20480, 20481, 20481, 10000, flip)).toBeUndefined()
  expect(outputBand(0, 5, 10, 5, true)).toEqual({ top: 3, height: 2 })
  expect(outputBand(5, 10, 10, 5, true)).toEqual({ top: 0, height: 3 })
})
