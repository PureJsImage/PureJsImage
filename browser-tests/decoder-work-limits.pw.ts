import { brotliCompressSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { layeredCodestream } from '../tests/helpers/jpegxl-layers.ts'

interface DecoderApi {
  readonly createImageLibrary: typeof import('../src/browser.ts').createImageLibrary
  readonly decodeBrotli: typeof import('../src/codecs/brotli.ts').decodeBrotli
  readonly jpegxlCodec: typeof import('../src/codec-entries/jpegxl.ts').jpegxlCodec
  readonly tiffCodec: typeof import('../src/codec-entries/tiff.ts').tiffCodec
}
declare const decoderApi: DecoderApi

const colorMapTiff = (): Uint8Array => {
  const entries = [
    [256, 3, 1, 2],
    [257, 3, 1, 1],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 3],
    [273, 4, 1, 1_670],
    [277, 3, 1, 1],
    [278, 3, 1, 1],
    [279, 4, 1, 2],
    [320, 3, 768, 134],
  ] as const
  const bytes = new Uint8Array(1_672)
  const view = new DataView(bytes.buffer)
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0, entries.length, 0])
  entries.forEach(([tag, type, count, value], index) => {
    const offset = 10 + index * 12
    view.setUint16(offset, tag, true)
    view.setUint16(offset + 2, type, true)
    view.setUint32(offset + 4, count, true)
    view.setUint32(offset + 8, value, true)
  })
  // The second color, stored as plain 8-bit values.
  ;[200, 100, 50].forEach((value, channel) => {
    view.setUint16(136 + channel * 512, value, true)
  })
  bytes[1_670] = 1
  return bytes
}

test('decodes small palettes and Brotli data and stops hostile JPEG XL files', async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `export { createImageLibrary } from './src/browser.ts'
        export { decodeBrotli } from './src/codecs/brotli.ts'
        export { jpegxlCodec } from './src/codec-entries/jpegxl.ts'
        export { tiffCodec } from './src/codec-entries/tiff.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'decoderApi',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing decoder bundle')
  await page.addScriptTag({ content })
  const plain = Array.from({ length: 4_000 }, (_, index) => 128 + (((index * index) >>> 3) & 63))
  const result = await page.evaluate(
    async ({ tiff, layers, compressed }) => {
      const images = decoderApi.createImageLibrary([decoderApi.tiffCodec, decoderApi.jpegxlCodec])
      const pixels = await (await images.open(Uint8Array.from(tiff))).toRaw()
      const failure = await images
        .open(Uint8Array.from(layers))
        .then((image) => image.toRaw())
        .then(
          () => 'decoded',
          (error: unknown) =>
            typeof error === 'object' && error !== null && 'code' in error ? error.code : error,
        )
      const unpacked = decoderApi.decodeBrotli(Uint8Array.from(compressed), {
        maxOutputBytes: 4_000,
      })
      return { pixels: [...pixels.data], failure, unpacked: [...unpacked] }
    },
    {
      tiff: [...colorMapTiff()],
      layers: [...layeredCodestream(60)],
      compressed: [...brotliCompressSync(Uint8Array.from(plain))],
    },
  )
  expect(result.pixels).toEqual([200, 100, 50, 0, 0, 0])
  expect(result.failure).toBe('LIMIT_EXCEEDED')
  expect(result.unpacked).toEqual(plain)
})
