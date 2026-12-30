import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const webpApi: typeof import('../src/browser.ts') &
  typeof import('../src/codec-entries/webp.ts')

test.beforeEach(async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `export * from './src/browser.ts'
                 export * from './src/codec-entries/webp.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'webpApi',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing WebP browser bundle')
  await page.addScriptTag({ content })
})

test('lossless WebP preserves hidden RGB at default and maximum effort', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const images = webpApi.createImageLibrary([webpApi.webpCodec])
    const width = 257
    const height = 97
    const pixels = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      const x = i % width
      const y = Math.floor(i / width)
      pixels.set([x, y, x * 17 + y * 31, (x + y) % 5 ? 255 : 0], i * 4)
    }
    const image = images.fromRaw(pixels, { width, height, format: 'rgba8' })
    const results = []
    for (const effort of [4, 6]) {
      const bytes = await image.webp({ lossless: true, effort }).toUint8Array()
      const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
      results.push(
        raw.data.length === pixels.length && pixels.every((byte, i) => raw.data[i] === byte),
      )
    }
    return results
  })
  expect(results).toEqual([true, true])
})

test('lossless WebP restores an odd page after trying local copies', async ({ page }) => {
  const equal = await page.evaluate(async () => {
    const images = webpApi.createImageLibrary([webpApi.webpCodec])
    const width = 391
    const height = 319
    const pixels = new Uint8Array(width * height * 4).fill(255)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (x > 112 && x < 337) continue
        pixels.set([x + y, y * 3, x * 7, 255], (y * width + x) * 4)
      }
    }
    const image = images.fromRaw(pixels, { width, height, format: 'rgba8' })
    const bytes = await image.webp({ lossless: true, effort: 6 }).toUint8Array()
    const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
    return pixels.length === raw.data.length && pixels.every((byte, i) => raw.data[i] === byte)
  })
  expect(equal).toBe(true)
})

test('lossless WebP preserves alpha when restoring a shaded icon', async ({ page }) => {
  const equal = await page.evaluate(async () => {
    const images = webpApi.createImageLibrary([webpApi.webpCodec])
    const width = 193
    const height = 127
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < 40; x++) {
        pixels.set([x, y, x + y, (x * y) & 255], (y * width + x) * 4)
      }
    }
    const image = images.fromRaw(pixels, { width, height, format: 'rgba8' })
    const bytes = await image.webp({ lossless: true, effort: 6 }).toUint8Array()
    const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
    return pixels.every((v, i) => raw.data[i] === v)
  })
  expect(equal).toBe(true)
})

test('the browser can decode a single flat lossy WebP block', async ({ page }) => {
  const size = await page.evaluate(async () => {
    const images = webpApi.createImageLibrary([webpApi.webpCodec])
    const image = images.fromRaw(Uint8Array.of(123, 123, 123), {
      width: 1,
      height: 1,
      format: 'rgb8',
    })
    const bitmap = await createImageBitmap(await image.webp({ quality: 80 }).toBlob())
    const size = [bitmap.width, bitmap.height]
    bitmap.close()
    return size
  })
  expect(size).toEqual([1, 1])
})
