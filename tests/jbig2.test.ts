import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decodeJbig2 } from '../src/compression/jbig2.ts'
import { ImageError } from '../src/errors.ts'
import { bits, dictionary, page, region, segment, text, u32 } from './helpers/jbig2.ts'

const decode = (input: number[]) => decodeJbig2(Uint8Array.from(input)).data
const black = bits('0000100101')
const mmr = (id: number, x = 0, y = 0, op = 0) =>
  segment(id, 38, [...region(2, 1, x, y, op), 1, ...black])
const magic = [151, 74, 66, 50, 13, 10, 26, 10]
it('reads sequential and random access pages and finds the last stripe', () => {
  const segments = [
    page(2, -1),
    mmr(2),
    segment(3, 50, u32(0)),
    mmr(4, 0, 1),
    segment(5, 50, u32(1)),
    segment(6, 49, []),
    segment(7, 51, [], [], 0),
  ]
  const random = [
    ...segments.flatMap((s) => s.slice(0, 11)),
    ...segments.flatMap((s) => s.slice(11)),
  ]
  for (const body of [
    [1, ...u32(1), ...segments.flat()],
    [2, ...random],
  ]) {
    expect(decode([...magic, ...body])).toEqual(Uint8Array.of(128, 128))
  }
})
it('clips all five operators and clears padding at row boundaries', () => {
  const expected = [0xff, 0xf7, 0xef, 0xf7, 0xf7]
  for (let op = 0; op <= 4; op++) {
    expect([...decode([...page(9, 2, 68), ...mmr(2, 3, 0, op), ...mmr(3, 8, 1, 2)])]).toEqual([
      expected[op],
      128,
      255,
      0,
    ])
  }
  expect([...decode([...page(), ...mmr(2, 0xffffffff)])]).toEqual([0])
})
it('matches the Poppler text mask with two arithmetic dictionaries and refinement', () => {
  const input = readFileSync(new URL('./fixtures/jbig2/papuan-i-p45.jb2', import.meta.url))
  const { width, height, data } = decodeJbig2(input)
  expect([width, height, data.length]).toEqual([1583, 2386, 198 * 2386])
  expect(createHash('sha256').update(data).digest('hex')).toBe(
    '593cafbaff1f9715a3c854938d7c4dec7f9c0eaad11fcc6d6eb244822830128e',
  )
})

// Poppler pdfimages decoded these synthetic arithmetic decisions in a
// DeviceGray image. Keep the packed rows so a mismatch names the template.
const entropy = Array.from({ length: 32 }, (_, i) => (i * 37 + 17) % 251).concat([255, 172])
const at = [3, -1, -3, -1, 2, -2, -2, -2]
const header = region(16, 10)
const picture = (s: number[]) => Buffer.from(decode([...page(16, 10), ...s])).toString('hex')
const generic = (i: number, type = 38) =>
  segment(2, type, [...header, i * 2, ...(i % 4 ? [i % 4 === 1 ? 3 : 2, -1] : at), ...entropy])
it('decodes one large region straight into the packed page', () => {
  const w = 5001,
    h = 4800
  const scan = (x: number, op: number, template = at) =>
    segment(2, 38, [...region(w, h, x, 0, op), 0, ...template, ...new Uint8Array(8192), 255, 172])
  const whole = scan(0, 2)
  const { data, work } = decodeJbig2(Uint8Array.from([...page(w, h), ...whole]))
  expect(work).toBe(w * h)
  // Poppler pdfimages, without the PBM header.
  expect(createHash('sha256').update(data).digest('hex')).toBe(
    '77a486cf81e5b738961303eab16a3c524bf4572f52e17250a739d5f7289b3305',
  )
  for (const body of [
    scan(1, 2),
    scan(0, 1),
    scan(0, 0, [1, ...at.slice(1)]),
    [...whole, ...mmr(3)],
  ])
    expect(() => decode([...page(w, h), ...body])).toThrow(/limit/)
  expect(() => decode([...page(6001, 6000), ...whole])).toThrow(/limit/)
  expect(() => decode([...page(w, h, 68), ...whole])).toThrow(/limit/)
})

it('reads four templates with and without typical prediction', () => {
  const expected = [
    '666db659eaf044fbc22320154617529a6b0471dd',
    '672c171694e21686d133d7b15b4cfb45b21e24f8',
    '670ff63aaf410a1696a995963e92cf6b440c922f',
    '666db659eb8b109544a65bb43aba9defe046270c',
    'e721e721e7211f152ba62ba62ba64f424f429e90',
    'e6679e90ccbbb5cab5cab5cab5ca8f658f6592f2',
    'ffffffffffffb6b7b6b7dad0bffabffa2abf2abf',
    'e721e721e7211f15c7b095849d8e9d8e9d8e9d8e',
  ]
  for (const [i, hex] of expected.entries()) expect(picture(generic(i))).toBe(hex)
  const unknown = generic(1)
  unknown.fill(255, 7, 11)
  expect(picture([...unknown, ...u32(10)])).toBe(expected[1])
})
it('refines an intermediate bitmap with either template', () => {
  for (const [i, hex] of [
    '7330ffccea6c34fe754f5ad9dd7e126a8afddcac',
    '732f32cca1d386a37ce96cc98ee20eabad5e19eb',
  ].entries()) {
    expect(
      picture([
        ...generic(0, 36),
        ...segment(3, 42, [...header, i, ...(i ? [] : [-1, -1, -1, -1]), ...entropy], [2]),
      ]),
    ).toBe(hex)
  }
})
it('reads Huffman symbols, a custom height table, refinement and aggregation', () => {
  const custom = segment(2, 53, [0, ...u32(1), ...u32(2), 128])
  expect([...decode([...page(), ...custom, ...dictionary(3, true), ...text(4)])]).toEqual([128])
  expect([...decode([...page(), ...dictionary(), ...text(3, true)])]).toEqual([64])
  const agg = segment(
    3,
    0,
    [
      0,
      3,
      -1,
      -1,
      -1,
      -1,
      ...u32(1),
      ...u32(1),
      ...bits('0111000000010000000000000000000011111110000100001'),
    ],
    [2],
  )
  expect([...decode([...page(3), ...dictionary(), ...agg, ...text(4, false, 3)])]).toEqual([192])
})
const grid = (f: number, cols: number, rows: number, size: number, data: number[]) =>
  segment(
    3,
    22,
    [...header, f, ...u32(cols), ...u32(rows), ...u32(0), ...u32(0), size, 0, 0, 0, ...data],
    [2],
  )
it('reconstructs Gray code planes and places patterns on a grid', () => {
  const expected = [
    '999a79795a6676ed65556d77995697d665a55d55',
    '957d543da77d533de556d11576667155d5d5c4d1',
    '7ebf3d7f57550315675e531dfae6f5d56df55cf1',
    '6996697d5a5676fdaa9a69769aa59697a6565d7e',
  ]
  for (const [i, hex] of expected.entries()) {
    expect(
      picture([
        ...segment(2, 16, [i * 2, 2, 2, ...u32(3), ...entropy]),
        ...grid(i * 2, 8, 5, 2, entropy),
      ]),
    ).toBe(hex)
  }
  const patterns = segment(2, 16, [1, 1, 1, ...u32(1), ...bits('0101')])
  expect(
    picture([...patterns, ...grid(1, 2, 1, 1, bits('0000100101000000000001000000000001'))]),
  ).toBe(`80${'00'.repeat(19)}`)
})
it('rejects inconsistent dimensions, excessive counts, missing references and short data', () => {
  for (const input of [
    page(100000, 100000),
    [...page(), ...text()],
    [...page(), ...segment(2, 0, [0, 1, ...u32(0), ...u32(-1)])],
    [...page(), ...mmr(2).slice(0, -1)],
    [...page(), ...segment(2, 42, [...header, 1, ...entropy], [1])],
  ]) {
    expect(() => decode(input)).toThrow(ImageError)
  }
  expect(() => decodeJbig2(Uint8Array.from(page()), { height: 2 })).toThrow(/PDF/)
})
it('bounds 1000 seeded stream mutations', () => {
  const inputs = [
    [...page(), ...dictionary(), ...text(3, true)],
    [...page(), ...mmr(2)],
    [...page(16, 10), ...generic(0, 36), ...segment(3, 42, [...header, 1, ...entropy], [2])],
    [
      ...page(16, 10),
      ...segment(2, 16, [0, 2, 2, ...u32(3), ...entropy]),
      ...grid(0, 8, 5, 2, entropy),
    ],
  ]
  let seed = 0x13291
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 1000; i++) {
    const data = Uint8Array.from(inputs[i % inputs.length] ?? [])
    const pos = random() % data.length
    data[pos] = (data[pos] ?? 0) ^ (1 << (random() >>> 29))
    try {
      decodeJbig2(i % 5 ? data : data.subarray(0, random() % data.length))
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
    }
  }
})

it('copies the changing elements of a wide MMR reference row', () => {
  const w = 2048,
    h = 8
  const encoded = bits('001000111010'.repeat(w / 2) + '1'.repeat(w * (h - 1)))
  const image = decode([...page(w, h), ...segment(2, 38, [...region(w, h), 1, ...encoded])])
  expect(image.every((v) => v === 85)).toBe(true)
})
it('keeps arithmetic contexts only when the previous dictionary requested it', () => {
  const dict = (keep: number) =>
    segment(2, 0, [keep, 0, ...at, ...u32(0), ...u32(0), 159, 255, 172])
  const reuse = segment(3, 0, [1, 0, ...at, ...u32(0), ...u32(0), 159, 255, 172], [2])
  expect([...decode([...page(), ...dict(2), ...reuse])]).toEqual([0])
  expect(() => decode([...page(), ...dict(0), ...reuse])).toThrow(/contexts/)
})
it('selects page two and ignores the first page bitmap', () => {
  const second = page()
  second[3] = 4
  second[6] = 2
  const data = Uint8Array.from([
    ...magic,
    1,
    ...u32(2),
    ...page(),
    ...segment(2, 49, []),
    ...second,
    ...segment(5, 38, [...region(), 1, ...black], [], 2),
    ...segment(6, 49, [], [], 2),
    ...segment(7, 51, [], [], 0),
  ])
  expect([...decodeJbig2(data, { page: 2 }).data]).toEqual([128])
  expect([...decodeJbig2(data).data]).toEqual([0])
})

it('predicts a uniform row from the page with either refinement template', () => {
  for (const t of [0, 1]) {
    const data = segment(2, 42, [
      ...region(16),
      2 + t,
      ...(t ? [] : [-1, -1, -1, -1]),
      224,
      255,
      172,
    ])
    expect([...decode([...page(16), ...data])]).toEqual([0, 0])
  }
})
it('enforces reference and work limits before reading a large body', () => {
  const long = [...u32(1), 0, ...u32(0xe0010001), ...new Uint8Array(8193)]
  expect(() => decode(long)).toThrow(/limit/)
  const huge = segment(2, 6, [...region(), 0, 0, ...u32(0xffffffff), 159, 255, 172])
  expect(() => decode([...page(), ...huge])).toThrow(/limit/)
})
it('reads the same picture from 16 files that use different parts of the format', () => {
  const folder = 'tests/fixtures/jbig2/serenity'
  const files = readdirSync(folder).filter((file) => file.endsWith('.jbig2'))
  expect(files).toHaveLength(16)
  for (const file of files) {
    const { width, height, data } = decodeJbig2(readFileSync(`${folder}/${file}`))
    expect([file, width, height, createHash('sha256').update(data).digest('hex')]).toEqual([
      file,
      399,
      400,
      // The packed rows of bitmap.bmp, made without this decoder.
      '3078164fcd0a780514ab3752428767aa519398c007c13ffadc62cd2ef1a6c50d',
    ])
  }
})
