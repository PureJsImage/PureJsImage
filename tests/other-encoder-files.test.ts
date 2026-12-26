import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { wasmAvifAccelerator } from '../src/accelerator-entries/wasm-avif-node.ts'
import { wasmWebpAccelerator } from '../src/accelerator-entries/wasm-webp-node.ts'
import type { ImageCodec } from '../src/codec.ts'
import { avifCodec } from '../src/codecs/avif.ts'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { createImageLibrary } from '../src/index.ts'

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'base64'))

const decode = async (codec: ImageCodec, input: Uint8Array) =>
  (await createImageLibrary([codec]).open(input)).toRaw({ format: 'rgba8' })

const sharpPixels = async (input: Uint8Array): Promise<Uint8Array> =>
  Uint8Array.from(await sharp(input).ensureAlpha().raw().toBuffer())

describe('files from other encoders', () => {
  // libwebp, 17x6: the frame filter level is 0 while segments carry their own levels.
  const unfilteredWebp = fromBase64(
    'UklGRjAAAABXRUJQVlA4ICQAAABwAgCdASoRAAYAPo00k0OkhgEAAAIxPSAAD2QAAP74p3dRoAA=',
  )

  it.each([
    ['TypeScript', webpCodec],
    ['WASM', wasmWebpAccelerator.accelerate(webpCodec)],
  ])('keeps the WebP loop filter off at frame level zero in %s', async (_, codec) => {
    const image = await decode(codec, unfilteredWebp)
    expect(image).toMatchObject({ width: 17, height: 6 })
    expect(Uint8Array.from(image.data)).toEqual(await sharpPixels(unfilteredWebp))
  })

  it.each([
    ['TypeScript', avifCodec],
    ['WASM', wasmAvifAccelerator.accelerate(avifCodec)],
  ])('decodes AVIF intra block copy in two tiles in %s', async (_, codec) => {
    const input = await readFile('test-fixtures/avif/two-tile-intra-block-copy-257x90.avif')
    const image = await decode(codec, input)
    expect(image).toMatchObject({ width: 257, height: 90 })
    expect(Buffer.compare(Uint8Array.from(image.data), await sharpPixels(input))).toBe(0)
  })

  it('reads the JPEG XL entropy state that libjxl writes when no samples follow', async () => {
    // libjxl, 258x1, one color. Pixels match jxl-oxide.
    const image = await decode(
      jpegxlCodec,
      fromBase64(
        '/woAAAKCnQgECAC8AAAAgAIgAAA4AFgAWEo4Qtztj6RaFCAFqzIgh4ARnkSAUaYIeHO8GGNkjMEcxuALLwMAMAEAA40hAAAwJAgAPgOQTgAAICAB',
      ),
    )
    expect(image).toMatchObject({ width: 258, height: 1 })
    expect([...image.data]).toEqual(Array.from({ length: 258 }, () => [19, 19, 19, 252]).flat())
  })

  it('clips JPEG XL patches that end in the padding of the last block', async () => {
    // libjxl, 39x7. Pixels match jxl-oxide.
    const image = await decode(
      jpegxlCodec,
      fromBase64(
        '/wowAEyAnQyUAw4IAMAAADgAWABYSiiiuuWrOBTOjTJPF8p+oUglvjBOp6DNIMZgG8AZjqoqALa1+SarUwAvUMAEiACQARKKqG5ZLwbXuS0+FE6WnvEoPhHBwYEBAABUqIwybvByrufLDx0W0zauM7TVtoUljI09chbgYgeBAxVgxhEcPzRs3I8ERubYgkFMpR9+UsB9vbrNqPQVFJkDwEl2zi4AkqRKEgA=',
      ),
    )
    const rows = Array.from({ length: image.height }, (_, y) =>
      Array.from({ length: image.width }, (_, x) =>
        (image.data[(y * image.width + x) * 4] ?? 0) < 128 ? '#' : '.',
      ).join(''),
    )
    expect(rows).toEqual([
      '.......................................',
      '....###.....................###........',
      '.###.#...................###.#.........',
      '.####.#..................####.#........',
      '..###.#...................###.#........',
      '.#...##..................#...##........',
      '...#.#...#.................#.#.........',
    ])
  })
})
