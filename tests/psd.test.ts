import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { openImage } from '../src/blocks/open-node.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { psdCodec } from '../src/codec-entries/psd.ts'
import { convert, createImageLibrary, defaultImageLimits, inspect } from '../src/index.ts'
import { reusedSource } from './hostile-source.ts'
import { decodeFixture } from './small-codec-helpers.ts'
import {
  bytes,
  type MadePsd,
  makePsd,
  type PsdCompression,
  u16,
  u32,
  unicode,
} from './support/make-psd.ts'

const width = 5
const height = 4
const count = width * height

/** Samples that change from pixel to pixel and from channel to channel. */
const samples = (channel: number): number[] =>
  Array.from({ length: count }, (_, i) => (i * 41 + channel * 67 + (i >> 2) * 13) & 255)

function plane(values: readonly number[], depth: number): Uint8Array {
  if (depth === 8) return Uint8Array.from(values)
  const view = new DataView(new ArrayBuffer((values.length * depth) / 8))
  values.forEach((value, i) => {
    if (depth === 16) view.setUint16(2 * i, value * 257)
    else view.setFloat32(4 * i, value / 255)
  })
  return new Uint8Array(view.buffer)
}

const made = (channels: number, options: Partial<MadePsd> = {}) =>
  makePsd({
    width,
    height,
    planes: Array.from({ length: channels }, (_, k) => plane(samples(k), options.depth ?? 8)),
    ...options,
  })

const pixelsOf = async (input: Uint8Array, request = {}) => decodeFixture(psdCodec, input, request)

const interleaved = (...channels: readonly (readonly number[])[]): number[] =>
  Array.from({ length: count }, (_, i) => channels.map((channel) => channel[i] ?? 0)).flat()

const toSrgb = (value: number): number =>
  value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055

/** Photoshop wrote the file. The second value tells whether the merged picture is a real one. */
const version = (merged: boolean): readonly [number, Uint8Array] => [
  1057,
  bytes(u32(1), merged ? 1 : 0, unicode('Adobe Photoshop'), unicode('Adobe Photoshop'), u32(1)),
]

describe('the merged picture of a PSD', () => {
  for (const big of [false, true])
    for (const depth of [8, 16, 32] as const)
      for (const compression of [0, 1, 2, 3] as const satisfies readonly PsdCompression[])
        it(`reads ${big ? 'PSB' : 'PSD'} with ${depth} bits and compression ${compression}`, async () => {
          const input = made(3, { big, depth, compression })
          const { decoder, pixels } = await pixelsOf(input)
          const wanted = interleaved(samples(0), samples(1), samples(2))
          expect(decoder.pixelFormat).toBe(depth === 8 ? 'rgb8' : 'rgb16')
          if (depth === 8) expect([...pixels]).toEqual(wanted)
          else {
            const view = new DataView(pixels.buffer)
            wanted.forEach((value, i) => {
              // 32-bit samples are light, and the output is sRGB.
              const expected = depth === 16 ? value * 257 : 65_535 * toSrgb(value / 255)
              expect(Math.abs(view.getUint16(2 * i) - expected)).toBeLessThanOrEqual(1)
            })
          }
          const part = await pixelsOf(input, { x: 1, y: 2, width: 3, height: 1 })
          const size = pixels.length / count
          expect(part.pixels).toEqual(pixels.slice(11 * size, 14 * size))
        })

  it('reads black and white, gray, duotone and indexed pictures', async () => {
    // A set bit is black.
    const bitmap = makePsd({
      mode: 'bitmap',
      depth: 1,
      width: 10,
      height: 2,
      planes: [Uint8Array.of(0b10110000, 0b01000000, 0b00000001, 0b10000000)],
    })
    const [b, w] = [0, 255]
    const expected = [b, w, b, b, w, w, w, w, w, b, w, w, w, w, w, w, w, b, b, w]
    expect([...(await pixelsOf(bitmap)).pixels]).toEqual(expected)
    for (const mode of ['gray', 'duotone'] as const) {
      const { decoder, pixels } = await pixelsOf(made(1, { mode }))
      expect(decoder.pixelFormat).toBe('gray8')
      expect([...pixels]).toEqual(samples(0))
    }
    // The palette holds all reds, then all greens, then all blues.
    const palette = Uint8Array.from({ length: 768 }, (_, i) => (i * 3 + (i >> 8) * 50) & 255)
    const color = (index: number) => [0, 1, 2].map((c) => palette[256 * c + index] ?? 0)
    const indexed = await pixelsOf(made(1, { mode: 'indexed', palette }))
    expect([...indexed.pixels]).toEqual(samples(0).flatMap(color))
    const clear = samples(0)[3] ?? 0
    const holed = await pixelsOf(
      made(1, { mode: 'indexed', palette, resources: [[1047, u16(clear)]] }),
    )
    expect(holed.decoder.pixelFormat).toBe('rgba8')
    expect(holed.pixels[15]).toBe(0)
    expect(holed.pixels[11]).toBe(255)
  })

  it('reads CMYK, where 0 is the full ink', async () => {
    const { pixels } = await pixelsOf(made(4, { mode: 'cmyk' }))
    const [c, m, y, k] = [0, 1, 2, 3].map(samples)
    pixels.forEach((value, i) => {
      const ink = [c, m, y][i % 3]?.[Math.floor(i / 3)] ?? 0
      const black = k?.[Math.floor(i / 3)] ?? 0
      expect(Math.abs(value - (ink * black) / 255)).toBeLessThanOrEqual(1)
    })
  })

  it('reads the Lab colors of Photoshop', async () => {
    const input = await readFile('tests/fixtures/psd/4x4-16bit-lab.psd')
    const { pixels } = await pixelsOf(input)
    const view = new DataView(pixels.buffer)
    // From LittleCMS, relative colorimetric, without its lookup table.
    const row = [9, 1, 178, 170, 0, 97, 255, 0, 0, 255, 164, 0]
    row.forEach((value, i) => {
      expect(Math.abs(view.getUint16(2 * i) / 257 - value)).toBeLessThanOrEqual(1)
    })
  })

  it('tells transparency apart from a saved selection', async () => {
    const layer = { name: 'a', width, height, channels: [] }
    const alpha = await inspect(made(4, { layers: [layer], transparent: true }))
    const selection = await inspect(made(4, { layers: [layer] }))
    expect(alpha.image?.hasAlpha).toBe(true)
    expect(selection.image?.hasAlpha).toBe(false)
    expect(selection.message).toContain('1 saved selection')
    expect((await pixelsOf(made(4, { layers: [layer] }))).decoder.pixelFormat).toBe('rgb8')
  })

  it('takes out the white of Photoshop and keeps the color of other programs', async () => {
    const alphas = samples(3).map((value) => Math.max(1, value))
    const colors = [100, 50, 200]
    const flat = colors.map((color) => Array.from({ length: count }, () => color))
    const onWhite = colors.map((color) =>
      alphas.map((a) => Math.round((color * a + 255 * (255 - a)) / 255)),
    )
    const layers = [{ name: 'a', width, height }]
    const file = (channels: readonly (readonly number[])[], adobe: boolean) =>
      makePsd({
        width,
        height,
        planes: [...channels, alphas].map((values) => Uint8Array.from(values)),
        layers,
        transparent: true,
        ...(adobe ? { resources: [version(true)] } : {}),
      })
    for (const input of [file(onWhite, true), file(onWhite, false), file(flat, false)]) {
      const { pixels } = await pixelsOf(input)
      alphas.forEach((alpha, i) => {
        expect(pixels[4 * i + 3]).toBe(alpha)
        // Rounding to whole numbers costs more where little of the color is left.
        const room = 1 + 128 / alpha
        colors.forEach((color, c) => {
          expect(Math.abs((pixels[4 * i + c] ?? 0) - color)).toBeLessThanOrEqual(room)
        })
      })
    }
  })

  it('gives resolution, profile, EXIF and XMP to the paths of other pictures', async () => {
    const density = bytes(u32(300 << 16), u16(1), u16(1), u32(150 << 16), u16(1), u16(1))
    const input = made(3, { resources: [[1005, density]] })
    const library = createImageLibrary([psdCodec, pngCodec])
    expect(await (await library.open(input)).metadata()).toMatchObject({
      format: 'psd',
      variant: 'PSD',
      width,
      height,
      pixelDensity: { x: 300, y: 150, unit: 'inch' },
    })
    const real = await readFile('tests/fixtures/psd/mask-density-layervectormask.psd')
    const png = await (await library.open(real)).keepIcc().keepExif().png().toUint8Array()
    expect(Buffer.from(png).includes('iCCP')).toBe(true)
    expect(Buffer.from(png).includes('eXIf')).toBe(true)
    const { report } = await convert(real, { format: 'png' })
    expect(report).toContain(
      'Left out EXIF, the ICC profile and XMP. The colors are sRGB now and need no profile.',
    )
  })

  it('refuses separate channels as one picture and opens each of them', async () => {
    const input = made(2, { mode: 'multichannel' })
    const report = await inspect(input)
    expect(report).toMatchObject({ datasetCount: 3 })
    expect(report.message).toContain('2 separate channels')
    await expect(convert(input, { format: 'png' })).rejects.toThrow('"dataset" 1 to 2')
    const second = await openImage(input, { dataset: 2 }).pixels({ type: 'uint8' })
    expect([...second.data]).toEqual(samples(1))
  })
})

describe('a PSD without a merged picture', () => {
  const white = Uint8Array.from({ length: count }, () => 255)
  const layer = {
    name: 'drawing',
    width,
    height,
    channels: [0, 1, 2].map((id) => [id, plane(samples(id), 8)] as const),
  }

  it('never gives the blank picture and names the layers', async () => {
    const input = makePsd({
      width,
      height,
      planes: [white, white, white],
      resources: [version(false)],
      layers: [layer],
    })
    const report = await inspect(input)
    expect(report.message).toContain('has no merged picture')
    expect(report.message).toContain('The only layer with pixels is "dataset" 1')
    expect(report.next).toContain('1')
    for (const attempt of [
      () => convert(input, { format: 'png' }),
      () => openImage(input).file({ format: 'png' }),
    ])
      await expect(attempt()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        message: expect.stringContaining('"dataset" 1'),
      })
    await expect(pixelsOf(input)).rejects.toThrow('Maximize Compatibility')
    const result = await convert(input, { format: 'png', dataset: 1 })
    expect(result).toMatchObject({ width, height })
  })

  it('offers the small preview of a file from Photoshop', async () => {
    const input = await readFile('tests/fixtures/psd/layer-name-emoji.psd')
    const report = await inspect(input)
    expect(report.message).toContain('"dataset" 1 is a small preview of the whole drawing')
    expect(report.layers?.items[0]).toMatchObject({ name: '👽', dataset: 2, opacity: 0.5 })
    const small = await convert(input, { format: 'png', dataset: 1 })
    expect(small.report).toContain('small preview')
    const drawn = await convert(input, { format: 'png', dataset: 2 })
    expect(drawn.report).toContain('Not applied: the opacity of 50%')
  })
})

it('reads separate ZIP streams in a merged PSD or PSB', async () => {
  for (const compression of [2, 3] as const)
    for (const depth of [8, 16, 32] as const) {
      const input = made(3, { compression, depth, big: depth === 16, separate: true })
      const expected = made(3, { depth })
      for (const region of [{}, { x: 1, y: 1, width: 3, height: 2 }])
        expect((await pixelsOf(input, region)).pixels).toEqual(
          (await pixelsOf(expected, region)).pixels,
        )
      const corrupt = input.slice()
      corrupt[corrupt.length - 1] = (corrupt.at(-1) ?? 0) ^ 1
      await expect(pixelsOf(corrupt)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(pixelsOf(input.slice(0, -1))).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    }
})

it('finds the next ZIP stream across read boundaries and stored Deflate blocks', async () => {
  let seed = 11
  const planes = [0, 1, 2].map((n) =>
    Uint8Array.from({ length: 512 * 256 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed >>> (n === 1 ? 29 : 24)
    }),
  )
  for (const separate of [false, true]) {
    const input = makePsd({ width: 512, height: 256, planes, compression: 2, separate })
    const { pixels } = await pixelsOf(input, { x: 511, width: 1 })
    for (const row of [0, 63, 64, 127, 128, 255])
      expect([...pixels.subarray(row * 3, row * 3 + 3)]).toEqual(
        planes.map((p) => p[row * 512 + 511]),
      )
  }
})

it('keeps pale colors when the merged samples match the only layer', async () => {
  // ImageMagick writes straight color in both the layer and the merged picture.
  for (const depth of [8, 16] as const) {
    const planes = [200, 190, 180, 127].map((value) => plane([255, value], depth))
    const layer = {
      name: 'L1',
      width: 2,
      height: 1,
      channels: planes.map((p, i) => [i === 3 ? -1 : i, p] as const),
    }
    for (const compression of [0, 1, 2] as const) {
      const make = (merged: Uint8Array[]) =>
        makePsd({
          width: 2,
          height: 1,
          depth,
          big: depth === 16,
          compression,
          separate: true,
          transparent: true,
          layers: [layer],
          planes: merged,
        })
      const input = make(planes)
      const original = await openImage({ file: input, dataset: 1 }).pixels()
      expect((await openImage(input).pixels()).data).toEqual(original.data)
      const { pixels } = await pixelsOf(input, { x: 1, width: 1 })
      expect(pixels).toEqual((await pixelsOf(input)).pixels.slice(depth / 2))
      const white = make([228, 223, 218, 127].map((value) => plane([255, value], depth)))
      const red = (await openImage(white).pixels()).data[4]
      expect(red).toBe(depth === 8 ? 201 : 51602)
    }
  }
})

it('warns about ambiguous white in a merged picture from another writer', async () => {
  const input = made(4, { layers: [{ name: 'a' }], transparent: true })
  expect((await inspect(input)).message).toContain('mixed with white')
  expect((await convert(input, { format: 'png' })).report).toContain('mixed with white')
  const adobe = made(4, { layers: [{ name: 'a' }], transparent: true, resources: [version(true)] })
  expect((await inspect(adobe)).message).not.toContain('mixed with white')
})

it('keeps a near-white gray sample on a faint layer', async () => {
  const gray = Uint8Array.of(254)
  const alpha = Uint8Array.of(30)
  const file = makePsd({
    width: 1,
    height: 1,
    mode: 'gray',
    planes: [gray, alpha],
    transparent: true,
    layers: [
      {
        name: 'L1',
        width: 1,
        height: 1,
        channels: [
          [0, gray],
          [-1, alpha],
        ],
      },
    ],
  })
  expect([...(await pixelsOf(file)).pixels]).toEqual([254, 254, 254, 30])
})

it('suggests PackBits when the runtime cannot open ZIP streams', async () => {
  const zip = made(3, { compression: 2 })
  const packed = made(3, { compression: 1 })
  vi.stubGlobal('DecompressionStream', undefined)
  try {
    await expect(pixelsOf(zip)).rejects.toMatchObject({
      name: 'ImageError',
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringMatching(/DecompressionStream.*PackBits/),
      details: { missing: 'DecompressionStream' },
    })
    expect((await pixelsOf(packed)).pixels.length).toBe(count * 3)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('stops before reading another PSD channel when cancelled during a read', async () => {
  const bytes = made(3)
  const control = new AbortController()
  const reason = new Error('Stop reading')
  let reading = false
  let reads = 0
  const source = {
    size: bytes.length,
    async read(offset: number, length: number) {
      if (reading) {
        reads++
        control.abort(reason)
      }
      return bytes.subarray(offset, offset + length)
    },
  }
  const decoder = await psdCodec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing PSD decoder')
  reading = true
  const blocks = decoder.decode({ signal: control.signal })[Symbol.asyncIterator]()
  await expect(blocks.next()).rejects.toBe(reason)
  expect(reads).toBe(1)
})

it('closes the ZIP reader if cancellation interrupts the PSD transparency check', async () => {
  const bytes = made(4, {
    compression: 2,
    transparent: true,
    layers: [{ name: 'a', width, height }],
  })
  const control = new AbortController()
  const reason = new Error('Stop opening')
  const stop = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel')
  const source = {
    size: bytes.length,
    async read(offset: number, length: number) {
      if (offset > 0 && offset + length === bytes.length && bytes[offset] === 0x78)
        control.abort(reason)
      return bytes.subarray(offset, offset + length)
    },
  }
  try {
    await expect(
      psdCodec.createDecoder?.(source, defaultImageLimits, { signal: control.signal }),
    ).rejects.toBe(reason)
    expect(stop).toHaveBeenCalled()
  } finally {
    stop.mockRestore()
  }
})

it('keeps indexed colors when a PSD source reuses its read buffer', async () => {
  const palette = Uint8Array.from({ length: 768 }, (_, i) => i + (i >> 8) * 41)
  const bytes = made(1, { mode: 'indexed', palette, resources: [[1047, u16(0)]] })
  const decoder = await psdCodec.createDecoder?.(reusedSource(bytes), defaultImageLimits)
  if (!decoder) throw new Error('Missing PSD decoder')
  const pixels: number[] = []
  for await (const block of decoder.decode()) pixels.push(...block.data)
  expect(pixels.slice(0, 8)).toEqual([0, 41, 82, 0, 41, 82, 123, 255])
})

it.each([0, 1] as const)(
  'keeps later PSD rows on a reused buffer with compression %i',
  async (compression) => {
    const planes = [12, 76, 143].map((value) => new Uint8Array(65).fill(value))
    const bytes = makePsd({ width: 1, height: 65, planes, compression })
    const decoder = await psdCodec.createDecoder?.(reusedSource(bytes), defaultImageLimits)
    if (!decoder) throw new Error('Missing PSD decoder')
    const pixels: number[] = []
    for await (const block of decoder.decode()) pixels.push(...block.data)
    expect(pixels.slice(-3)).toEqual([12, 76, 143])
  },
)
