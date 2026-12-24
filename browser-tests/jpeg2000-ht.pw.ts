import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { emptyLayer } from '../tests/helpers/jpeg2000-empty-layer.ts'
import { loadBundles } from './load-bundles.ts'

declare const browserImages: typeof import('../src/browser.ts')
declare const jp2: typeof import('../src/codec-entries/jpeg2000.ts')

test('decodes a crop across four HTJ2K tiles', async ({ page }) => {
  await loadBundles(page, { browserImages: 'src/browser.ts', jp2: 'src/codec-entries/jpeg2000.ts' })
  const result = await page.evaluate(
    async (bytes) => {
      const images = browserImages.createImageLibrary([jp2.jpeg2000Codec])
      const image = await images.open(Uint8Array.from(bytes))
      const crop = await image.crop({ x: 23, y: 23, width: 2, height: 2 }).toRaw()
      return [...crop.data]
    },
    [...(await readFile('tests/fixtures/htj2k/tiles.jhc'))],
  )
  const source = Uint8Array.from(
    { length: 37 * 35 * 3 },
    (_, i) => 17 * i + 53 * Math.floor(i / 111) + Math.floor((i * i) / 173),
  )
  const p = (23 * 37 + 23) * 3
  expect(result).toEqual([...source.slice(p, p + 6), ...source.slice(p + 111, p + 117)])
})

test('reduces an HTJ2K image with an odd origin', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts' })
  const result = await page.evaluate(
    async (bytes) => {
      const decoder = jp2.createJpeg2000CodestreamDecoder(Uint8Array.from(bytes))
      const output: number[] = []
      for await (const block of decoder.decode({ scaleDenominator: 2 })) output.push(...block.data)
      return output
    },
    [...(await readFile('tests/fixtures/htj2k/offset.jhc'))],
  )
  expect(result).toEqual([25, 32, 52, 59])
})

test('reads an HT stream with profile 3', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts' })
  const input = await readFile('tests/fixtures/htj2k/tiny.jhc')
  input.writeUInt16BE(0x4003, 6)
  const result = await page.evaluate(
    async (bytes) => {
      const decoder = jp2.createJpeg2000CodestreamDecoder(Uint8Array.from(bytes))
      const output: number[] = []
      for await (const block of decoder.decode()) output.push(...block.data)
      return output
    },
    [...input],
  )
  expect(result).toEqual([1, 2, 3, 4])
})

test('stops HTJ2K output between tile rows', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts' })
  const result = await page.evaluate(
    async (bytes) => {
      const decoder = jp2.createJpeg2000CodestreamDecoder(Uint8Array.from(bytes))
      const control = new AbortController()
      let count = 0
      try {
        for await (const _block of decoder.decode({ signal: control.signal })) {
          count++
          control.abort()
        }
      } catch (error) {
        if (error === control.signal.reason) return count
        throw error
      }
      return -1
    },
    [...(await readFile('tests/fixtures/htj2k/tiles.jhc'))],
  )
  expect(result).toBe(1)
})

test('reads empty packets and later MQ passes without extra bytes', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts' })
  for (const file of ['empty.j2k', 'layers.j2k']) {
    const result = await page.evaluate(
      async (bytes) => {
        const decoder = jp2.createJpeg2000CodestreamDecoder(Uint8Array.from(bytes))
        const output: number[] = []
        for await (const block of decoder.decode()) output.push(...block.data)
        return output
      },
      [...(await readFile(`tests/fixtures/htj2k/${file}`))],
    )
    const expected =
      file === 'empty.j2k'
        ? new Uint8Array(128 * 128).fill(128)
        : Uint8Array.from({ length: 48 * 48 }, (_, i) => 17 * i + Math.floor((i * i) / 7))
    expect(result).toEqual([...expected])
  }
})

test('opens an HTJ2K view without reading the stream for each level', async ({ page }) => {
  await loadBundles(page, { browserImages: 'src/browser.ts' })
  const reads = await page.evaluate(
    async (input) => {
      const bytes = Uint8Array.from(input)
      let count = 0
      const source = {
        size: bytes.length,
        async read(offset: number, length: number) {
          if (length === bytes.length) count++
          return bytes.subarray(offset, offset + length)
        },
      }
      const view = await browserImages.openView(source, { maxEdge: 64 })
      await view.close()
      return count
    },
    [...(await readFile('tests/fixtures/htj2k/tiles.jhc'))],
  )
  expect(reads).toBeLessThanOrEqual(2)
})

declare const limits: typeof import('../src/limits.ts')

test('keeps HTJ2K packet data across reads from one buffer', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts', limits: 'src/limits.ts' })
  const pixels = await page.evaluate(
    async (input) => {
      const scratch = new Uint8Array(input.length)
      const source = {
        size: input.length,
        async read(offset: number, length: number) {
          scratch.fill(0)
          scratch.set(input.slice(offset, offset + length))
          return scratch.subarray(0, length)
        },
      }
      const decoder = await jp2.jpeg2000Codec.createDecoder?.(source, limits.defaultImageLimits)
      if (!decoder) throw new Error('Missing JPEG 2000 decoder')
      await source.read(0, 12)
      const output: number[] = []
      for await (const block of decoder.decode()) output.push(...block.data)
      return output
    },
    [...(await readFile('tests/fixtures/htj2k/tiny.jhc'))],
  )
  expect(pixels).toEqual([1, 2, 3, 4])
})

test('reads a second block after an empty JPEG 2000 packet', async ({ page }) => {
  await loadBundles(page, { jp2: 'src/codec-entries/jpeg2000.ts' })
  const result = await page.evaluate(
    async (bytes) => {
      const decoder = jp2.createJpeg2000CodestreamDecoder(Uint8Array.from(bytes))
      const output: number[] = []
      for await (const block of decoder.decode()) output.push(...block.data)
      return output
    },
    [...emptyLayer(true)],
  )
  let seed = 4
  const block = Array.from({ length: 17 * 16 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 64 + (seed >>> 25)
  })
  expect(result).toEqual([...block, ...block])
})
