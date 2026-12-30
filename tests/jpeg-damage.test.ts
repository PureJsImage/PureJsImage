import { beforeAll, describe, expect, it } from 'vitest'
import { createWasmJpegAccelerator } from '../src/accelerator-entries/wasm-jpeg-node.ts'
import { cite, openCitation } from '../src/cite/node.ts'
import type { DecoderOptions, ImageCodec } from '../src/codec.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import {
  convert,
  createImageLibrary,
  MemorySource,
  openImage,
  openView,
  Uint8ArraySink,
} from '../src/index.ts'
import { preview } from '../src/inspect/node.ts'
import { defaultImageLimits } from '../src/limits.ts'

const width = 48
const height = 64
type Tolerance = DecoderOptions['tolerantDecoding']
const encode = async (options: Record<string, unknown> = {}) => {
  const data = new Uint8Array(width * height * 3)
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 7) * 11) & 255
  const sink = new Uint8ArraySink()
  const encoder = await jpegCodec.createEncoder?.(sink, {
    width,
    height,
    pixelFormat: 'rgb8',
    options: { quality: 80, chromaSubsampling: '444', ...options },
  })
  if (!encoder) throw new Error('No JPEG encoder')
  await encoder.write({ data, format: 'rgb8', x: 0, y: 0, width, height, stride: width * 3 })
  await encoder.finish()
  return sink.toUint8Array()
}
const accelerated = createWasmJpegAccelerator({ minimumPixels: 1 }).accelerate(jpegCodec)
const decoders: [string, ImageCodec][] = [
  ['TypeScript', jpegCodec],
  ['WebAssembly', accelerated],
]
const read = async (codec: ImageCodec, bytes: Uint8Array, mode: Tolerance) => {
  const options = mode === undefined ? {} : { tolerantDecoding: mode }
  const image = await createImageLibrary([codec]).open(bytes, options)
  const { data } = await image.toRaw()
  return { data, damage: image.damage }
}
const grayBelow = (data: ArrayLike<number>, row: number) =>
  Array.from(data)
    .slice(row * width * 3)
    .every((v) => v === 128)
const positions = (bytes: Uint8Array, marker: number) =>
  [...bytes.keys()].filter((i) => bytes[i] === 0xff && bytes[i + 1] === marker)

let whole: Uint8Array
let good: ArrayLike<number>
beforeAll(async () => {
  whole = await encode()
  good = (await read(jpegCodec, whole, true)).data
})

describe.each(decoders)('a damaged JPEG in %s', (_, codec) => {
  it('is an error that says what can be read, and gives it when asked', async () => {
    const half = whole.subarray(0, whole.length / 2)
    for (const mode of [undefined, true, false] as const)
      await expect(read(codec, half, mode), String(mode)).rejects.toThrow(
        /^JPEG entropy data is truncated\. The first \d+ of 64 rows could be read\. Set "tolerantDecoding" to "partial" to show them\.$/u,
      )
    const { data, damage } = await read(codec, half, 'partial')
    const rows = damage?.rows ?? 0
    await expect(read(codec, half, true)).rejects.toMatchObject({
      details: { suggested: { tolerantDecoding: 'partial' }, rows, height: 64 },
    })
    expect(rows).toBeGreaterThan(8)
    expect(rows).toBeLessThan(48)
    expect(rows % 8).toBe(0)
    expect(damage?.message).toBe(
      `The JPEG file is damaged. The first ${rows} of 64 rows could be read. The rest may be gray. Even the rows read may be wrong.`,
    )
    const end = rows * width * 3
    expect(Array.from(data).slice(0, end)).toEqual(Array.from(good).slice(0, end))
    expect(grayBelow(data, rows + 8)).toBe(true)
  })

  it('has no damage when the file is whole', async () => {
    for (const mode of [true, false, 'partial'] as const) {
      const { data, damage } = await read(codec, whole, mode)
      expect(damage).toBeUndefined()
      expect(data).toEqual(good)
    }
  })

  it('keeps all rows when only the end marker is missing', async () => {
    const cut = whole.subarray(0, -2)
    await expect(read(codec, cut, true)).rejects.toThrow('All 64 rows could be read.')
    const { data, damage } = await read(codec, cut, 'partial')
    expect(data).toEqual(good)
    expect(damage).toEqual({
      rows: 64,
      message:
        'The JPEG file is damaged. All 64 rows could be read. Even the rows read may be wrong.',
    })
  })

  it('shows the rows above wrong bytes in the middle, also in a crop and a small copy', async () => {
    const wrong = Uint8Array.from(whole)
    wrong.set([0xff, 0xc5], whole.length / 2)
    const library = createImageLibrary([codec])
    const open = () => library.open(wrong, { tolerantDecoding: 'partial' })
    const { damage } = await read(codec, wrong, 'partial')
    const rows = damage?.rows ?? 0
    expect(rows).toBeGreaterThan(8)
    const above = (await open()).crop({ x: 8, y: 0, width: 16, height: 8 })
    const crop = await above.toRaw()
    expect(crop.data[0]).toBe(good[8 * 3])
    expect(above.damage).toBeUndefined()
    const small = (await open()).resize({ width: 6, height: 8 })
    const { data } = await small.toRaw()
    expect(small.damage?.rows).toBe(rows)
    expect(Array.from(data).slice(7 * 6 * 3)).toEqual(new Array(18).fill(128))
  })

  it('repairs restart markers and says so', async () => {
    const bytes = await encode({ restartInterval: 6 })
    const marker = positions(bytes, 0xd2)[0] ?? 0
    const ends = Uint8Array.from(bytes)
    ends[marker + 1] = 0xd9
    const bare = Uint8Array.from(bytes)
    bare[marker] = 0
    for (const wrong of [ends, bare])
      await expect(read(codec, wrong, false)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const { data, damage } = await read(codec, ends, true)
    expect(damage?.rows).toBe(24)
    expect(grayBelow(data, 32)).toBe(true)
  })

  it('shows a progressive file with less detail, and gray where no scan arrived', async () => {
    const bytes = await encode({ progressive: true })
    const scans = positions(bytes, 0xda)
    const last = scans.at(-1) ?? 0
    const { damage } = await read(codec, bytes.subarray(0, last + 40), 'partial')
    expect(damage).toEqual({
      rows: 64,
      message:
        'The JPEG file is damaged. All 64 rows could be read, with less detail. Even the rows read may be wrong.',
    })
    const early = await read(codec, bytes.subarray(0, (scans[0] ?? 0) + 60), 'partial')
    expect(early.damage?.rows).toBeLessThan(64)
    expect(grayBelow(early.data, 56)).toBe(true)
    const wrong = Uint8Array.from(bytes)
    wrong.set([0xff, 0xc5], last + 40)
    await expect(read(codec, wrong, true)).rejects.toThrow('All 64 rows could be read, with less')
  })

  it('opens without a damaged color profile', async () => {
    const name = new TextEncoder().encode('ICC_PROFILE\0')
    const segment = [0xff, 0xe2, 0, 216, ...name, 1, 1, ...new Array(200).fill(7)]
    const bytes = Uint8Array.from([...whole.subarray(0, 2), ...segment, ...whole.subarray(2)])
    await expect(read(codec, bytes, true)).rejects.toThrow(
      'Set "tolerantDecoding" to "partial" to open the picture without its color profile.',
    )
    await expect(read(codec, bytes, true)).rejects.toMatchObject({
      details: { suggested: { tolerantDecoding: 'partial' } },
    })
    const start = (positions(bytes, 0xda)[0] ?? 0) + 20
    await expect(read(codec, bytes.subarray(0, start), true)).rejects.toThrow(
      /^JPEG entropy data is truncated$/u,
    )
    const { data, damage } = await read(codec, bytes, 'partial')
    expect(data).toEqual(good)
    expect(damage?.message).toBe(
      'The JPEG file is damaged. All 64 rows could be read. Even the rows read may be wrong. The color profile was left out.',
    )
    // The report must not say that this profile was used.
    const { report } = await openImage(bytes, { tolerantDecoding: 'partial' }).pixels()
    expect(report).toContain('The color profile was left out.')
    expect(report).not.toContain('converted')
  })

  it('refuses a file without a single readable row', async () => {
    const start = (positions(whole, 0xda)[0] ?? 0) + 20
    await expect(read(codec, whole.subarray(0, start), true)).rejects.not.toHaveProperty(
      'details.suggested',
    )
    await expect(read(codec, whole.subarray(0, start), 'partial')).rejects.toThrow(
      /^JPEG entropy data is truncated$/u,
    )
  })
})

it('gives the same pixels, damage and errors in TypeScript and WebAssembly', async () => {
  const files = [
    whole,
    await encode({ restartInterval: 5 }),
    await encode({ chromaSubsampling: '420', restartInterval: 3 }),
    await encode({ progressive: true }),
    await encode({ progressive: true, restartInterval: 4 }),
  ]
  let seed = 7
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  const result = async (codec: ImageCodec, bytes: Uint8Array, mode: Tolerance) => {
    try {
      const { data, damage } = await read(codec, bytes, mode)
      return { data: Buffer.from(data).toString('base64'), damage }
    } catch (error) {
      return String(error)
    }
  }
  let shown = 0
  for (let i = 0; i < 60; i++) {
    const wrong = Uint8Array.from(files[i % files.length] ?? whole)
    for (let k = 0; k < 2; k++)
      wrong[600 + random(wrong.length - 600)] = random(2) ? random(256) : 0xff
    const bytes = random(3) ? wrong : wrong.subarray(0, 600 + random(wrong.length - 600))
    for (const mode of [false, true, 'partial'] as const) {
      const expected = await result(jpegCodec, bytes, mode)
      expect(await result(accelerated, bytes, mode), `case ${i}, ${mode}`).toEqual(expected)
      if (typeof expected !== 'string' && expected.damage) shown++
    }
  }
  expect(shown).toBeGreaterThan(20)
})

it('tells the reports of blocks and convert, and keeps the choice in the recipe', async () => {
  const half = whole.subarray(0, whole.length / 2)
  const hint = 'Set "tolerantDecoding" to "partial"'
  await expect(openImage(half).pixels()).rejects.toThrow(hint)
  await expect(convert(half, { format: 'png' })).rejects.toThrow(hint)

  const select = { tolerantDecoding: 'partial' } as const
  const image = openImage(half, select)
  expect((await image.pixels()).report).toContain('of 64 rows could be read')
  expect((await image.look()).report).toContain('of 64 rows could be read')

  // The size is the same, but rows are missing.
  expect((await image.pixels()).exact).toBe(false)
  expect((await convert(half, { format: 'png', ...select })).exact).toBe(false)
  expect((await convert(whole, { format: 'png', ...select })).exact).toBe(true)

  const made = await convert(half, { format: 'png', width: 24, ...select })
  expect(made.changes.find(({ code }) => code === 'SOURCE_SHORTENED')?.message).toMatch(
    /^The JPEG file is damaged\. The first \d+ of 64 rows/u,
  )
  expect(made.recipe.tolerantDecoding).toBe('partial')
  expect((await convert(half, made.recipe)).bytes).toEqual(made.bytes)
})

it('reads a scan with zeros in the fields that only progressive files use', async () => {
  const camera = Uint8Array.from(whole)
  const scan = positions(camera, 0xda)[0] ?? 0
  expect([...camera.subarray(scan + 11, scan + 14)]).toEqual([0, 63, 0])
  camera[scan + 12] = 0
  for (const [, codec] of decoders) expect((await read(codec, camera, false)).data).toEqual(good)
  const decoder = await jpegCodec.createDecoder?.(new MemorySource(camera), defaultImageLimits)
  expect(decoder?.damage).toBeUndefined()
})

it('excludes the last row mixed with unread chroma in both decoders', async () => {
  const file = await encode({ chromaSubsampling: '420', restartInterval: 3 })
  const original = await read(jpegCodec, file, true)
  const cut = file.slice(0, (positions(file, 0xd1)[0] ?? 0) + 2)
  cut[cut.length - 1] = 0xd9
  for (const [, codec] of decoders) {
    const { data, damage } = await read(codec, cut, true)
    expect(damage?.rows).toBe(31)
    expect(Array.from(data).slice(0, 31 * width * 3)).toEqual(
      Array.from(original.data).slice(0, 31 * width * 3),
    )
  }
})

it('warns on enlarged filler, also when checking a citation again', async () => {
  const file = await encode({ restartInterval: 6 })
  file[(positions(file, 0xd2)[0] ?? 0) + 1] = 0xd9
  const region = { x: 1, y: 50, width: 10, height: 10 }
  const options = { maxEdge: 128 }
  const answer = await cite(file, { region, ...options })
  expect(answer.found).toBe('unclear')
  expect(answer.reason).toContain('24 of 64')
  const point = await cite(file, { point: { x: 1, y: 50 }, component: 0, ...options })
  expect(point.found).toBe('unclear')
  expect(point.citations[0]?.value).toBeUndefined()
  expect(answer.picture?.shows).toContain('damaged')
  const [citation] = answer.citations
  if (!citation) throw Error('No citation')
  expect(citation.notes.join()).toContain('damaged')
  const again = await openCitation(citation, { file, ...options })
  expect(again.same).toBe('unclear')
  expect(again.reason).toContain('damaged')
  const view = await openView(file, options)
  try {
    expect(view.notes.join()).toContain('damaged')
    expect(view.hidden).toContain('damaged')
    expect((await view.zoom(region)).shows).toContain('damaged')
  } finally {
    await view.close()
  }
})

it('accepts partial decoding for a view of a cut file', async () => {
  const file = whole.subarray(0, whole.length / 2)
  const options = { tolerantDecoding: 'partial', maxEdge: 128 } as const
  const v = await openView(file, options)
  try {
    expect(v.overview.shows).toContain('damaged')
  } finally {
    await v.close()
  }
  expect(
    (await cite(file, { ...options, region: { x: 0, y: 50, width: 4, height: 4 } })).found,
  ).toBe('unclear')
})

it('marks partial previews as damaged', async () => {
  const result = await preview(whole.subarray(0, whole.length / 2), { tolerantDecoding: 'partial' })
  expect(result.notes?.join()).toContain('damaged')
})
