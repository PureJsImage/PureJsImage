import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import type { FileRequest } from '../src/blocks/results/file.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import { createImageLibrary } from '../src/index.ts'
import type { Change } from '../src/programs/types.ts'
import { scientificPaletteTable } from '../src/scientific/palettes.ts'
import { type ImageSink, Uint8ArraySink } from '../src/sink.ts'
import { answerOf, npyFile, npyPlane, pixelsOf } from './helpers/engine-job.ts'
import { tiff } from './support/programs/files.ts'
import { readNpy, readTiff } from './support/programs/read-values.ts'

const images = createImageLibrary(allCodecs)
const wide = 40
const high = 30
const colors = Uint8Array.from(
  { length: wide * high * 3 },
  (_, i) => (i * 37 + Math.floor(i / 7) * 11) % 251,
)
const colorPng = () =>
  sharp(colors, { raw: { width: wide, height: high, channels: 3 } })
    .png()
    .toBuffer()

describe('component', () => {
  it('keeps one value of each pixel without changing it', async () => {
    const png = await colorPng()
    for (const index of [0, 2]) {
      const { data, components } = await pixelsOf(png, [{ component: { index } }])
      expect(data).toEqual(colors.filter((_, i) => i % 3 === index))
      expect(components.map(({ id }) => id)).toEqual([['red', 'green', 'blue'][index]])
    }
    await expect(pixelsOf(png, [{ component: { index: 3 } }])).rejects.toThrow(
      /Step 1 \(component\).*no component 3\. Choose one of: 0 \(red\), 1 \(green\), 2 \(blue\)/u,
    )
  })

  it('leaves an image with one value as it is, and names the block for other words', async () => {
    const file = npyFile(2, BigInt64Array.of(2n ** 60n + 1n, -5n))
    const { data } = await pixelsOf(file, [{ component: { index: 0 } }], npyPlane)
    expect(data).toEqual(BigInt64Array.of(2n ** 60n + 1n, -5n))
    await expect(pixelsOf(file, [{ band: { index: 0 } }], npyPlane)).rejects.toThrow(
      /There is no block "band"\. Use "component"/u,
    )
  })
})

describe('resize', () => {
  /** Averages written out in the simplest way. A sample belongs to the pixel that holds its middle. */
  function averages(values: ArrayLike<number>, from: number, width: number, height: number) {
    const tall = values.length / from
    return Float64Array.from({ length: width * height }, (_, at) => {
      const inside = (middle: number, i: number, step: number) =>
        middle > i * step && middle <= (i + 1) * step
      let sum = 0
      let count = 0
      for (let y = 0; y < tall; y++)
        for (let x = 0; x < from; x++) {
          const value = values[y * from + x] ?? Number.NaN
          if (Number.isNaN(value)) continue
          if (!inside(x + 0.5, at % width, from / width)) continue
          if (!inside(y + 0.5, Math.floor(at / width), tall / height)) continue
          sum += value
          count++
        }
      return sum / count
    })
  }
  const expectClose = (actual: ArrayLike<number>, expected: ArrayLike<number>) => {
    expect(actual.length).toBe(expected.length)
    for (let i = 0; i < expected.length; i++)
      if (Number.isNaN(expected[i])) expect(actual[i]).toBeNaN()
      else expect(Math.abs((actual[i] ?? 0) - (expected[i] ?? 0)), `sample ${i}`).toBeLessThan(1e-4)
  }

  it.each([
    { width: 23, height: 17 },
    { width: 7, height: 5 },
  ])('averages the samples that are present, $width x $height', async (box) => {
    const values = Float32Array.from({ length: 61 * 47 }, (_, i) =>
      (i * 7919) % 13 === 0 ? Number.NaN : ((i * 7919) % 1009) - 500,
    )
    // One output pixel without any sample stays missing.
    for (let y = 0; y < 12; y++) values.fill(Number.NaN, y * 61, y * 61 + 12)
    const file = npyFile(61, values)
    const steps = [{ resize: { ...box, fit: 'fill' } }]
    const result = await pixelsOf(file, steps, npyPlane)
    expect(result).toMatchObject(box)
    expect(result.data).toBeInstanceOf(Float32Array)
    expectClose(result.data as Float32Array, averages(values, 61, box.width, box.height))
    expect(result.data[0]).toBeNaN()
    for (const size of [16, 64])
      expect((await pixelsOf(file, steps, npyPlane, { size })).data).toEqual(result.data)
  })

  it('gives the share of marked pixels for a mask, and keeps the numbers of objects', async () => {
    const marks = Uint8Array.from({ length: 24 * 24 }, (_, i) => (i % 24 < 3 ? 1 : 0))
    const file = npyFile(24, marks)
    const share = await pixelsOf(file, [{ resize: { width: 4 } }], { ...npyPlane, kind: 'mask' })
    expect([...share.data.slice(0, 4)]).toEqual([0.5, 0, 0, 0])
    const program = [{ threshold: { above: 0.5 } }, { resize: { width: 4 } }]
    expect((await pixelsOf(file, program, npyPlane)).data).toEqual(share.data)
    await expect(pixelsOf(file, [...program, { objects: {} }], npyPlane)).rejects.toThrow(
      /threshold/u,
    )
    const numbers = Uint32Array.from({ length: 24 * 24 }, (_, i) => (i % 24 < 12 ? 7 : 900))
    const labels = npyFile(24, new Uint16Array(numbers))
    const nearest = await pixelsOf(labels, [{ resize: { width: 3 } }], {
      ...npyPlane,
      kind: 'labels',
    })
    expect([...nearest.data.slice(0, 3)]).toEqual([7, 900, 900])
  })

  it('never enlarges, cuts from the center and adds a border', async () => {
    const values = Float32Array.from({ length: 40 * 20 }, (_, i) => i % 40)
    const file = npyFile(40, values)
    const run = (resize: object) => pixelsOf(file, [{ resize }], npyPlane)
    expect(await run({ width: 400 })).toMatchObject({ width: 40, height: 20 })
    expect((await run({ width: 400 })).data).toEqual(values)
    const cover = await run({ width: 5, height: 5, fit: 'cover' })
    expect([...cover.data.slice(0, 5)]).toEqual([9.5, 13.5, 17.5, 21.5, 25.5])
    const contain = await run({ width: 10, height: 9, fit: 'contain' })
    expect(contain).toMatchObject({ width: 10, height: 9 })
    expect([...contain.data.slice(0, 10)].every(Number.isNaN)).toBe(true)
    expect([...contain.data.slice(20, 23)]).toEqual([1.5, 5.5, 9.5])
    await expect(run({})).rejects.toThrow(/Set "width" or "height", or both/u)
    await expect(run({ width: 4, fit: 'cover' })).rejects.toThrow(/needs both/u)
  })

  it('keeps positions and areas in full-resolution pixels', async () => {
    const values = new Uint8Array(96 * 96)
    for (let y = 48; y < 72; y++) values.fill(200, y * 96 + 24, y * 96 + 48)
    const file = npyFile(96, values)
    const table = async (resize: object) => {
      const steps = [{ resize }, { threshold: { above: 100 } }, { objects: {} }]
      const { value } = await answerOf(file, steps, { kind: 'table' }, npyPlane)
      if (!('columns' in value)) throw Error('There is no table')
      const [row] = value.rows()
      return [row?.area, row?.x, row?.y]
    }
    const full = await table({ width: 96 })
    expect(full[0]).toBe(576)
    expect(await table({ width: 48 })).toEqual(full)
    expect(await table({ width: 8 })).toEqual(full)
    expect(await table({ width: 8, height: 4, fit: 'cover' })).toEqual(full)
    expect(await table({ width: 8, height: 12, fit: 'contain' })).toEqual(full)
  })

  it('gives a photo the same pixels as resize() of the pipeline', async () => {
    const photo = await sharp(colors, { raw: { width: wide, height: high, channels: 3 } })
      .resize(320, 240)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    for (const resize of [
      { width: 45 },
      { height: 100 },
      { width: 50, height: 60, fit: 'cover' },
      { width: 50, height: 90, fit: 'contain', background: '#ff8000' },
    ] as const) {
      const expected = await images.open(photo).then((image) =>
        image
          .autoOrient()
          .resize({ ...resize, withoutEnlargement: true })
          .toRaw(),
      )
      const result = await pixelsOf(photo, [{ resize }])
      expect(result).toMatchObject({ width: expected.width, height: expected.height })
      expect(result.data).toEqual(new Uint8Array(expected.data))
    }
    const region = { x: 50, y: 20, width: 100, height: 150 }
    const cropped = await images
      .open(photo)
      .then((image) => image.autoOrient().crop(region).resize({ width: 30 }).toRaw())
    const steps = [{ region }, { resize: { width: 30 } }]
    expect((await pixelsOf(photo, steps)).data).toEqual(new Uint8Array(cropped.data))
    const opened = await pixelsOf(photo, steps.slice(1), { region })
    expect(opened.data).toEqual(new Uint8Array(cropped.data))
  })

  it('does not let a transparent pixel color its neighbours', async () => {
    const data = Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) =>
      Math.floor(i / 4) % 2 ? ([0, 255, 0, 0][i % 4] ?? 0) : ([200, 10, 30, 255][i % 4] ?? 0),
    )
    const png = await sharp(data, { raw: { width: 64, height: 64, channels: 4 } })
      .png()
      .toBuffer()
    // A step before it sends the pixels through the average of the engine.
    const outline = [{ gray: {} }, { resize: { width: 8 } }]
    expect((await pixelsOf(png, outline)).width).toBe(8)
    const mixed = await pixelsOf(png, [{ resize: { width: 32 } }])
    expect(mixed.data[3]).toBeGreaterThan(100)
    expect(mixed.data[0]).toBeGreaterThan(190)
  })
})

describe('file', () => {
  /** Heights with two missing samples. The first row is far from the rest. */
  const heights = Float32Array.from({ length: 50 * 40 }, (_, i) =>
    i < 10 ? 9000 : i === 777 || i === 778 ? Number.NaN : (i * 7919) % 2003,
  )
  const file = npyFile(50, heights)
  const write = async (
    data: Parameters<typeof answerOf>[0],
    options: FileRequest,
    select: SourceOptions = npyPlane,
    steps: readonly unknown[] = [],
  ) => {
    const { value } = await answerOf(data, steps, { kind: 'file', ...options }, select)
    if (!('output' in value)) throw Error('There is no file')
    return value
  }
  const read = async (bytes: Uint8Array | undefined, channels: 'gray' | 'rgb') => {
    const picture = sharp(bytes).removeAlpha()
    return channels === 'gray'
      ? picture.extractChannel(0).raw().toBuffer()
      : picture.toColourspace('srgb').raw().toBuffer()
  }
  const codes = ({ changes }: { changes: readonly Change[] }) => changes.map(({ code }) => code)

  it('writes the five picture formats, and the finished options give the same file', async () => {
    for (const options of [
      { format: 'png' },
      { format: 'jpeg', quality: 95 },
      { format: 'webp', quality: 95 },
      { format: 'webp', lossless: true },
      { format: 'avif', quality: 90 },
      { format: 'gif' },
    ] as const) {
      const made = await write(file, { range: 'auto', ...options })
      const { format, channels } = await sharp(made.bytes).metadata()
      expect(format === 'heif' ? 'avif' : format).toBe(options.format)
      // Three equal channels only make a gray JPEG larger.
      if (format === 'jpeg') expect(channels).toBe(1)
      const { range } = made.output
      if (!Array.isArray(range)) throw Error('The range is missing')
      const values = [...heights].filter((v) => !Number.isNaN(v)).sort((a, b) => a - b)
      const at = (share: number) => values[Math.round(share * (values.length - 1))]
      expect(range).toEqual([at(0.01), at(0.99)])
      expect((await write(file, made.output)).bytes).toEqual(made.bytes)
      expect(codes(made)).toEqual(['VALUES_TO_COLORS', 'PRECISION_REDUCED', 'UNITS_DROPPED'])
      const outside = values.filter((v) => v < range[0] || v > range[1]).length
      expect(made.changes[0]?.message).toBe(
        `Values from ${range.join(' to ')} are shown as black to white. ${Number(((100 * outside) / values.length).toFixed(1))}% of the samples lie outside.`,
      )
    }
  })

  it('shows a range in the unit of the samples, with a palette and a color for no value', async () => {
    const range = [0, 1000] as const
    const gray = (value: number) => Math.max(0, Math.min(255, Math.round((value / 1000) * 255)))
    const plain = await write(file, { range })
    const expected = Uint8Array.from(heights, (v) => (Number.isNaN(v) ? 0 : gray(v)))
    expect(new Uint8Array(await read(plain.bytes, 'gray'))).toEqual(expected)
    const table = scientificPaletteTable('viridis')
    const colored = await write(file, { range, palette: 'viridis', background: '#ff8000' })
    const wanted = Uint8Array.from(
      [...heights].flatMap((v) => {
        const at = 3 * gray(v)
        return Number.isNaN(v) ? [255, 128, 0] : [...table.subarray(at, at + 3)]
      }),
    )
    expect(new Uint8Array(await read(colored.bytes, 'rgb'))).toEqual(wanted)
    const png = await colorPng()
    await expect(write(png, { palette: 'magma' }, {})).rejects.toThrow(/Add gray or component/u)
    const brighter = await write(png, { range: [0, 100] }, {})
    expect(new Uint8Array(await read(brighter.bytes, 'rgb'))).toEqual(
      colors.map((v) => Math.min(255, Math.round(2.55 * v))),
    )
  })

  it('keeps the numbers in NPY, TIFF and COG', async () => {
    for (const format of ['npy', 'tiff', 'cog'] as const) {
      const { bytes, size, changes } = await write(file, { format })
      if (!bytes) throw Error('There are no bytes')
      expect(size).toBe(bytes.length)
      const back = (format === 'npy' ? readNpy : readTiff)(bytes)
      expect(back).toMatchObject({ width: 50, height: 40, channels: 1, type: 'float32' })
      expect(Float32Array.from(back.data)).toEqual(heights)
      expect(changes).toEqual([])
    }
    await expect(write(file, { format: 'npy', range: 'auto' })).rejects.toThrow(/no effect/u)
  })

  it('keeps the opacity next to 16-bit samples, and counts no sample as missing', async () => {
    const gray = Uint16Array.of(100, 65535, 220, 30000, 300, 0)
    const pairs = tiff({
      ...{ width: 3, height: 1, channels: 2, type: 'uint16' },
      sample: (x, _y, c) => gray[2 * x + c] ?? 0,
    })
    const pixels = async (bytes: Uint8Array | undefined) => [
      ...(await sharp(bytes).raw().toBuffer()),
    ]
    const shown = await write(pairs, { range: [100, 300] }, {})
    expect(await pixels(shown.bytes)).toEqual([0, 0, 0, 255, 153, 153, 153, 117, 255, 255, 255, 0])
    const outside = await write(pairs, { range: [200, 300] }, {})
    expect(outside.changes[0]?.message).toBe(
      'Values from 200 to 300 are shown as black to white. 33.3% of the samples lie outside.',
    )
    const automatic = await write(pairs, { range: 'auto', palette: 'viridis' }, {})
    expect(automatic.output.range).toEqual([100, 300])
    const table = scientificPaletteTable('viridis')
    expect((await pixels(automatic.bytes)).slice(8)).toEqual([...table.subarray(765, 768), 0])

    const colors16 = Uint16Array.of(65535, 0, 400, 65535, 1000, 2000, 3000, 9)
    const wide = tiff({
      ...{ width: 2, height: 1, channels: 4, type: 'uint16' },
      sample: (x, _y, c) => colors16[4 * x + c] ?? 0,
    })
    const deep = await write(wide, { format: 'png' }, {})
    expect(deep.changes).toEqual([])
    const { data } = await (await images.open(deep.bytes ?? new Uint8Array())).toRaw()
    expect(Array.from(data, Number)).toEqual([...colors16])
  })

  it('writes to a sink in order, and stays below a byte limit', async () => {
    const png = await colorPng()
    for (const options of [
      { format: 'png' },
      { format: 'tiff' },
      { format: 'webp', maxBytes: 900 },
    ] as const) {
      const memory = new Uint8ArraySink()
      let closed = 0
      const sink: ImageSink = {
        write: (chunk) => memory.write(chunk),
        patch: (offset, bytes) => memory.patch(offset, bytes),
        async close() {
          closed++
        },
        abort: (reason) => memory.abort(reason),
      }
      const written = await write(png, { ...options, sink }, {})
      expect(written.bytes).toBeUndefined()
      expect(closed).toBe(1)
      const bytes = memory.toUint8Array()
      expect(bytes).toHaveLength(written.size)
      expect(Buffer.compare(bytes, (await write(png, options, {})).bytes ?? new Uint8Array())).toBe(
        0,
      )
      if ('maxBytes' in options) {
        expect(bytes.length).toBeLessThanOrEqual(900)
        expect(written.quality).toBeLessThan(82)
      }
    }
  })
})
