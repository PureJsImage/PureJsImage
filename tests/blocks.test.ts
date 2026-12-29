import { mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { builtIn } from '../src/blocks/check.ts'
import {
  type Chain,
  defineBlock,
  describeBlocks,
  openImage,
  type Program,
  run,
  StepError,
  type Table,
} from '../src/blocks/index.ts'
import { openImage as openPath, run as runPath } from '../src/blocks/node.ts'
import type { BlockOptions } from '../src/blocks/options.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createImageLibrary } from '../src/index.ts'
import { extract, inspect } from '../src/inspect/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import type { ImageSource } from '../src/source.ts'
import { pciBytes } from './helpers/pcidsk.ts'
import { zarrV3ArrayMetadata, zarrV3GroupMetadata } from './helpers/zarr-metadata-fixtures.ts'
import { pageExample } from './support/page-example.ts'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])

/** Smooth hills with some noise. The same numbers every time. */
function hills(width: number, height: number) {
  const values = new Float32Array(width * height)
  let seed = 7
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      seed = (seed * 48271) % 2147483647
      const wave = Math.sin(x / 9) * Math.cos(y / 13) + Math.sin((x + 2 * y) / 31)
      values[y * width + x] = 100 + 40 * wave + (seed / 2147483647) * 30
    }
  return values
}
const gsf = (width: number, height: number, values = hills(width, height)) =>
  encodeGsf({ width, height, values, xReal: width / 1e6, yReal: height / 1e6, xyUnit: 'm' })

// Plain whole-image versions of the operations. They share no code with the library.
function plainBlur(values: ArrayLike<number>, width: number, height: number, sigma: number) {
  // Like scikit-image: four sigma, and the edge is repeated.
  const radius = Math.round(4 * sigma)
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)),
  )
  const total = kernel.reduce((sum, item) => sum + item, 0)
  const pass = (input: ArrayLike<number>, dx: number, dy: number) =>
    Float64Array.from({ length: width * height }, (_, at) => {
      const x = at % width
      const y = Math.floor(at / width)
      let sum = 0
      for (let i = -radius; i <= radius; i++) {
        const column = Math.max(0, Math.min(width - 1, x + i * dx))
        const row = Math.max(0, Math.min(height - 1, y + i * dy))
        sum += (input[row * width + column] ?? 0) * (kernel[i + radius] ?? 0)
      }
      return sum / total
    })
  return pass(pass(values, 1, 0), 0, 1)
}

function plainObjects(mask: ArrayLike<number | boolean>, width: number, height: number) {
  const seen = new Uint8Array(width * height)
  const found: string[] = []
  for (let start = 0; start < seen.length; start++) {
    if (!mask[start] || seen[start]) continue
    seen[start] = 1
    const stack = [start]
    let [left, top, right, bottom, count] = [width, height, 0, 0, 0]
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      const x = at % width
      const y = Math.floor(at / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      count++
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const next = (y + dy) * width + x + dx
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
          if (!mask[next] || seen[next]) continue
          seen[next] = 1
          stack.push(next)
        }
    }
    found.push([left, top, right - left + 1, bottom - top + 1, count].join())
  }
  return found.sort()
}
const boxes = (table: Table) =>
  table
    .rows()
    .map((r) => [r.x, r.y, r.width, r.height, r.area].join())
    .sort()

/** Count the bytes that are read, to see how often a file is decoded. */
function counted(data: Uint8Array) {
  const source = {
    bytes: 0,
    offsets: [0],
    size: data.length,
    async read(offset: number, length: number) {
      const part = data.slice(offset, offset + length)
      source.bytes += part.length
      source.offsets.push(offset)
      return part
    },
  } satisfies ImageSource & { bytes: number; offsets: number[] }
  return source
}

/** An uncompressed 16-bit TIFF in one strip, or in square tiles with this side. */
function tiff(width: number, height: number, values: ArrayLike<number>, side?: number) {
  const across = side ?? width
  const down = side ?? height
  const columns = Math.ceil(width / across)
  const parts = columns * Math.ceil(height / down)
  const bytes = across * down * 2
  const tags: [number, number, number, number][] = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, 1, 16],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    ...(side ? [] : [[273, 4, 1, 0] satisfies [number, number, number, number]]),
    [277, 3, 1, 1],
    ...(side
      ? ([
          [322, 4, 1, side],
          [323, 4, 1, side],
          [324, 4, parts, 0],
          [325, 4, parts, 0],
        ] satisfies [number, number, number, number][])
      : ([
          [278, 4, 1, height],
          [279, 4, 1, bytes],
        ] satisfies [number, number, number, number][])),
  ]
  const lists = 8 + 2 + tags.length * 12 + 4
  const start = lists + 8 * parts
  const data = new Uint8Array(start + parts * bytes)
  const view = new DataView(data.buffer)
  view.setUint32(0, 0x49492a00)
  view.setUint32(4, 8, true)
  view.setUint16(8, tags.length, true)
  for (const [i, [tag, type, count, value]] of tags.entries()) {
    const at = 10 + i * 12
    view.setUint16(at, tag, true)
    view.setUint16(at + 2, type, true)
    view.setUint32(at + 4, count, true)
    const list = tag === 325 ? lists + 4 * parts : tag === 324 ? lists : start
    const offset = tag === 273 || tag === 324 || (tag === 325 && parts > 1)
    view.setUint32(at + 8, offset ? (parts > 1 ? list : start) : tag === 325 ? bytes : value, true)
  }
  for (let i = 0; i < parts; i++) {
    view.setUint32(lists + 4 * i, start + i * bytes, true)
    view.setUint32(lists + 4 * (parts + i), bytes, true)
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const part = Math.floor(y / down) * columns + Math.floor(x / across)
      const at = (y % down) * across + (x % across)
      view.setUint16(start + part * bytes + 2 * at, Math.round(values[y * width + x] ?? 0), true)
    }
  return data
}

/** A color picture. Red holds the hills, green the column and blue the row. */
function photo(width: number, height: number) {
  const data = new Uint8Array(width * height * 3)
  const values = hills(width, height)
  for (let i = 0; i < values.length; i++) {
    data[i * 3] = values[i] ?? 0
    data[i * 3 + 1] = (i % width) % 256
    data[i * 3 + 2] = Math.floor(i / width) % 256
  }
  return images.fromRaw(data, { width, height, format: 'rgb8' }).png().toBuffer()
}

/** The same picture in gray, with integer arithmetic. */
function photoGray(width: number, height: number) {
  return Float64Array.from(hills(width, height), (value, i) => {
    const [red, green, blue] = [Math.floor(value), (i % width) % 256, Math.floor(i / width) % 256]
    return Math.floor((2126 * red + 7152 * green + 722 * blue + 5000) / 10000)
  })
}

describe('chains', () => {
  it('finds the same objects as a plain whole-image search, tile by tile', async () => {
    const [width, height] = [700, 540]
    const values = hills(width, height)
    const chain = (await openImage(gsf(width, height, values)))
      .blur({ sigma: 2 })
      .threshold({ above: 130 })
      .objects()
    const table = await chain.table()
    const smooth = plainBlur(values, width, height, 2)
    const expected = plainObjects(
      smooth.map((value) => Number(value > 130)),
      width,
      height,
    )
    expect(expected.length).toBeGreaterThan(20)
    expect(boxes(table)).toEqual(expected)
    // One pixel is one square micrometre.
    expect(table.columns.find(({ name }) => name === 'physicalArea')?.unit).toBe('m²')
    for (const row of table.rows())
      expect(row.physicalArea).toBeCloseTo((row.area ?? 0) * 1e-12, 18)

    const program = JSON.parse(JSON.stringify(chain))
    expect(program).toEqual({
      version: 1,
      library: expect.stringMatching(/^\d+\.\d+\.\d+$/u),
      steps: [{ blur: { sigma: 2 } }, { threshold: { above: 130 } }, { objects: {} }],
    })
    const again = await run(gsf(width, height, values), program)
    expect(await again.table()).toEqual(table)
    // A result carries the program that made it, with the defaults written down.
    expect(table.program.steps[2]).toEqual({ objects: { connectivity: 8 } })
    expect(await run(gsf(width, height, values), table.program).table()).toEqual(table)
    expect(again.toJSON()).toEqual(program)
  })

  it('counts positions from the source image after any crop, so a row is the next region', async () => {
    const [width, height] = [600, 400]
    const file = gsf(width, height)
    const image = await openImage(file)
    const find = (chain: Chain) => chain.threshold({ above: 150 }).objects()
    const area = { x: 211, y: 97, width: 300, height: 280 }
    const cropped = await find(image.region(area)).table()
    // A crop in open, one region and two nested regions give the same rows.
    const opened = await find(await openImage(file, { region: area })).table()
    expect(opened.rows()).toEqual(cropped.rows())
    const nested = image.region({ x: 100, y: 50, width: 450, height: 340 }).region(area)
    const twice = await find(nested).table()
    expect(boxes(twice)).toEqual(boxes(cropped))
    for (const [i, value] of [...twice.column('physicalCentroidY')].entries())
      expect(value).toBeCloseTo(cropped.row(i).physicalCentroidY ?? 0, 12)
    const mask = hills(width, height).map((value, i) => {
      const x = i % width
      const y = Math.floor(i / width)
      return Number(
        value > 150 && x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + 280,
      )
    })
    expect(boxes(cropped)).toEqual(plainObjects(mask, width, height))

    const row = cropped.rows().find((item) => (item.area ?? 0) > 100)
    if (!row) throw new Error('Expected one large object')
    const { region, data } = await image.region(row).pixels()
    expect(region).toEqual({ x: row.x, y: row.y, width: row.width, height: row.height })
    expect(data[0]).toBe(hills(width, height)[row.y * width + row.x])
    // Physical positions are those of the uncropped image. Pixel 0 starts at 0 m.
    expect(row.physicalCentroidX).toBeCloseTo((row.centroidX ?? 0) * 1e-6, 9)
    expect(row.physicalCentroidY).toBeCloseTo((row.centroidY ?? 0) * 1e-6, 9)
    const statistics = (await image.region(area).statistics().table()).row(0)
    expect(statistics).toMatchObject({ ...area, count: 300 * 280 })
  })

  it('reports full-resolution positions from a smaller level', async () => {
    const shapes = [
      [48, 64],
      [24, 32],
    ] as const
    const input = zarrV3GroupMetadata({
      ome: {
        version: '0.5',
        multiscales: [
          {
            axes: [
              { name: 'y', type: 'space', unit: 'micrometer' },
              { name: 'x', type: 'space', unit: 'micrometer' },
            ],
            datasets: shapes.map((_, level) => ({
              path: String(level),
              coordinateTransformations: [{ type: 'scale', scale: [2 ** level, 2 ** level] }],
            })),
          },
        ],
      },
    })
    // One bright block covers x 20 to 31 and y 8 to 15 at full resolution.
    const companions = shapes.flatMap(([height, width], level) => [
      {
        name: `${level}/zarr.json`,
        input: zarrV3ArrayMetadata({
          shape: [height, width],
          chunkShape: [height, width],
          dimensionNames: ['y', 'x'],
        }),
      },
      {
        name: `${level}/c/0/0`,
        input: Uint8Array.from({ length: width * height }, (_, i) => {
          const x = (i % width) << level
          const y = Math.floor(i / width) << level
          return x >= 20 && x < 32 && y >= 8 && y < 16 ? 200 : 10
        }),
      },
    ])
    const options = { name: 'zarr.json', reader: 'ome-zarr', companions }
    const rows = await Promise.all(
      [0, 1].map(async (level) => {
        const chain = (await openImage(input, { ...options, level }))
          .threshold({ above: 99 })
          .objects()
        return (await chain.table()).row(0)
      }),
    )
    const box = { x: 20, y: 8, width: 12, height: 8, area: 96 }
    expect(rows[0]).toMatchObject({ ...box, centroidX: 26, centroidY: 12 })
    // Areas count full-resolution pixels too.
    expect(rows[1]).toMatchObject({ ...box, centroidX: 26, centroidY: 12 })
    expect(rows[1]?.physicalArea).toBeCloseTo(rows[0]?.physicalArea ?? 0)
    const small = (await openImage(input, { ...options, level: 1 })).region({ ...box })
    expect(await small.pixels()).toMatchObject({
      width: 6,
      height: 4,
      region: { x: 20, y: 8, width: 12, height: 8 },
      data: new Uint8Array(24).fill(200),
    })
    // An uneven rectangle grows to the pixels it touches.
    expect((await small.region({ x: 21, y: 9, width: 2, height: 1 }).pixels()).region).toEqual({
      x: 20,
      y: 8,
      width: 4,
      height: 2,
    })
  })

  it('accepts a reader that returns a small view of a large buffer', async () => {
    const chain = await openImage(pciBytes('BAND'), { name: 'grid.pix' })
    const { data } = await chain.pixels()
    expect(Array.from(data.subarray(0, 2), Number)).toEqual([1, 8])
    expect((await chain.statistics().table()).row(0).count).toBe(data.length)
  })

  it('branches without changing the first chain', async () => {
    const image = await openImage(gsf(40, 30))
    const smooth = image.blur({ sigma: 1 })
    const [a, b] = [smooth.threshold({ above: 120 }), smooth.statistics()]
    expect(image.toJSON().steps).toEqual([])
    expect(smooth.toJSON().steps).toHaveLength(1)
    expect(a.toJSON().steps).toHaveLength(2)
    expect(await b.table()).toMatchObject({ rowCount: 1 })
  })
})

describe('changes to objects outside a chain', () => {
  const [width, height] = [64, 48]
  const data = () => gsf(width, height)
  const area = { x: 8, y: 8, width: 32, height: 24 }

  it('saves a copy that can be edited without changing the chain', async () => {
    const chain = (await openImage(data(), { region: area }))
      .blur({ sigma: 1 })
      .threshold({ above: 99 })
    const text = JSON.stringify(chain)
    const before = (await chain.pixels()).data
    // The types say read-only. JavaScript callers edit it anyway.
    const saved: { open: object; steps: object[] } = JSON.parse('{"open":{},"steps":[]}')
    Object.assign(saved, chain.toJSON())
    saved.steps[1] = { threshold: { above: 200 } }
    Object.assign(Object.values(saved.steps[0] ?? {})[0], { sigma: 9 })
    Object.assign(saved.open, { region: { ...area, x: 0 } })
    saved.steps.push({ statistics: {} })
    expect(JSON.stringify(chain)).toBe(text)
    expect(JSON.stringify(chain.objects())).toContain('"above":99')
    expect((await chain.pixels()).data).toEqual(before)
    expect((await (await run(data(), JSON.parse(text))).pixels()).data).toEqual(before)
  })

  it('keeps the options that were passed to open and run', async () => {
    const at = { x: 8, y: 8, width: 32, height: 24 }
    const limits = { maxWorkingBytes: 16 * 1024 * 1024 }
    const companions: File[] = []
    // Browser frameworks wrap such objects in proxies.
    const region = new Proxy(at, {})
    const options = { name: 'map.gsf', dataset: 0, region, limits, companions }
    const opened = await openImage(data(), options)
    const program = {
      version: 1 as const,
      open: { region: at },
      steps: [{ threshold: { above: 99 } }],
    }
    const ran = await run(data(), program, { limits })
    const results = async () => [
      JSON.stringify([opened, ran]),
      await opened.pixels(),
      await ran.pixels(),
    ]
    const before = await results()
    at.x = 0
    limits.maxWorkingBytes = 1
    companions.push(new File([], 'other.gsf'))
    Object.assign(options, { name: 'x.png', dataset: 7 })
    program.steps[0] = { threshold: { above: 0 } }
    expect(await results()).toEqual(before)
  })

  it('keeps the name and input of each companion', async () => {
    const header = new TextEncoder().encode(
      'ENVI\nsamples = 2\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n',
    )
    const entry = { name: 'map.dat', input: Uint8Array.of(3, 5) }
    const file = new File([entry.input], 'map.dat')
    const chains = await Promise.all(
      [entry, file].map((item) => openImage(header, { name: 'map.hdr', companions: [item] })),
    )
    Object.assign(entry, { name: 'other.dat', input: Uint8Array.of(9, 9) })
    for (const chain of chains) expect((await chain.pixels()).data).toEqual(Uint8Array.of(3, 5))
  })

  it('describes a color as text, for tools that read JSON Schema and for the types', () => {
    const color: BlockOptions<'outline'>['color'] = '#ff8800'
    const { properties } = describeBlocks().find(({ name }) => name === 'outline')?.parameters ?? {}
    expect(properties?.color).toMatchObject({ type: 'string', default: '#00ff00' })
    expect(color).toMatch(new RegExp(String(properties?.color?.pattern), 'u'))
    expect('orange').not.toMatch(new RegExp(String(properties?.color?.pattern), 'u'))
  })

  it('checks steps by its own rules after a description or definition is changed', async () => {
    const image = await openImage(data())
    // @ts-expect-error The command takes a name, so people try it here too.
    expect(() => describeBlocks('blur')).toThrow('describeBlocks takes a list of your own blocks.')
    const [first] = describeBlocks()
    const text = JSON.stringify(describeBlocks())
    for (const { parameters, example } of describeBlocks()) {
      for (const field of Object.values(parameters.properties))
        Object.assign(field, { minimum: 1e6, enum: [] })
      Object.assign(example[0] ?? {}, { extra: 1 })
    }
    expect(JSON.stringify(describeBlocks())).toBe(text)
    expect(first?.name).toBe('region')
    expect(() => image.region(area).blur({ sigma: 2 }).threshold({ above: 1 })).not.toThrow()

    const sizes = [1, 2]
    const parameters = { size: { type: 'integer' as const, enum: sizes } }
    const block = defineBlock({ name: 'test.size', neighbours: 0, parameters, run() {} })
    sizes.push(3)
    parameters.size.enum = [4]
    expect(() => image.use(block, { size: 2 })).not.toThrow()
    expect(() => image.use(block, { size: 3 })).toThrow('one of 1, 2')
    expect(() => Object.assign(block.parameters.size, { enum: [3] })).toThrow()
  })
})

describe('files that store large parts', () => {
  const [width, height] = [1540, 1410]
  const values = hills(width, height).map(Math.round)
  const summary = {
    count: width * height,
    finiteCount: width * height,
    min: values.reduce((a, b) => Math.min(a, b)),
    max: values.reduce((a, b) => Math.max(a, b)),
    mean: expect.closeTo(values.reduce((a, b) => a + b, 0) / values.length, 6),
  }
  // The reader takes a complete strip or tile for any pixel in it, and a strip twice.
  it.each<[string, number | undefined, number]>([
    ['one strip', undefined, 32],
    ['tiles of 1024 pixels', 1024, 10],
  ])('reads %s a few times, not once for every 256 pixels', async (_name, side, most) => {
    const data = tiff(width, height, values, side)
    const source = counted(data)
    const image = await openImage(source)
    source.bytes = 0
    expect((await image.statistics().table()).row(0)).toMatchObject(summary)
    expect(source.bytes / data.length).toBeLessThan(most)

    // Neighbours, a crop and scattered samples give the values of a plain file.
    const area = { x: 701, y: 661, width: 600, height: 510 }
    const same = await openImage(gsf(width, height, values))
    const steps = (chain: Chain) =>
      chain.region(area).blur({ sigma: 2 }).threshold({ above: 130 }).objects()
    source.bytes = 0
    const table = await steps(image).table()
    expect(source.bytes / data.length).toBeLessThan(most)
    expect(table.rowCount).toBeGreaterThan(20)
    expect(boxes(table)).toEqual(boxes(await steps(same).table()))
    source.bytes = 0
    const picture = await steps(image).outline().file()
    expect(source.bytes / data.length).toBeLessThan(1.5 * most)
    // The compressed bytes of a PNG can depend on timing. Its pixels cannot.
    const pixelsOf = ({ bytes }: { bytes: Uint8Array }) => PNG.sync.read(Buffer.from(bytes)).data
    expect(pixelsOf(picture)).toEqual(pixelsOf(await steps(same).outline().file()))
  })

  it('reads a small area of a tiled file without its other tiles', async () => {
    const data = tiff(width, height, values, 512)
    const source = counted(data)
    const image = await openImage(source)
    source.bytes = 0
    const area = { x: 1100, y: 1100, width: 380, height: 300 }
    expect((await image.region(area).pixels()).data).toHaveLength(380 * 300)
    expect(source.bytes).toBeLessThan(4.1 * 512 * 512 * 2)
  })

  it('reads an uncompressed file and a file with small tiles exactly once', async () => {
    for (const data of [gsf(width, height, values), tiff(width, height, values, 256)]) {
      const source = counted(data)
      const image = await openImage(source)
      source.bytes = 0
      expect((await image.statistics().table()).row(0)).toMatchObject(summary)
      expect(source.bytes / data.length).toBeLessThan(1.01)
    }
  })

  it('does not take overlapping margins for a file with large parts', async () => {
    const source = counted(tiff(width, height, values, 256))
    const image = await openImage(source)
    const area = { x: 300, y: 300, width: 700, height: 700 }
    source.bytes = 0
    await image.region(area).blur({ sigma: 1 }).statistics().table()
    // Only the tiles under the region and its margin: columns and rows 1 to 3.
    const touched = new Set(source.offsets.map((offset) => Math.floor(offset / (256 * 256 * 2))))
    expect(touched.size).toBeLessThanOrEqual(10)
  })

  it('gives its memory back when a step needs it', async () => {
    const block = defineBlock({
      name: 'test.copy',
      neighbours: 8,
      parameters: {},
      run(input, output, _values, { width, height, start, stride }) {
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++)
            output[y * width + x] = input[start + y * stride + x] ?? Number.NaN
      },
    })
    const data = tiff(900, 700, hills(900, 700))
    const read = async (maxWorkingBytes: number) =>
      (await openImage(data, { limits: { maxWorkingBytes } })).use(block).statistics().table()
    const small = await read(4 * 1024 * 1024)
    const large = await read(512 * 1024 * 1024)
    expect(small.row(0).finiteCount).toBe(900 * 700)
    expect(small.row(0).mean).toBeCloseTo(large.row(0).mean ?? Number.NaN, 8)
  })

  it('still reads the good tiles of a damaged file', async () => {
    const data = tiff(width, height, values, 1024)
    // The last tile is missing.
    const limit = data.length - 1024 * 1024 * 2
    const source = {
      size: data.length,
      async read(offset: number, length: number) {
        if (offset + length > limit) throw new Error('The disk failed')
        return data.slice(offset, offset + length)
      },
    }
    const image = await openImage(source)
    const area = { x: 0, y: 0, width: 1000, height }
    expect((await image.region(area).statistics().table()).row(0).count).toBe(1000 * height)
    await expect(image.statistics().table()).rejects.toThrow('The disk failed')
  })
})

describe('photos', () => {
  it('decodes an ordinary picture once for each pass', async () => {
    const [width, height] = [900, 1100]
    const data = await photo(width, height)
    const source = counted(data)
    const chain = (await openImage(source)).blur({ sigma: 3 }).threshold({ above: 120 }).objects()
    source.bytes = 0
    const table = await chain.table()
    // The tiles need 20 separate decodes without the band.
    expect(source.bytes).toBeLessThan(1.5 * data.length)
    const smooth = plainBlur(photoGray(width, height), width, height, 3)
    expect(boxes(table)).toEqual(
      plainObjects(
        smooth.map((value) => Number(value > 120)),
        width,
        height,
      ),
    )
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8] as const)(
    'reads orientation %i as it is displayed',
    async (orientation) => {
      const data = await sharp(await photo(333, 290))
        .withMetadata({ orientation })
        .jpeg({ chromaSubsampling: '4:4:4' })
        .toBuffer()
      const shown = await (await images.open(data)).autoOrient().toRaw()
      const chain = await openImage(data)
      const { width, height, data: pixels } = await chain.pixels()
      expect({ width, height }).toEqual({ width: shown.width, height: shown.height })
      expect(Buffer.from(pixels.buffer).equals(Buffer.from(shown.data.buffer))).toBe(true)
      const part = await chain.region({ x: 30, y: 270, width: 40, height: 17 }).pixels()
      expect(part.data[0]).toBe(pixels[(270 * width + 30) * 3])
      const blurred = await chain.blur({ sigma: 2, component: 1 }).pixels()
      const green = Float64Array.from({ length: width * height }, (_, i) =>
        Number(pixels[i * 3 + 1]),
      )
      const expected = plainBlur(green, width, height, 2)
      for (const at of [0, 299 * 7, 256 * width + 31, width * height - 1])
        expect(blurred.data[at]).toBeCloseTo(expected[at] ?? 0, 3)
    },
  )

  it('turns every level of a 16-bit pyramid', async () => {
    const [width, height] = [150, 100]
    const noise = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 7919) % 65536)
    const data = await sharp(noise, { raw: { width, height, channels: 3 } })
      .toColourspace('rgb16')
      .withMetadata({ orientation: 6 })
      .tiff({ compression: 'none', tile: true, tileWidth: 64, tileHeight: 64, pyramid: true })
      .toBuffer()
    const { datasets } = await inspect(data)
    expect(datasets[0]).toMatchObject({ orientation: 6, width: height, height: width })
    expect(datasets[0]?.levels?.map(({ lengths }) => lengths)).toEqual([
      [100, 150],
      [50, 75],
      [25, 37],
    ])
    for (const [level, w, h] of [
      [0, width, height],
      [1, width / 2, height / 2],
    ] as const) {
      const samples = async (options: object) => {
        const { npy } = await extract(data, { level, ...options })
        return npy.slice(-6 * w * h)
      }
      const stored = await samples({ reader: 'tiff' })
      const turned = await samples({})
      // After a clockwise quarter turn, the first row is the first stored column, from the bottom.
      const expected = new Uint8Array(stored.length)
      for (let y = 0; y < w; y++)
        for (let x = 0; x < h; x++) {
          const from = 6 * ((h - 1 - x) * w + y)
          expected.set(stored.subarray(from, from + 6), 6 * (y * h + x))
        }
      expect(Buffer.compare(turned, expected)).toBe(0)
      if (level) continue
      const pixels = await (await openImage(data)).pixels()
      expect(pixels).toMatchObject({ width: height, height: width, sampleType: 'uint16' })
      // The samples of `extract` are little endian, like those of this computer.
      expect(Buffer.compare(new Uint8Array(pixels.data.buffer), expected)).toBe(0)
    }
  })

  it('measures colors in gray, or in the color that is chosen', async () => {
    const [width, height] = [300, 280]
    const file = await photo(width, height)
    const image = await openImage(file)
    const gray = photoGray(width, height)
    const library = await (await images.open(file)).grayscale().toRaw()
    const pixels = await image.gray().pixels()
    expect(pixels).toMatchObject({ sampleType: 'uint8', components: [{ id: 'gray' }] })
    expect(pixels.data).toEqual(Uint8Array.from(gray))
    expect(pixels.data).toEqual(library.data)
    const area = { x: 250, y: 200, width: 40, height: 60 }
    const part = (await image.region(area).statistics().table()).row(0)
    const kept = gray.filter((_, i) => i % width >= 250 && i % width < 290 && i >= 200 * width)
    const inside = kept.filter((_, i) => i < 40 * 60)
    expect(part.mean).toBeCloseTo(inside.reduce((sum, value) => sum + value, 0) / inside.length, 8)
    // A second gray step, and any step after it, sees the same single value.
    expect((await image.gray().gray().pixels()).data).toEqual(pixels.data)

    const { data: colors } = await image.pixels()
    const channel = (c: number) => gray.map((_, i) => Number(colors[i * 3 + c]))
    for (const [component, values] of [
      [undefined, gray],
      [0, channel(0)],
      [1, channel(1)],
      [2, channel(2)],
    ] as const) {
      const options = component === undefined ? {} : { component }
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length
      const row = (await image.statistics(options).table()).row(0)
      expect(row.mean).toBeCloseTo(mean, 8)
      expect(row.max).toBe(Math.max(...values))
      const objects = image.threshold({ above: 120, ...options }).objects()
      const mask = values.map((value) => Number(value > 120))
      expect(boxes(await objects.table())).toEqual(plainObjects(mask, width, height))
      expect(objects.toJSON().steps[0]).toEqual({ threshold: { above: 120, ...options } })
    }
  })

  it('names the value that a step used in the labelled picture', async () => {
    const image = await openImage(await photo(90, 70))
    const look = async (chain: Chain) => {
      const { panels, report } = await chain.look({ panelSize: 64 })
      return { captions: panels.map(({ caption }) => caption), report }
    }
    const first = await look(image.blur({ sigma: 1 }).threshold({ above: 99 }).objects())
    expect(first.captions).toEqual([
      '0 open: 90 x 70',
      '1 blur: sigma 1',
      '2 threshold: above 99',
      expect.stringMatching(/^3 objects: \d+ found$/u),
    ])
    expect(first.report).toContain('CHECK Step 1 (blur) read the colors as gray.')
    const red = await look(image.threshold({ below: 99, component: 0 }))
    expect(red.captions).toContain('1 threshold: below 99, component 0')
    expect(red.report).toContain('Step 1 (threshold) read component 0, red.')
    expect(red.report).not.toContain('gray')
    const gray = await look(image.gray().statistics())
    expect(gray.captions).toEqual(['0 open: 90 x 70', '1 gray', '2 statistics'])
    expect(gray.report).not.toContain('CHECK')
  })

  it('leaves alpha out of gray and keeps the range of 16-bit colors', async () => {
    const rgba = Uint16Array.of(65535, 0, 0, 0, 0, 65535, 0, 65535, 1000, 2000, 3000, 9)
    const file = await images
      .fromRaw(rgba, { width: 3, height: 1, format: 'rgba16' })
      .png()
      .toBuffer()
    const chain = (await openImage(file)).gray()
    const { data, sampleType } = await chain.pixels()
    expect(sampleType).toBe('uint16')
    expect(data).toEqual(Uint16Array.of(13933, 46871, 1860))
    const shown = await (await images.open((await chain.file()).bytes)).toRaw()
    expect(Array.from(shown.data, Number)).toEqual([54, 182, 7])
    const partly = await sharp(Buffer.of(7, 0, 9, 255), {
      raw: { width: 2, height: 1, channels: 2 },
    })
      .png()
      .toBuffer()
    const opened = await openImage(partly)
    expect((await opened.gray().pixels()).data).toEqual(Uint8Array.of(7, 9))
    expect((await opened.statistics().table()).row(0).mean).toBe(8)
  })

  it('keeps 16-bit samples', async () => {
    const values = Uint16Array.from({ length: 300 * 270 }, (_, i) => (i * 257) % 65536)
    const file = await images
      .fromRaw(values, { width: 300, height: 270, format: 'gray16' })
      .png()
      .toBuffer()
    const pixels = await (await openImage(file)).pixels()
    expect(pixels.sampleType).toBe('uint16')
    expect(pixels.data).toEqual(values)
  })
})

describe('custom blocks', () => {
  const mean = defineBlock({
    name: 'test.mean',
    purpose: 'Average a square of samples.',
    neighbours: 3,
    parameters: { radius: { type: 'integer', minimum: 1, maximum: 6, default: 3 } },
    run(input, output, { radius }, { width, height, stride, start }) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          let sum = 0
          for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++)
              sum += input[start + (y + dy) * stride + x + dx] ?? 0
          output[y * width + x] = sum / (2 * radius + 1) ** 2
        }
    },
  })

  it('gives the plain whole-image result at every tile size, and saves by name', async () => {
    const [width, height] = [530, 300]
    const values = hills(width, height)
    values[70 * width + 90] = Number.NaN
    const file = gsf(width, height, values)
    const chain = (await openImage(file)).use(mean)
    const { data } = await chain.pixels()
    const small = await openImage(file, { limits: { maxWorkingBytes: 16 * 1024 * 1024 } })
    expect((await small.use(mean).pixels()).data).toEqual(data)
    for (let y = 0; y < height; y += 7)
      for (let x = 0; x < width; x += 3) {
        let sum = 0
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            const row = Math.max(0, Math.min(height - 1, y + dy))
            sum += values[row * width + Math.max(0, Math.min(width - 1, x + dx))] ?? 0
          }
        if (Number.isNaN(sum)) expect(data[y * width + x]).toBeNaN()
        else expect(data[y * width + x]).toBeCloseTo(sum / 49, 8)
      }
    const program: Program = JSON.parse(JSON.stringify(chain))
    expect(program.steps).toEqual([{ 'test.mean': {} }])
    expect(() => run(file, program)).toThrow(
      'The custom block "test.mean" was not supplied. Pass it in "blocks".',
    )
    const again = await run(file, program, { blocks: [mean] })
    expect((await again.pixels()).data).toEqual(data)
  })

  it('finds a loop that reads further than it says, and cannot leave the tile', async () => {
    const image = await openImage(gsf(300, 280))
    await expect(image.use(mean, { radius: 4 }).pixels()).rejects.toThrow(
      'Step 1 (test.mean) failed. The loop reads more than neighbours: 3 samples away',
    )
    const seen: number[] = []
    const far = defineBlock({
      name: 'test.far',
      neighbours: 0,
      parameters: {},
      run(input, output, _parameters, { start }) {
        seen.push(input.buffer.byteLength - input.byteLength, input.byteOffset)
        output[0] = input[start - 1] ?? 0
      },
    })
    await expect(image.use(far).pixels()).rejects.toMatchObject({ step: 1, block: 'test.far' })
    // The loop received a buffer of its own, so no other tile is behind it.
    expect(new Set(seen)).toEqual(new Set([0]))
  })

  it('runs on each color, copies alpha and joins the built-in blocks', async () => {
    const invert = defineBlock({
      name: 'test.invert',
      neighbours: 0,
      parameters: { white: { type: 'number' } },
      run(input, output, { white }, { width, height, stride, start }) {
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++)
            output[y * width + x] = white - (input[start + y * stride + x] ?? 0)
      },
    })
    const rgba = Uint8Array.of(10, 20, 30, 40, 50, 60, 70, 80)
    const file = await images
      .fromRaw(rgba, { width: 2, height: 1, format: 'rgba8' })
      .png()
      .toBuffer()
    const chain = (await openImage(file)).use(invert, { white: 255 })
    expect((await chain.pixels()).data).toEqual(
      Float64Array.of(245, 235, 225, 40, 205, 195, 185, 80),
    )
    const table = await chain.threshold({ above: 230 }).objects().table()
    expect(table.row(0)).toMatchObject({ x: 0, y: 0, width: 1, height: 1 })
    // @ts-expect-error The parameter has no default.
    expect(() => chain.use(invert)).toThrow('Missing "white". Set it to a number.')
  })

  it('rejects names, neighbours and schemas that cannot work', () => {
    const block = { name: 'my.block', neighbours: 0, parameters: {}, run() {} }
    expect(() => defineBlock({ ...block, name: 'block' })).toThrow('with a dot')
    expect(() => defineBlock({ ...block, neighbours: 1.5 })).toThrow('whole number from 0 to 192')
    expect(() =>
      defineBlock({ ...block, parameters: { size: { type: 'integer', default: 0.5 } } }),
    ).toThrow('Set it to a whole number')
    expect(() =>
      // @ts-expect-error A callback has no JSON form.
      defineBlock({ ...block, parameters: { size: { type: 'function' } } }),
    ).toThrow('one type from number, integer, string, boolean')
  })
})

describe('outlines, files and look', () => {
  it('draws exactly the inner edge of each object, also across tiles', async () => {
    const [width, height] = [600, 300]
    const values = hills(width, height)
    const chain = (await openImage(gsf(width, height, values)))
      .blur({ sigma: 2 })
      .as('smooth')
      .threshold({ above: 120 })
      .objects()
    const outline = chain.outline({ on: 'smooth', width: 3 })
    expect(outline.toJSON().steps[3]).toEqual({ outline: { on: 'smooth', width: 3 } })
    const { data, sampleType } = await outline.pixels()
    expect(sampleType).toBe('uint8')
    const mask = plainBlur(values, width, height, 2).map((value) => Number(value > 120))
    let wrong = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let inside = true
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            const out = x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height
            if (out || !mask[(y + dy) * width + x + dx]) inside = false
          }
        const at = (y * width + x) * 3
        const green = data[at] === 0 && data[at + 1] === 255 && data[at + 2] === 0
        if (green !== (mask[y * width + x] === 1 && !inside)) wrong++
      }
    expect(wrong).toBe(0)
  })

  it('writes png, jpeg and webp and keeps to maxBytes', async () => {
    const [width, height] = [320, 290]
    const chain = (await openImage(await photo(width, height)))
      .threshold({ above: 130 })
      .objects()
      .outline()
    const png = await chain.file()
    expect(png).toMatchObject({ mimeType: 'image/png', width, height })
    const raw = await (await images.open(png.bytes)).toRaw()
    expect(new Uint8Array(raw.data.buffer)).toEqual((await chain.pixels()).data)
    const large = await chain.file({ format: 'jpeg', quality: 90 })
    const small = await chain.file({ format: 'jpeg', quality: 90, maxBytes: 20_000 })
    // The program of a file says how it was written.
    const qualityOf = ({ program }: typeof large) => {
      const { picture = {} } = program.outputs ?? {}
      return 'quality' in picture ? picture.quality : undefined
    }
    expect(qualityOf(large)).toBe(90)
    expect(large.bytes.length).toBeGreaterThan(20_000)
    expect(small.bytes.length).toBeLessThanOrEqual(20_000)
    expect(qualityOf(small)).toBeLessThan(90)
    expect(await chain.file({ format: 'webp' })).toMatchObject({ mimeType: 'image/webp', width })
    // The message says what helps, and raising the memory limit does not.
    for (const [format, advice] of [
      ['png', 'Raise maxBytes, choose a smaller region or use webp or jpeg.'],
      ['jpeg', 'Raise maxBytes, choose a smaller region or use webp.'],
      ['webp', 'Raise maxBytes or choose a smaller region.'],
    ] as const) {
      const error = await chain.file({ format, maxBytes: 100 }).catch((reason: unknown) => reason)
      expect(error).toMatchObject({
        code: 'LIMIT_EXCEEDED',
        message: expect.stringContaining(advice),
        details: { stage: 'encode', limit: 'maxBytes', allowed: 100, bytesWritten: 0 },
      })
      expect(String(error)).not.toContain('maxWorkingBytes')
    }
    await expect(chain.file({ format: 'png', maxBase64Bytes: 128 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringMatching(
        /^[^.]+\. No file fits with "maxBase64Bytes" set to 128 \(96 file bytes\)\. The smallest was [^.]+\. Raise maxBase64Bytes, choose a smaller region or use webp or jpeg\.$/u,
      ),
      details: {
        stage: 'encode',
        limit: 'maxBase64Bytes',
        unit: 'bytes',
        allowed: 128,
        smallest: Buffer.from(png.bytes).toString('base64').length,
        bytesWritten: 0,
      },
    })
    await expect(chain.file({ quality: 80 })).rejects.toThrow('"png" has no "quality" setting')
    // @ts-expect-error A camera format cannot be written.
    await expect(chain.file({ format: 'heic' })).rejects.toThrow('"format" is "heic". Use one of')
  })

  it('shows every step in one labelled picture', async () => {
    const image = await openImage(gsf(500, 400))
    const look = await image
      .region({ x: 100, y: 100, width: 300, height: 200 })
      .blur({ sigma: 2 })
      .as('smooth')
      .threshold({ above: 125 })
      .objects()
      .outline({ on: 'smooth' })
      .look()
    expect(look.panels.map(({ caption }) => caption)).toEqual([
      '0 open: 500 x 400',
      '1 region: 300 x 200 at 100, 100',
      '2 blur as smooth: sigma 2',
      '3 threshold: above 125',
      expect.stringMatching(/^4 objects: \d+ found$/u),
      '5 outline: on smooth',
    ])
    const sheet = await (await images.open(look.bytes)).toRaw()
    expect([sheet.width, sheet.height]).toEqual([look.width, look.height])
    const { data } = sheet
    // Every panel holds a picture, and the objects panel has colors.
    const colors = look.panels.map(({ area }) => {
      const seen = new Set<string>()
      for (let y = area.y; y < area.y + area.height; y++)
        for (let x = area.x; x < area.x + area.width; x++)
          seen.add(data.subarray((y * sheet.width + x) * 3, (y * sheet.width + x) * 3 + 3).join())
      return seen.size
    })
    expect(colors[3]).toBe(2)
    expect(colors[4]).toBeGreaterThan(2)
    for (const count of [0, 1, 2, 5].map((i) => colors[i])) expect(count).toBeGreaterThan(8)
    const statistics = await image.statistics().look({ panelSize: 100 })
    expect(statistics.panels[1]?.caption).toContain('statistics')
    expect(statistics.width).toBeLessThan(250)
  })
})

describe('statistics without usable samples', () => {
  const missing = {
    min: Number.NaN,
    max: Number.NaN,
    mean: Number.NaN,
    populationStandardDeviation: Number.NaN,
  }

  it('gives a row for an area with no valid samples', async () => {
    const values = hills(300, 200)
    for (let y = 0; y < 100; y++) values.fill(Number.NaN, y * 300, y * 300 + 100)
    const image = await openImage(gsf(300, 200, values))
    const area = { x: 0, y: 0, width: 100, height: 100 }
    const table = await image.region(area).statistics().table()
    const counts = { ...area, count: 10_000, finiteCount: 0, invalidCount: 10_000 }
    expect(table.row(0)).toEqual({ ...counts, ...missing })
    // JSON has no NaN. Missing numbers are null there.
    const [row] = JSON.parse(JSON.stringify(table)).rows
    expect(row).toEqual({
      ...counts,
      min: null,
      max: null,
      mean: null,
      populationStandardDeviation: null,
    })
  })

  it('gives the other numbers when a result does not fit in a double', async () => {
    const huge = Number.MAX_VALUE
    const values = new Float64Array([huge, 1, 2, 3])
    const header = "{'descr': '<f8', 'fortran_order': False, 'shape': (2, 2), }".padEnd(117)
    const start = new TextEncoder().encode(`\u0000NUMPY\u0001\u0000v\u0000${header}\n`)
    start[0] = 0x93
    const data = new Uint8Array(start.length + values.byteLength)
    data.set(start)
    data.set(new Uint8Array(values.buffer), start.length)
    const image = await openImage(data, { name: 'huge.npy', axes: ['axis1', 'axis0'] })
    expect((await image.statistics().table()).row(0)).toMatchObject({
      count: 4,
      finiteCount: 4,
      min: 1,
      max: huge,
      populationStandardDeviation: Number.NaN,
    })
  })
})

describe('checks and errors', () => {
  const never: ImageSource = {
    size: 100,
    read: async () => {
      throw new Error('The input was read')
    },
  }

  it.each<[string, unknown, string]>([
    [
      'block',
      { version: 1, steps: [{ blurr: { sigma: 1 } }] },
      'Step 1 (blurr) failed. There is no block "blurr". Available blocks: region, component, ',
    ],
    [
      'parameter',
      { version: 1, steps: [{ blur: { sigma: 1 } }, { threshold: { above: 1, value: 2 } }] },
      'Step 2 (threshold) failed. Unknown parameter "value". Valid parameters: above, below, component.',
    ],
    [
      'missing parameter',
      { version: 1, steps: [{ blur: {} }] },
      'Step 1 (blur) failed. Missing "sigma". Set it to a number, greater than 0 and at most 64.',
    ],
    [
      'choice',
      { version: 1, steps: [{ threshold: { component: 0 } }] },
      'Set "above" or "below", or both.',
    ],
    [
      'reference',
      {
        version: 1,
        steps: [
          { blur: { sigma: 1 }, name: 'smooth' },
          { threshold: { above: 1 } },
          { objects: {} },
          { outline: { on: 'raw' } },
        ],
      },
      'Step 4 (outline) failed. There is no earlier image named "raw". Available images: source, smooth.',
    ],
    [
      'order',
      { version: 1, steps: [{ blur: { sigma: 1 } }, { objects: {} }] },
      'objects needs a mask or numbered objects, and the step before it gives measured values. Use threshold first.',
    ],
    ['version', { version: 2, steps: [] }, 'Program version 2 is not supported.'],
    ['program field', { version: 1, stesp: [] }, 'Unknown program field "stesp".'],
    [
      'open field',
      { version: 1, open: { chanel: 1 }, steps: [] },
      'Unknown open field "chanel". Valid open fields: channel, reader, page, dataset, at, component, frame, kind, stored, axes, level, region, tolerantDecoding.',
    ],
  ])('rejects a wrong %s before the file is read', async (_, program, message) => {
    // The program comes from outside, as it would from a file or a model.
    const text: Program = JSON.parse(JSON.stringify(program))
    expect(() => run(never, text)).toThrow(message)
  })

  it('names the step, the reason and a fix when pixels cannot be read', async () => {
    const image = await openImage(gsf(300, 200))
    const small = image.region({ x: 100, y: 50, width: 100, height: 100 })
    await expect(
      small.region({ x: 0, y: 60, width: 10, height: 10 }).statistics().table(),
    ).rejects.toMatchObject({
      name: 'StepError',
      step: 2,
      block: 'region',
      message: expect.stringContaining('Here x runs from 100 to 200 and y from 50 to 150'),
    })
    await expect(image.blur({ sigma: 1, component: 3 }).statistics().table()).rejects.toThrow(
      'Step 1 (blur) failed. There is no component 3. Choose one of: 0 (',
    )
    await expect(image.table()).rejects.toThrow('Add objects or statistics')
    await expect(image.objects().table()).rejects.toThrow(
      'objects needs a mask or numbered objects, and this image holds measured values. Use threshold first.',
    )
    await expect(
      openImage(gsf(9, 9), { region: { x: 5, y: 0, width: 9, height: 9 } }),
    ).rejects.toThrow()
    // @ts-expect-error A misspelled field is an error in JavaScript too.
    expect(() => openImage(gsf(9, 9), { chanel: 1 })).toThrow('Unknown open field "chanel"')

    // Half of the samples are gone.
    const data = gsf(300, 200)
    const broken = {
      size: data.length,
      async read(offset: number, length: number) {
        if (offset + length > data.length / 2 && offset > 2048) throw new Error('The disk failed')
        return data.slice(offset, offset + length)
      },
    }
    const failure = (await openImage(broken)).blur({ sigma: 1 }).statistics().table()
    await expect(failure).rejects.toBeInstanceOf(StepError)
    await expect(failure).rejects.toMatchObject({
      step: 0,
      message:
        'Reading the input failed. The disk failed. Check that the file is complete and that inspect can open it.',
    })
  })

  it('works through a file larger than the memory limit, and explains a limit it cannot meet', async () => {
    const [width, height] = [4096, 2048]
    const head = new TextEncoder().encode(
      `Gwyddion Simple Field 1.0\nXRes = ${width}\nYRes = ${height}\n`,
    )
    const size = 4 * (Math.floor(head.length / 4) + 1)
    // Rows of ones and zeros, made when they are asked for. The file has 32 MiB.
    const source = {
      size: size + 4 * width * height,
      async read(offset: number, length: number) {
        const part = new Uint8Array(length)
        part.set(head.subarray(offset, offset + length))
        const from = Math.max(offset, size)
        const view = new DataView(part.buffer)
        for (let at = from; at + 4 <= offset + length; at += 4)
          view.setFloat32(at - offset, Math.floor((at - size) / 4 / width) % 64 < 32 ? 1 : 0, true)
        return part
      },
    }
    const limits = { maxWorkingBytes: 12 * 1024 * 1024 }
    const table = await (await openImage(source, { limits }))
      .threshold({ above: 0 })
      .objects()
      .table()
    expect(table.rowCount).toBe(height / 64)
    expect(table.row(1)).toMatchObject({ x: 0, y: 64, width, height: 32 })
    const fix = expect.stringMatching(
      /^This job does not fit into \d+ MiB .* allow about \d+ MiB with maxWorkingBytes in "limits"\.$/u,
    )
    await expect((await openImage(source, { limits })).pixels()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: fix,
    })
    const tiny = { limits: { maxWorkingBytes: 1024 * 1024 } }
    const blurred = (await openImage(source, tiny)).blur({ sigma: 2 }).statistics()
    await expect(blurred.table()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: fix,
    })
    // The band of a wide photo alone does not fit.
    const wide = await images
      .fromRaw(new Uint8Array(4096 * 60), { width: 4096, height: 60, format: 'gray8' })
      .jpeg()
      .toBuffer()
    const band = (await openImage(wide, { limits: { maxWorkingBytes: 400_000 } })).statistics()
    await expect(band.table()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: fix,
    })
  })

  it('stops on abort and starts again', async () => {
    const controller = new AbortController()
    const reason = new Error('Closed by the reader')
    const data = await photo(400, 900)
    let reads = 0
    const source = {
      size: data.length,
      async read(offset: number, length: number) {
        reads++
        if (reads === 2) controller.abort(reason)
        return data.slice(offset, offset + length)
      },
    }
    const chain = (await openImage(source)).threshold({ above: 100 }).objects()
    reads = 0
    await expect(chain.table({ signal: controller.signal })).rejects.toBe(reason)
    const after = reads
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(reads).toBe(after)
    expect((await chain.table()).rowCount).toBeGreaterThan(0)
    await expect(chain.table({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  })
})

describe('descriptions', () => {
  it('describes every block with a schema and an example that runs', async () => {
    const block = defineBlock({
      name: 'test.copy',
      purpose: 'Copy the samples.',
      neighbours: 0,
      parameters: { gain: { type: 'number', exclusiveMinimum: 0 } },
      run(input, output, { gain }, { start }) {
        output[0] = (input[start] ?? 0) * gain
      },
    })
    const blocks = describeBlocks([block])
    expect(JSON.parse(JSON.stringify(blocks))).toEqual(blocks)
    expect(blocks.map(({ name }) => name)).toEqual([...Object.keys(builtIn), 'test.copy'])
    const [blur] = blocks.filter(({ name }) => name === 'blur')
    expect(blur).toMatchObject({
      accepts: ['color', 'values', 'mask', 'labels'],
      gives: 'values',
      table: false,
      parameters: {
        type: 'object',
        required: ['sigma'],
        additionalProperties: false,
        properties: { sigma: { type: 'number', exclusiveMinimum: 0, maximum: 64 } },
      },
      example: [{ blur: { sigma: 1 } }],
    })
    const stack = await readFile('tests/fixtures/program-checks/stack.tif')
    for (const { name, purpose, table, example, parameters } of blocks) {
      expect(purpose).not.toContain('\n')
      const [file, open] =
        name === 'project'
          ? [stack, { at: { z: 'all', channel: 0 } }]
          : [pageExample(name) ?? gsf(80, 70)]
      const text = JSON.stringify({ version: 1, ...(open ? { open } : {}), steps: example })
      const chain = run(file, JSON.parse(text), { blocks: [block] })
      if (table) expect((await chain.table()).columns.length).toBeGreaterThan(0)
      else expect((await chain.pixels()).width).toBeGreaterThan(0)
      const last = Object.values(example.at(-1) ?? {})[0]
      for (const key of parameters.required) expect(last, name).toHaveProperty(key)
    }
  })
})

it('keeps the block table in the guide equal to the definitions', async () => {
  const rows = describeBlocks().map(({ name, purpose, parameters }) => {
    const fields = Object.entries(parameters.properties).map(
      ([key, field]) => `\`${key}\`${field.default === undefined ? '' : ` = ${field.default}`}`,
    )
    return `| \`${name}\` | ${purpose} | ${fields.join(', ')} |`
  })
  const table = ['| Block | What it does | Parameters |', '| --- | --- | --- |', ...rows].join('\n')
  expect(await readFile('docs/block-reference.md', 'utf8')).toContain(table)
})

describe('local paths', () => {
  it('opens a path and leaves no file open after success, failure or abort', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-blocks-'))
    try {
      const file = join(directory, 'image.gsf')
      await writeFile(file, gsf(300, 280))
      const opened = async () => {
        if (process.platform !== 'linux') return 0
        const links = await Promise.all(
          (await readdir('/proc/self/fd')).map((id) =>
            readlink(`/proc/self/fd/${id}`).catch(() => ''),
          ),
        )
        return links.filter((link) => link === file).length
      }
      const chain = (await openPath(file)).threshold({ above: 120 }).objects()
      expect(await opened()).toBe(0)
      const table = await chain.table()
      expect(await opened()).toBe(0)
      const program: Program = JSON.parse(JSON.stringify(chain))
      expect(await (await runPath(file, program)).table()).toEqual(table)
      await expect(
        (await openPath(file)).blur({ sigma: 1, component: 1 }).pixels(),
      ).rejects.toThrow()
      const controller = new AbortController()
      const pending = chain.look({ signal: controller.signal })
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(async () => expect(await opened()).toBe(0))
    } finally {
      await rm(directory, { recursive: true })
    }
  })
})
