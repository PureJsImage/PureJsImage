import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { makeDng, opcode } from '../tests/support/dng.ts'
import { loadBundles } from './load-bundles.ts'

declare const inspectDng: typeof import('../src/inspect/index.ts')
declare const convertDng: typeof import('../src/convert/index.ts')

test('reads and develops a DNG from a Blob', async ({ page }) => {
  await loadBundles(page, {
    inspectDng: 'src/inspect/index.ts',
    convertDng: 'src/convert/index.ts',
  })
  const result = await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)])
      const p = await inspectDng.readPoint(file, { x: 2, y: 1 })
      const picture = await convertDng.convert(file, { format: 'png' })
      return [p.value, picture.width, picture.height]
    },
    Array.from(readFileSync('tests/fixtures/dng/sensor.dng')),
  )
  expect(result).toEqual([1194, 8, 6])
})

test('uses the DNG crop for regions even with a larger preview', async ({ page }) => {
  await loadBundles(page, { inspectDng: 'src/inspect/index.ts' })
  const dng = makeDng({
    preview: await sharp({ create: { width: 8, height: 6, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer(),
    extra: [[50720, 3, [4, 3]]],
  })
  const reader = await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)])
      const region = { x: 1, y: 1, width: 3, height: 2 }
      return (await inspectDng.preview(file, { region })).reader
    },
    [...dng],
  )
  expect(reader).toBe('purejsimage/codecs/dng-raw')
})

test('corrects dark corners in a DNG', async ({ page }) => {
  await loadBundles(page, { convertDng: 'src/convert/index.ts' })
  const lens = new Uint8Array(56)
  const view = new DataView(lens.buffer)
  view.setFloat64(0, 1)
  view.setFloat64(40, 0.5)
  view.setFloat64(48, 0.5)
  const input = makeDng({
    linear: 1,
    width: 5,
    height: 5,
    bits: 8,
    pixels: new Uint8Array(25).fill(64),
    extra: [[51022, 7, opcode(3, lens)]],
  })
  const result = await page.evaluate(
    async (bytes) =>
      Array.from((await convertDng.convert(Uint8Array.from(bytes), { format: 'png' })).bytes),
    [...input],
  )
  const rgb = await sharp(Buffer.from(result)).raw().toBuffer()
  // Corner gain is 1 + 8 / 12.5. The sRGB values round to 172 and 137.
  expect([rgb[0], rgb[36]]).toEqual([172, 137])
})

test('samples both phases of alternating DNG rows for exposure', async ({ page }) => {
  await loadBundles(page, { convertDng: 'src/convert/index.ts' })
  const data = Buffer.from(
    Uint8Array.from({ length: 32 * 32 * 3 }, (_, i) => (i % 96 < 48 ? 94 : 169)),
  )
  const preview = await sharp(data, { raw: { width: 32, height: 32, channels: 3 } })
    .jpeg()
    .toBuffer()
  const pixels = Uint8Array.from({ length: 256 * 256 }, (_, i) =>
    i % 256 < 128 === ((i >> 8) % 2 === 0) ? 8 : 32,
  )
  const file = makeDng({ linear: 1, width: 256, height: 256, bits: 8, pixels, preview })
  const tags = new DataView(file.buffer)
  tags.setUint32(534, 32, true)
  tags.setUint32(546, 32, true)
  const result = await page.evaluate(
    async (bytes) =>
      Array.from((await convertDng.convert(Uint8Array.from(bytes), { format: 'png' })).bytes),
    [...file],
  )
  const rgb = await sharp(Buffer.from(result)).raw().toBuffer()
  expect([rgb[0], rgb[384]]).toEqual([50, 99])
})

declare const sensorReader: typeof import('../src/scientific/readers/dng.ts')
test('stops between sensor bands of a compressed DNG strip', async ({ page }) => {
  await loadBundles(page, { sensorReader: 'src/scientific/readers/dng.ts' })
  const file = makeDng({
    height: 65,
    compression: 8,
    pixels: deflateSync(new Uint8Array(8 * 65 * 2)),
  })
  const cancelled = await page.evaluate(
    async (bytes) => {
      const data = Uint8Array.from(bytes)
      const source = {
        size: data.length,
        async read(offset: number, length: number) {
          return data.slice(offset, offset + length)
        },
      }
      const doc = await sensorReader.dngReader.open({ primary: { id: 'primary', source } })
      const plane = await doc.openDataset('raw')
      const control = new AbortController()
      try {
        for await (const block of plane.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          signal: control.signal,
        })) {
          if (block.y !== 0) return false
          control.abort()
        }
      } catch (error) {
        return error === control.signal.reason
      }
      return false
    },
    [...file],
  )
  expect(cancelled).toBe(true)
})
