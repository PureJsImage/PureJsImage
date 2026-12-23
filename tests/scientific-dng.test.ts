import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { convert } from '../src/convert/index.ts'
import { ImageError } from '../src/errors.ts'
import { extract, inspect, preview, readPoint } from '../src/inspect/index.ts'
import { inspectionLimits } from '../src/inspect/limits.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { dngReader } from '../src/scientific/readers/dng.ts'
import { MemorySource } from '../src/source.ts'
import { makeDng, opcode } from './support/dng.ts'
import { readNpy } from './support/programs/read-values.ts'

const sensor = readFileSync('tests/fixtures/dng/sensor.dng')
it('keeps sensor coordinates, levels and stored samples', async () => {
  expect(await inspect(sensor)).toMatchObject({
    format: 'DNG',
    dng: {
      pictures: [{ role: 'mosaic', width: 8, height: 6 }],
      cfa: [0, 1, 1, 2],
      activeArea: [0, 0, 6, 8],
      whiteLevel: [65535],
      blackLevel: [0],
    },
  })
  expect(await readPoint(sensor, { x: 2, y: 1 })).toMatchObject({
    value: 1194,
    sampleType: 'uint16',
  })
  const region = { x: 1, y: 1, width: 2, height: 1 }
  const { npy } = await extract(sensor, { region })
  expect([...Array.from(readNpy(npy).data)]).toEqual([1177, 1194])
  expect((await openImage({ file: sensor, dataset: 0 }).pixels()).data[1]).toBe(1041)
})
it('uses a full camera JPEG and lets the caller choose raw development', async () => {
  const preview = await sharp({
    create: { width: 8, height: 6, channels: 3, background: '#ff0000' },
  })
    .jpeg()
    .toBuffer()
  const dng = makeDng({ preview })
  expect((await inspect(dng)).dng?.pictures.map((p) => p.role)).toEqual(['mosaic', 'preview'])
  const auto = await convert(dng, { format: 'webp' })
  expect(auto.report).toContain('8 x 6 embedded JPEG')
  expect((await sharp(auto.bytes).raw().toBuffer())[0]).toBeGreaterThan(240)
  const raw = await convert(dng, { format: 'png' }, { reader: 'purejsimage/codecs/dng-raw' })
  expect(raw.report).toContain('Developed DNG')
  expect((await sharp(raw.bytes).raw().toBuffer())[0]).toBeLessThan(50)
})
it('names other camera formats without showing a TIFF thumbnail', async () => {
  for (const ext of ['cr2', 'nef', 'arw']) {
    const file = Buffer.from(sensor)
    file.writeUInt16LE(50606, file.indexOf(Buffer.from([18, 198, 1, 0])))
    expect((await inspect(file, { name: `test.${ext}` })).message).toContain(ext.toUpperCase())
  }
})
it('reads two interleaved predictors and retains unsigned samples', async () => {
  // SOF3 at 12 bits, DC code 0 means no difference. Both planes start at 2048.
  const pixels = Uint8Array.of(
    255,
    216,
    255,
    195,
    0,
    14,
    12,
    0,
    6,
    0,
    4,
    2,
    0,
    17,
    0,
    1,
    17,
    0,
    255,
    196,
    0,
    20,
    0,
    1,
    ...new Uint8Array(16),
    255,
    218,
    0,
    10,
    2,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    ...new Uint8Array(6),
    255,
    217,
  )
  const file = makeDng({ compression: 7, pixels })
  expect((await readPoint(file, { x: 7, y: 5 })).value).toBe(2048)
})
it('undoes a floating point predictor and keeps the raw float', async () => {
  const pixels = deflateSync(Uint8Array.of(63, 1, 64, 128, 0, 0, 0, 0))
  const file = makeDng({
    width: 2,
    height: 1,
    bits: 32,
    linear: 1,
    pixels,
    compression: 8,
    extra: [
      [339, 3, [3]],
      [317, 3, [3]],
    ],
  })
  expect((await readPoint(file, { x: 1, y: 0 })).value).toBe(2)
})
it('reads JPEG XL at its stored precision', async () => {
  // Same cjxl grayscale ramp as jpegxl.test.ts. imagecodecs decodes row 1 as 1462 through 2632.
  const pixels = Buffer.from(
    'ff0a1050181437020804010068004b12a5428524564b126827484a48cad952425242ee1692129212',
    'hex',
  )
  expect(
    (
      await readPoint(
        makeDng({ pixels, width: 5, height: 3, linear: 1, bits: 12, compression: 52546 }),
        { x: 3, y: 1 },
      )
    ).value,
  ).toBe(2340)
})
function doubleGain() {
  const gain = new Uint8Array(80),
    v = new DataView(gain.buffer)
  for (const [i, n] of [0, 0, 6, 8, 0, 1, 1, 1, 1, 1].entries()) v.setUint32(4 * i, n)
  v.setFloat64(40, 1)
  v.setFloat64(48, 1)
  v.setUint32(72, 1)
  v.setFloat32(76, 2)
  return opcode(9, gain)
}
it('applies black and white, gain, crop and orientation and reports a skipped correction', async () => {
  const pixels = new Uint8Array(new Uint16Array(48).fill(40).buffer)
  const file = makeDng({
    pixels,
    extra: [
      [50714, 3, [20]],
      [50717, 3, [100]],
      [50719, 3, [1, 1]],
      [50720, 3, [5, 4]],
      [274, 3, [6]],
      [51009, 7, doubleGain()],
      [51022, 7, opcode(2, new Uint8Array(56))],
      [50940, 11, [0, 0, 1, 1]],
      [50982, 11, [0, 1, 1]],
      [50938, 11, [0, 1, 1]],
      [52525, 7, [0]],
    ],
  })
  const r = await convert(file, { format: 'png' })
  expect(r).toMatchObject({ width: 4, height: 5 })
  expect(r.report).toContain('WarpFisheye')
  expect(r.report).toContain('profile tone curve')
  expect(r.report).toContain('profile look table')
  expect(r.report).toContain('profile hue and saturation map')
  expect(r.report).toContain('profile gain table')
  expect(new Set(await sharp(r.bytes).raw().toBuffer())).toEqual(new Set([188]))
})
it('bounds 512 seeded damaged DNGs', async () => {
  let seed = 5
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 512; i++) {
    const input = makeDng()
    for (let k = 0; k < 3; k++) input[next() % 300] = next() >>> 24
    const source = new MemorySource(i % 3 === 0 ? input.subarray(0, next() % input.length) : input)
    try {
      const doc = await dngReader.open({ primary: { id: 'test', source } })
      const ds = await doc.openDataset('raw')
      for await (const b of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
        if (!b.data.length) throw Error('Empty block')
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
}, 3000)

it('uses a smaller JPEG only when it covers the requested output', async () => {
  const preview = await sharp({
    create: { width: 4, height: 3, channels: 3, background: '#116644' },
  })
    .jpeg()
    .toBuffer()
  const file = makeDng({ preview })
  const tags = new DataView(file.buffer)
  tags.setUint32(534, 4, true)
  tags.setUint32(546, 3, true)
  expect((await convert(file, { format: 'png', width: 4 })).report).toContain('4 x 3 embedded JPEG')
  expect((await convert(file, { format: 'png' })).report).toContain('Developed DNG')
})
it('keeps all three lossy LinearRaw planes equal to an independent JPEG decode', async () => {
  const pixels = await sharp(Buffer.from(Array.from({ length: 144 }, (_, i) => (i * 157) % 256)), {
    raw: { width: 8, height: 6, channels: 3 },
  })
    .jpeg({ chromaSubsampling: '4:4:4' })
    .toBuffer()
  const file = makeDng({ linear: 3, compression: 34892, bits: 8, pixels })
  const oracle = await sharp(pixels).raw().toBuffer()
  for (let channel = 0; channel < 3; channel++) {
    const { npy } = await extract(file, { channel })
    expect(Array.from(readNpy(npy).data)).toEqual([...oracle.filter((_, k) => k % 3 === channel)])
  }
})
it('linearizes before black subtraction and replaces a flagged pixel before an identity warp', async () => {
  const warp = new Uint8Array(68),
    view = new DataView(warp.buffer)
  view.setUint32(0, 1)
  view.setFloat64(4, 1)
  view.setFloat64(52, 0.5)
  view.setFloat64(60, 0.5)
  const pixels = new Uint8Array(48).fill(2)
  pixels[19] = 0
  const file = makeDng({
    bits: 8,
    pixels,
    extra: [
      [50712, 3, [0, 1, 60]],
      [50713, 3, [2, 2]],
      [50714, 3, [10, 10, 10, 10]],
      [50715, 3, Array(8).fill(5)],
      [50716, 3, Array(6).fill(5)],
      [50717, 3, [100]],
      [51008, 7, opcode(4, new Uint8Array(8))],
      [51022, 7, opcode(1, warp)],
    ],
  })
  expect((await readPoint(file, { x: 3, y: 2 })).value).toBe(0)
  const picture = await convert(file, { format: 'png' })
  expect(picture.report).not.toMatch(/Skipped/)
  expect(new Set(await sharp(picture.bytes).raw().toBuffer())).toEqual(new Set([188]))
})
it('refuses an unknown compression when reading samples', async () => {
  await expect(readPoint(makeDng({ compression: 45678 }), { x: 0, y: 0 })).rejects.toThrow(
    /compression 45678/,
  )
})

it('keeps neutral LinearRaw gray under two illuminants and forward matrices', async () => {
  const f = [0.43607, 0.38515, 0.143, 0.22249, 0.71689, 0.06062, 0.01392, 0.0971, 0.71419]
  const file = makeDng({
    linear: 3,
    bits: 8,
    pixels: new Uint8Array(8 * 6 * 3).fill(64),
    extra: [
      [50778, 3, [17]],
      [50779, 3, [21]],
      [50722, 11, [1, 0, 0, 0, 1, 0, 0, 0, 1]],
      [50964, 11, f],
      [50965, 11, f],
      [50730, 3, [1]],
    ],
  })
  const r = await convert(file, { format: 'png' })
  expect(new Set(await sharp(r.bytes).raw().toBuffer())).toEqual(new Set([188]))
})

it('limits reads of large uncompressed strips and preserves packed 12-bit samples', async () => {
  const packed = makeDng({
    bits: 12,
    width: 2,
    height: 1,
    linear: 1,
    pixels: Uint8Array.of(0x12, 0x34, 0x56),
  })
  expect((await readPoint(packed, { x: 1, y: 0 })).value).toBe(0x456)
  const input = makeDng({ width: 512, height: 320 })
  let largest = 0
  const r = await convert(
    {
      size: input.length,
      async read(i, n) {
        largest = Math.max(largest, n)
        return input.subarray(i, i + n)
      },
    },
    { format: 'png', width: 32 },
  )
  expect(r.width).toBe(32)
  expect(largest).toBeLessThanOrEqual(262144)
})

it.each([{}, { linear: 1 }])('repairs bad samples before gain correction (%j)', async (mode) => {
  const pixels = new Uint8Array(48).fill(64)
  pixels[19] = pixels[47] = 0
  const file = makeDng({
    ...mode,
    bits: 8,
    pixels,
    extra: [
      [51008, 7, opcode(4, new Uint8Array(8))],
      [51009, 7, doubleGain()],
    ],
  })
  const result = await convert(file, { format: 'png' })
  expect(new Set(await sharp(result.bytes).raw().toBuffer())).toEqual(new Set([188]))
})

it('keeps the default DNG crop when the embedded JPEG is larger', async () => {
  const file = makeDng({
    width: 16,
    height: 12,
    preview: await sharp({ create: { width: 16, height: 12, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer(),
    extra: [
      [50719, 3, [4, 3]],
      [50720, 3, [8, 6]],
      [274, 3, [6]],
    ],
  })
  expect(await openImage(file).pixels()).toMatchObject({ width: 6, height: 8 })
  const region = { x: 1, y: 2, width: 3, height: 3 }
  expect((await preview(file, { region })).reader).toBe('purejsimage/codecs/dng-raw')
  const png = await convert(file, { format: 'png', region })
  const raw = await sharp(png.bytes).raw().toBuffer()
  expect([...(await openImage(file, { region }).pixels()).data]).toEqual([...raw])
  const jpeg = await convert(file, { format: 'png' }, { reader: 'purejsimage/codecs/dng-preview' })
  expect(jpeg).toMatchObject({ width: 12, height: 16 })
})

it('corrects radial shading in linear light before the default crop', async () => {
  const lens = new Uint8Array(56),
    v = new DataView(lens.buffer)
  v.setFloat64(0, 1)
  v.setFloat64(40, 0.5)
  v.setFloat64(48, 0.5)
  const file = () =>
    makeDng({
      width: 5,
      height: 5,
      linear: 1,
      bits: 8,
      pixels: new Uint8Array(25).fill(64),
      extra: [
        [51022, 7, opcode(3, lens)],
        [50719, 3, [1, 1]],
        [50720, 3, [3, 3]],
      ],
    })
  const { data } = await openImage(file()).pixels()
  // Center 64/255, corner 64/255 times (1 + 2/12.5).
  expect([data[12], data[0], data[24]]).toEqual([137, 147, 147])
  v.setFloat64(40, NaN)
  await expect(convert(file(), { format: 'png' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})

it('clips samples above white before interpolating nearby colors', async () => {
  const raw = new Uint8Array(48).fill(40)
  async function develop(value: number) {
    raw[18] = value
    const file = makeDng({ bits: 8, pixels: raw, extra: [[50717, 3, [100]]] })
    return (await openImage(file).pixels()).data
  }
  expect(await develop(255)).toEqual(await develop(100))
})

it('uses a smaller matching preview to guide exposure and ignores a reversed one', async () => {
  const pixels = Uint8Array.from({ length: 64 * 64 }, (_, i) => (i % 64 < 32 ? 8 : 32))
  async function camera(left: number, right: number) {
    const data = Buffer.from(
      Uint8Array.from({ length: 32 * 32 * 3 }, (_, i) => (i % 96 < 48 ? left : right)),
    )
    const preview = await sharp(data, { raw: { width: 32, height: 32, channels: 3 } })
      .jpeg()
      .toBuffer()
    const input = makeDng({ linear: 1, width: 64, height: 64, bits: 8, pixels, preview })
    const tags = new DataView(input.buffer)
    tags.setUint32(534, 32, true)
    tags.setUint32(546, 32, true)
    return input
  }
  const file = await camera(94, 169)
  const auto = await convert(file, { format: 'png' })
  const result = await sharp(auto.bytes).raw().toBuffer()
  expect(auto.width).toBe(64)
  expect(auto.report).toContain('guides brightness')
  expect(auto.report).toContain('A different picture can pass')
  expect(auto.report).toContain('Choose dng-raw for baseline exposure alone')
  expect(Math.abs((result[0] ?? 0) + (result[63 * 3] ?? 0) - 263)).toBeLessThanOrEqual(3)
  const base = await convert(file, { format: 'png' }, { reader: 'purejsimage/codecs/dng-raw' })
  const other = await convert(await camera(169, 94), { format: 'png' })
  expect(await sharp(other.bytes).raw().toBuffer()).toEqual(
    await sharp(base.bytes).raw().toBuffer(),
  )
  expect((await sharp(base.bytes).raw().toBuffer())[0]).toBe(50)
})

it('bounds 512 damaged radial corrections', async () => {
  const codec = await dngReader.display?.('dng-raw', {
    limits: inspectionLimits(undefined),
    candidates: [],
  })
  if (!codec) throw Error('Missing raw reader')
  let seed = 710
  for (let i = 0; i < 512; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const bytes = new Uint8Array(i % 2 ? 56 : 4 + (seed % 80))
    new DataView(bytes.buffer).setUint32(seed % (bytes.length - 3), seed)
    const file = makeDng({ extra: [[51022, 7, opcode(3, bytes)]] })
    try {
      const meta = await codec.metadata(new MemorySource(file), defaultImageLimits)
      if (meta.width !== 8 || meta.height !== 6) throw Error('Unexpected picture size')
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
}, 3000)

it('ignores a split preview when both halves have the same alternating levels', async () => {
  const data = Buffer.from(
    Uint8Array.from({ length: 32 * 32 * 3 }, (_, i) => (i % 96 < 48 ? 94 : 169)),
  )
  const preview = await sharp(data, { raw: { width: 32, height: 32, channels: 3 } })
    .jpeg()
    .toBuffer()
  for (const axis of ['x', 'y']) {
    const pixels = Uint8Array.from({ length: 256 * 256 }, (_, i) => {
      const x = i % 256
      const position = axis === 'x' ? x : i >> 8
      return x < 128 === (position % 2 === 0) ? 8 : 32
    })
    const input = makeDng({ linear: 1, width: 256, height: 256, bits: 8, pixels, preview })
    const tags = new DataView(input.buffer)
    tags.setUint32(534, 32, true)
    tags.setUint32(546, 32, true)
    const result = await openImage(input).pixels()
    expect([result.data[0], result.data[384]]).toEqual([50, 99])
  }
})

it('ignores a preview without the bands of the raw picture', async () => {
  const data = Buffer.from(
    Uint8Array.from({ length: 32 * 32 * 3 }, (_, i) => (i % 96 < 48 ? 94 : 169)),
  )
  const preview = await sharp(data, { raw: { width: 32, height: 32, channels: 3 } })
    .jpeg()
    .toBuffer()
  // The two halves agree with the preview, and only the bands of 16 rows do not.
  const pixels = Uint8Array.from(
    { length: 256 * 256 },
    (_, i) => (i % 256 < 128 ? 8 : 32) + ((i >> 8) % 32 < 16 ? 8 : -8),
  )
  const input = makeDng({ linear: 1, width: 256, height: 256, bits: 8, pixels, preview })
  const tags = new DataView(input.buffer)
  tags.setUint32(534, 32, true)
  tags.setUint32(546, 32, true)
  const result = await openImage(input).pixels()
  expect([result.data[0], result.data[384]]).toEqual([71, 110])
})

it('limits how often gain maps and polynomials visit the picture', async () => {
  // Each polynomial of degree 0 covers all 8 x 6 pixels.
  const polynomial = new Uint8Array(44)
  const view = new DataView(polynomial.buffer)
  for (const [i, value] of [0, 0, 6, 8, 0, 1, 1, 1].entries()) view.setUint32(4 * i, value)
  view.setFloat64(36, 0.5)
  const list = (count: number) => {
    const one = opcode(8, polynomial).slice(4)
    return [0, 0, 0, count, ...Array.from({ length: count }, () => one).flat()]
  }
  const file = (count: number) => makeDng({ extra: [[51009, 7, list(count)]] })
  expect(await convert(file(8), { format: 'png' })).toMatchObject({ width: 8, height: 6 })
  await expect(convert(file(9), { format: 'png' })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
    message: expect.stringContaining('Export a corrected preview'),
  })
})
it('stops comparing the brightness of a sensor picture when the signal is aborted', async () => {
  const preview = await sharp({
    create: { width: 64, height: 32, channels: 3, background: '#808080' },
  })
    .jpeg()
    .toBuffer()
  const [width, height] = [6144, 3072]
  const file = makeDng({ width, height, pixels: new Uint8Array(width * height * 2), preview })
  // The second directory starts at byte 512. Give it the size of the small preview.
  const view = new DataView(file.buffer)
  view.setUint32(512 + 2 + 12 + 8, 64, true)
  view.setUint32(512 + 2 + 24 + 8, 32, true)
  const control = new AbortController()
  const reason = new Error('Closed by the person')
  let read = 0
  // This source never waits, so the timer needs a turn.
  const source = {
    size: file.length,
    async read(offset: number, length: number) {
      // Only the pixels. Everything before them can wait for other things.
      if (offset > 200_000 && length > 100_000) {
        if (!read) setTimeout(() => control.abort(reason))
        read += length
      }
      return file.subarray(offset, offset + length)
    },
  }
  await expect(convert(source, { format: 'png' }, { signal: control.signal })).rejects.toBe(reason)
  // The comparison alone reads the whole file.
  expect(read).toBeLessThan(file.length / 2)
})

it('stops decoding a JPEG XL tile when the signal is aborted', async () => {
  // FFmpeg 8.0 with libjxl, 2048 x 2048 gray pixels without loss.
  const pixels = Buffer.from(
    'ff0afa3f014171230802010034000000400004400004400004400004400004400004400004400004' +
      '40000440000440000440000440000440000440000440000440000440000440000440000440000440' +
      '0004400004400004400004400004400004400004400004400004400004400004004b2824c64541c2' +
      '0c142d14e80003030303030303030303030303030303030303030303030303030303030303030303' +
      '030303030303030303030303030303030303030303030303030303030303',
    'hex',
  )
  const file = makeDng({ width: 2048, height: 2048, bits: 8, compression: 52546, pixels })
  const control = new AbortController()
  const reason = new Error('Closed by the person')
  let reads = 0
  const source = {
    size: file.length,
    async read(offset: number, length: number) {
      // The first read is for the headers and the second for the tile.
      if (length === file.length && ++reads === 2) setTimeout(() => control.abort(reason), 100)
      return file.subarray(offset, offset + length)
    },
  }
  // Loading the decoder waits, and a timer could fire there.
  await import('../src/codecs/jpegxl-codec-decoder.ts')
  const start = process.cpuUsage()
  await expect(convert(source, { format: 'png' }, { signal: control.signal })).rejects.toBe(reason)
  const { user, system } = process.cpuUsage(start)
  // The whole tile takes about two seconds.
  expect(user + system).toBeLessThan(1_000_000)
})

it('stops between two developed rows of the same DNG strip', async () => {
  const codec = await dngReader.display?.('dng-raw', {
    limits: inspectionLimits(undefined),
    candidates: [],
  })
  if (!codec?.createDecoder) throw Error('Missing raw reader')
  const decoder = await codec.createDecoder(new MemorySource(sensor), defaultImageLimits)
  const control = new AbortController()
  const rows = decoder.decode({ signal: control.signal })[Symbol.asyncIterator]()
  expect((await rows.next()).done).toBe(false)
  control.abort(new Error('Stop after one row'))
  await expect(rows.next()).rejects.toBe(control.signal.reason)
})

it('stops between sensor bands from one Deflate strip', async () => {
  const file = makeDng({
    height: 65,
    compression: 8,
    pixels: deflateSync(new Uint8Array(8 * 65 * 2)),
  })
  const doc = await dngReader.open({ primary: { id: 'primary', source: new MemorySource(file) } })
  const dataset = await doc.openDataset('raw')
  const control = new AbortController()
  const rows = dataset
    .readPlane({ displayAxes: ['x', 'y'], fixedIndices: [], signal: control.signal })
    [Symbol.asyncIterator]()
  expect((await rows.next()).done).toBe(false)
  control.abort(new Error('Stop after one band'))
  await expect(rows.next()).rejects.toBe(control.signal.reason)
})
