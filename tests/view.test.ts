import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { Host } from '../src/blocks/host.ts'
import { openImage } from '../src/blocks/node.ts'
import { runTogether } from '../src/blocks/session.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { blankTile } from '../src/engine/tile.ts'
import { nextTurn } from '../src/engine/turn.ts'
import type { EngineImage, SampleType, Tile } from '../src/engine/types.ts'
import { nodeFormats } from '../src/inspect/node-formats.ts'
import { localInput } from '../src/inspect/node-input.ts'
import type { ImageInput } from '../src/node-source.ts'
import { answerFrom } from '../src/view/answers.ts'
import { halve, widerLayout } from '../src/view/halve.ts'
import { nodeDisk } from '../src/view/node-disk.ts'
import { OpenFile, type OpenInput } from '../src/view/open-file.ts'
import type { StepReport } from '../src/view/trace.ts'
import { type ImageView, type ViewOptions, viewOf } from '../src/view/view.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'
import { counted, tiff } from './support/programs/files.ts'
import { seeded } from './support/programs/random.ts'

const fileInput = (data: ImageInput, select: SourceOptions = {}): OpenInput => ({
  select,
  resolve: (given) => localInput(data, given),
  platform: async () => nodeFormats,
})
const show = (
  data: ImageInput,
  steps: readonly unknown[] = [],
  select: SourceOptions = {},
  options: ViewOptions = {},
) => new Host(fileInput(data, select)).view({ steps: checkProgram(steps) }, options)

/** The samples of a whole result, made without a view. */
async function whole(data: ImageInput, steps: readonly unknown[], select: SourceOptions = {}) {
  const { answers } = await runTogether(fileInput(data, select), [
    { steps: checkProgram(steps), want: { kind: 'pixels' } },
  ])
  const [answer] = answers
  if (answer?.status !== 'fulfilled') throw answer?.reason
  if (!('data' in answer.value.value)) throw Error('There are no pixels')
  return answer.value.value
}

/** Every tile of a level, put together. */
async function together(view: ImageView, level: number) {
  const { width = 0, height = 0, columns = 0, rows = 0 } = view.levels[level] ?? {}
  const wanted = Array.from({ length: columns * rows }, (_, i) =>
    view.tile({ level, x: i % columns, y: Math.floor(i / columns) }),
  )
  const tiles = await Promise.all(wanted)
  const { components: found = [] } = tiles[0]?.pixels() ?? {}
  const samples = new Float64Array(width * height * found.length)
  for (const [i, tile] of tiles.entries()) {
    const { data, components } = tile.pixels()
    const [left, top] = [(i % columns) * view.tileSize, Math.floor(i / columns) * view.tileSize]
    for (let at = 0; at < data.length; at++) {
      const pixel = Math.floor(at / components.length)
      const x = left + (pixel % tile.width)
      const y = top + Math.floor(pixel / tile.width)
      samples[(y * width + x) * components.length + (at % components.length)] = Number(data[at])
    }
  }
  return { width, height, samples, tiles }
}
/** Samples that are not the same. */
function differences(a: Float64Array, b: ArrayLike<number | bigint>) {
  let count = Math.abs(a.length - b.length)
  for (let i = 0; i < b.length; i++) if (!Object.is(a[i], Number(b[i]))) count++
  return count
}
const fixture = (name: string) => join(import.meta.dirname, 'fixtures', name)
const pyramid = fixture('cog/showcase-subifd-deflate-rotated.tif')

const tile = (width: number, type: SampleType, channels: number, values: readonly number[]) => {
  const size = { x: 0, y: 0, width, height: values.length / width / channels }
  const made: Tile = blankTile({ type, channels }, size)
  const { data } = made
  for (const [i, value] of values.entries())
    if (data instanceof BigInt64Array || data instanceof BigUint64Array) data[i] = BigInt(value)
    else data[i] = value
  return made
}
const half = (
  image: Pick<EngineImage, 'kind' | 'type' | 'channels'>,
  width: number,
  values: readonly number[],
  missing: readonly (number | bigint)[] = [],
) => {
  const markers = Array.from({ length: image.channels }, () => missing)
  const { data } = halve(image, markers, tile(width, image.type, image.channels, values))
  return Array.from<number | bigint>(data)
}

describe('halving', () => {
  it('averages like GDAL and leaves missing samples out', () => {
    // gdal.BuildOverviews('AVERAGE', [2]) of GDAL 3.12.2.
    const bytes = [
      139, 74, 229, 241, 169, 65, 6, 160, 149, 106, 38, 175, 188, 205, 175, 229, 98, 249, 10, 148,
      95, 86, 147, 198, 66, 39, 106, 213, 171, 45, 167, 57, 69, 81, 55, 14, 153, 178, 215, 76, 52,
      39, 250, 72, 215, 50, 161, 223,
    ]
    expect(half({ kind: 'values', type: 'uint8', channels: 1 }, 8, bytes)).toEqual([
      117, 171, 157, 143, 113, 119, 99, 142, 60, 98, 149, 169,
    ])
    const words = [
      -9999, -9999, -1733, -1979, -1893, -1, -1898, 1284, -9999, -9999, 968, 1188, -1108, -1524,
      340, -129, 1441, 1265, 132, -9999, -711, -634, 1603, -887, -1017, 877, -1467, -981, 1087,
      1961, 83, -220, 1861, -88, -1702, 18, -9999, 330, -1991, 213, -1447, 37, -1574, 1981, -9999,
      1230, 1566, 1170,
    ]
    const expected = [-9999, -389, -1132, -101, 642, -772, 426, 145, 91, -319, 780, 240]
    const image = { kind: 'values', type: 'int16', channels: 1 } as const
    expect(half(image, 8, words, [-9999])).toEqual(expected)
    expect(half({ ...image, type: 'int64' }, 8, words, [-9999n]).map(Number)).toEqual(expected)
  })
  it('keeps the partial last pixel of an odd side', () => {
    const image = { kind: 'values', type: 'uint8', channels: 1 } as const
    expect(half(image, 3, [10, 20, 30, 30, 40, 51, 7, 8, 9])).toEqual([25, 41, 8, 9])
    const floats = { ...image, type: 'float32' } as const
    const holes = [1, 2, 5, 4, Number.NaN, Number.NaN]
    expect(half(floats, 3, holes)).toEqual([Math.fround(7 / 3), 5])
    // An average of real samples never becomes the number that means missing.
    expect(half(image, 2, [4, 6, 4, 6], [5])).toEqual([6])
  })
  it('takes labels as they are and turns a mask into shares', () => {
    const labels = { kind: 'labels', type: 'uint32', channels: 1 } as const
    expect(half(labels, 3, [1, 1, 2, 1, 7, 9, 3, 4, 5])).toEqual([7, 9, 4, 5])
    const mask = { kind: 'mask', type: 'uint8', channels: 1 } as const
    expect(half(mask, 3, [1, 0, 1, 0, 0, 0])).toEqual([0.25, 0.5])
    expect(half({ ...mask, type: 'float32' }, 2, [0.25, 0.5, 1, 0.25])).toEqual([0.5])
  })
  it('weighs colors by their alpha', () => {
    const image = { kind: 'color', type: 'uint8', channels: 4 } as const
    const pixels = [200, 100, 0, 255, 0, 0, 0, 0, 100, 0, 50, 255, 9, 9, 9, 0]
    expect(half(image, 2, pixels)).toEqual([150, 50, 25, 128])
  })
})

/** An NPY file with rows of `width` numbers, in `planes` planes when it is a stack. */
function npy(width: number, values: Uint16Array | Float32Array, planes?: number) {
  const type = values instanceof Uint16Array ? '<u2' : '<f4'
  const rows = values.length / width / (planes ?? 1)
  const shape = `(${planes ? `${planes}, ` : ''}${rows}, ${width})`
  const text = `{'descr': '${type}', 'fortran_order': False, 'shape': ${shape}, }`
  const head = Buffer.from(`\x93NUMPY\x01\x00\x00\x00${text.padEnd(117)}\n`, 'latin1')
  head.writeUInt16LE(118, 8)
  return new Uint8Array(Buffer.concat([head, new Uint8Array(values.buffer)]))
}
const plane = { axes: ['axis1', 'axis0'] } as const
/** Bright spots on a slope. */
const spots = (width: number, height: number) =>
  Uint16Array.from({ length: width * height }, (_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)]
    return 100 + x + (((x % 40) - 20) ** 2 + ((y % 50) - 25) ** 2 < 90 ? 900 : 0)
  })
const numbers = npy(301, spots(301, 207))

const photo = (width: number, height: number, orientation = 1, channels: 1 | 3 = 3) => {
  const data = new Uint8Array(width * height * channels)
  for (let i = 0; i < data.length; i++) data[i] = (i % 251) ^ ((i / width) & 127)
  return sharp(data, { raw: { width, height, channels } }).withMetadata({ orientation })
}

describe('view', () => {
  it('fills in exact halves and gives the samples of the whole result', async () => {
    const steps = [{ blur: { sigma: 2 } }, { threshold: { above: 'otsu' } }]
    for (const [tileSize, program] of [
      [64, []],
      [100, []],
      [64, steps],
      [100, [...steps, { objects: {} }, { outline: {} }]],
    ] as const) {
      const view = await show(numbers, program, plane, { tileSize })
      const { data } = await whole(numbers, program, plane)
      expect(view.levels.slice(0, 3)).toMatchObject([
        { width: 301, height: 207, scale: 1, source: 'stored', exact: true },
        { width: 151, height: 104, scale: 2, source: 'reduced', exact: !program.length },
        { width: 76, height: 52, scale: 4, source: 'reduced', exact: !program.length },
      ])
      const all = await together(view, 0)
      expect(differences(all.samples, data)).toBe(0)
      await view.close()
    }
  })

  it('makes a photo smaller as pixels() does, and reads it once', async () => {
    const random = seeded(11)
    const side = (from: number, to: number) => from + Math.floor(random() * (to - from))
    const fits = ['inside', 'cover', 'contain', 'fill'] as const
    const tiles = { tile: true, tileWidth: 64, tileHeight: 64, compression: 'deflate' } as const
    const [plain, turned] = [photo(171, 127), photo(171, 127, 6)]
    for (const [index, data] of [
      await plain.clone().jpeg().toBuffer(),
      await turned.clone().jpeg().toBuffer(),
      await plain.clone().png().toBuffer(),
      await plain.clone().tiff(tiles).toBuffer(),
    ].entries())
      for (const [turn, fit] of fits.entries()) {
        const area = { x: side(0, 30), y: side(0, 30), width: side(60, 97), height: side(60, 97) }
        const [width, height] = [side(15, 240), side(15, 240)]
        const resize = { resize: { width, height, fit } }
        const cut = [{ region: area }, resize, { blur: { sigma: 1 } }]
        const steps = (index + turn) % 2 ? cut : [resize]
        const view = await show(data, steps, {}, { tileSize: 64 })
        const all = await together(view, 0)
        const { data: samples } = await whole(data, steps)
        expect([view.levels[0]?.exact, differences(all.samples, samples)]).toEqual([true, 0])
        await view.close()
      }
    // From the last tile to the first one, and the middle of the file is still read once.
    const data = await photo(900, 700).jpeg().toBuffer()
    const source = counted(data, data.length >> 1)
    const view = await show(source, [{ resize: { width: 400 } }], {}, { tileSize: 64 })
    for (let y = 4; y >= 0; y--) await view.tile({ level: 0, x: 0, y })
    expect(source.starts).toBe(1)
    await view.close()
  })

  it('compares with the whole image, also when the program reads only a region of it', async () => {
    const area = { region: { x: 40, y: 30, width: 70, height: 80 }, name: 'part' }
    const all = { with: 'source' }
    for (const step of [
      { matchColor: all },
      { match: all },
      { montage: { images: ['source', 'part'], size: 90 } },
    ]) {
      const view = await show(numbers, [area, step], plane, { tileSize: 64 })
      const { data } = await whole(numbers, [area, step], plane)
      expect(differences((await together(view, 0)).samples, data)).toBe(0)
      await view.close()
    }
  })

  it('takes the same stored copies for a montage as pixels() does', async () => {
    const steps = [{ montage: { images: ['source'], size: 150 } }]
    const view = await show(pyramid, steps)
    const { data } = await whole(pyramid, steps)
    expect(view.levels[0]?.exact).toBe(true)
    expect(differences((await together(view, 0)).samples, data)).toBe(0)
    await view.close()
  })

  it('gives counted pixels no unit on a smaller level', () => {
    const axis = { id: 'x', kind: 'space', length: 8, unit: 'deg' } as const
    const index = { ...axis, coordinates: { type: 'index' } } as const
    const linear = { ...axis, coordinates: { type: 'linear', origin: 1, step: 2 } } as const
    const factors = { x: 0, y: 0, scaleX: 1, scaleY: 1, factorX: 1, factorY: 1 }
    const { axes } = widerLayout({ ...factors, axes: [index, linear] }, { width: 4, height: 4 }, 2)
    expect(axes[0]).not.toHaveProperty('unit')
    expect(axes[0].coordinates).toEqual({ type: 'linear', origin: 0.5, step: 2 })
    expect(axes[1].unit).toBe('deg')
  })

  it('waits for steps that need the whole image, and reads second images and stacks', async () => {
    const [width, height] = [130, 90]
    // Rings on a slope. Their holes are filled, and those that touch are split.
    const values = Uint16Array.from({ length: width * height }, (_, i) => {
      const [x, y] = [i % width, Math.floor(i / width)]
      const distance = ((x % 18) - 9) ** 2 + ((y % 45) - 20) ** 2
      return 100 + x + (distance > 12 && distance < 100 ? 900 : 0)
    })
    const flat = npy(width, values)
    const stack = npy(width, Uint16Array.from([...values, ...values.toReversed()]), 2)
    const region = { x: 20, y: 10, width: 100, height: 70 }
    const second = { steps: [{ region }, { blur: { sigma: 3 } }] }
    const objects = [
      { threshold: { above: 'otsu' } },
      { fillHoles: {} },
      { split: {} },
      { objects: {} },
      { keep: { area: { min: 50 } } },
    ]
    const planes = { axes: ['axis2', 'axis1'], at: { axis0: 'all' } } as const
    for (const [data, select, steps] of [
      [flat, plane, objects],
      [flat, plane, [{ flip: { direction: 'vertical' } }, { region }]],
      [flat, plane, [{ region }, { calculate: { formula: 'image - b', with: { b: second } } }]],
      [stack, planes, [{ project: { method: 'maximum' } }, ...objects.slice(0, 1)]],
    ] as const) {
      const view = await show(data, steps, select, { tileSize: 64 })
      const { data: expected } = await whole(data, steps, select)
      expect(differences((await together(view, 0)).samples, expected)).toBe(0)
      const small = view.levels[1]
      expect(small).toMatchObject({ width: Math.ceil(view.width / 2), exact: false })
      expect(await view.tile({ level: 1, x: 0, y: 0 })).toMatchObject({ height: small?.height })
      await view.close()
    }
  })

  it('says at every level which part of the source a turned tile shows', async () => {
    const sides = { width: 1200, height: 600 }
    const flat = await sharp({ create: { ...sides, channels: 3, background: '#345' } })
      .png()
      .toBuffer()
    // A program with a fixed size gives the same pixels at every level, so its result is halved.
    const steps = [{ rotate: { degrees: 90 } }, { resize: { width: 300 } }]
    const view = await show(flat, steps, {}, { tileSize: 300 })
    // The first level has two tiles, one above the other. The second one has one tile.
    const [upper, lower, all] = await Promise.all([
      view.tile({ level: 0, x: 0, y: 0 }),
      view.tile({ level: 0, x: 0, y: 1 }),
      view.tile({ level: 1, x: 0, y: 0 }),
    ])
    expect(upper.pixels().region).toEqual({ x: 0, y: 0, width: 600, height: 600 })
    expect(lower.pixels().region).toEqual({ x: 600, y: 0, width: 600, height: 600 })
    expect(all.pixels().region).toEqual({ x: 0, y: 0, ...sides })
    await view.close()
  })

  it('draws a map with its northern row first', async () => {
    const axis = (name: string, values: readonly number[]) => ({
      name,
      dimensions: [name],
      type: 'float' as const,
      attributes: [{ name: 'units', type: 'char' as const, values: `degrees_${sides[name]}` }],
      values,
    })
    const sides: Record<string, string> = { lat: 'north', lon: 'east' }
    const { bytes = new Uint8Array() } = createNetCdfClassicFixture({
      version: 1,
      dimensions: [
        { name: 'lat', length: 3 },
        { name: 'lon', length: 2 },
      ],
      variables: [
        axis('lat', [50, 51, 52]),
        axis('lon', [10, 11]),
        { name: 'height', dimensions: ['lat', 'lon'], type: 'short', values: [0, 1, 2, 3, 4, 5] },
      ],
    })
    const view = await show(bytes)
    const tile = await view.tile({ level: 0, x: 0, y: 0 })
    const { data, axes } = tile.pixels()
    expect(Array.from<number | bigint>(data)).toEqual([4, 5, 2, 3, 0, 1])
    expect(axes[1]?.coordinates).toEqual({ type: 'linear', origin: 52, step: -1 })
    const [first, , , , last] = [0, 4, 8, 12, 16].map((at) => tile.rgba[at])
    expect(first).toBeGreaterThan(last ?? 0)
    await view.close()
  })

  it('draws the opacity next to 16-bit samples, and names the range of the samples', async () => {
    const pairs = [100, 65535, 220, 30000, 300, 0]
    const file = tiff({
      ...{ width: 3, height: 1, channels: 2, type: 'uint16' },
      sample: (x, _y, c) => pairs[2 * x + c] ?? 0,
    })
    const drawn = { range: [100, 300], rgba: [0, 0, 0, 255, 153, 153, 153, 117, 255, 255, 255, 0] }
    const view = await show(file)
    const { range, rgba } = await view.tile({ level: 0, x: 0, y: 0 })
    expect({ range, rgba: [...rgba] }).toEqual(drawn)
    await view.close()
  })

  it('uses stored levels that fit, and runs a program on them', async () => {
    const region = { x: 512, y: 256, width: 512, height: 300 }
    const steps = [{ region }, { gray: {} }]
    const view = await show(pyramid, steps, { dataset: 0 }, { tileSize: 96 })
    expect(view.levels.map(({ width, height, source }) => [width, height, source])).toEqual([
      [512, 300, 'stored'],
      [256, 150, 'stored'],
      [128, 75, 'stored'],
      [64, 38, 'reduced'],
    ])
    for (const level of [0, 2]) {
      const { data } = await whole(pyramid, steps, { dataset: 0, level })
      expect(differences((await together(view, level)).samples, data)).toBe(0)
    }
    await view.close()
    // The opening can choose the part and the component as well.
    const green = await show(pyramid, [], { dataset: 0, component: 1, region }, { tileSize: 256 })
    const { data } = await whole(pyramid, [], { dataset: 0, component: 1, region })
    expect(differences((await together(green, 0)).samples, data)).toBe(0)
    expect(await green.tile({ level: 1, x: 0, y: 0 })).toMatchObject({ width: 256, height: 150 })
    await green.close()
  })

  it('reads photos from top to bottom once, also when they are turned or cut', async () => {
    const upright = await photo(300, 210).png().toBuffer()
    const turned = await photo(300, 210, 6).jpeg({ quality: 90 }).toBuffer()
    const region = { x: 21, y: 40, width: 150, height: 131 }
    for (const [data, select] of [
      [upright, {}],
      [turned, {}],
      [turned, { region }],
    ] as const) {
      const file = await OpenFile.open(fileInput(data, select))
      const view = await viewOf(file, { steps: [] }, { tileSize: 64 }, () => file.close())
      const { data: expected, width, height } = await whole(data, [], select)
      const [full, second] = [await together(view, 0), await together(view, 1)]
      expect([full.width, full.height]).toEqual([width, height])
      expect(differences(full.samples, expected)).toBe(0)
      // The copy keeps the place of the picture.
      const middle = (width * 40 + 40) * 3
      expect(second.width).toBe(Math.ceil(width / 2))
      expect(Math.abs(Number(expected[middle]) - (full.samples[middle] ?? 0))).toBe(0)
      const starts = Object.values(file.engine.work.stored).map((stored) => stored.starts)
      expect(starts).toEqual([1])
      await view.close()
    }
  })

  it('decodes each stored tile once, and shares and stops work', async () => {
    const file = await OpenFile.open(fileInput(pyramid, { dataset: 0 }))
    const view = await viewOf(file, { steps: [] }, { tileSize: 100 }, () => file.close())
    const screen = Array.from({ length: 20 }, (_, i) => ({ level: 0, x: i % 5, y: i % 4 }))
    await Promise.all([...screen, ...screen].map((at) => view.tile(at)))
    // 500 x 400 pixels touch 4 x 4 stored tiles of 128 x 128.
    expect(file.sources.decoded()).toEqual({ tiles: 16, starts: 0 })
    // A stopped tile that somebody else wants is still made.
    const stop = new AbortController()
    const both = [
      view.tile({ level: 0, x: 15, y: 0, signal: stop.signal }),
      view.tile({ level: 0, x: 15, y: 0 }),
    ]
    stop.abort(new Error('scrolled away'))
    const [gone, wanted] = await Promise.allSettled(both)
    expect(gone).toMatchObject({ status: 'rejected', reason: { message: 'scrolled away' } })
    expect(wanted?.status).toBe('fulfilled')
    await expect(view.tile({ level: 0, x: 21, y: 0 })).rejects.toThrow('21 columns and 11 rows')
    await view.close()
    await expect(view.tile({ level: 0, x: 0, y: 0 })).rejects.toThrow('This view is closed.')
    expect(file.engine.memory.busy).toBe(0)
  })

  it('draws the newest request first', async () => {
    const file = await OpenFile.open(fileInput(pyramid, { dataset: 0 }))
    const view = await viewOf(file, { steps: [] }, { tileSize: 128 }, () => file.close())
    const finished: number[] = []
    const rows = Array.from({ length: 16 }, (_, x) => x)
    await Promise.all(
      rows.map(async (x) => {
        await view.tile({ level: 0, x, y: 3 })
        finished.push(x)
      }),
    )
    // Four start at once. Then the last one asked for is next.
    expect(finished.slice(0, 4).sort((a, b) => a - b)).toEqual([0, 1, 2, 3])
    expect(finished.slice(4, 8).sort((a, b) => a - b)).toEqual([12, 13, 14, 15])
    await view.close()
  })

  it('refuses a view that does not fit before it decodes anything', async () => {
    const data = await photo(2400, 1800).png().toBuffer()
    // The copies take 17 MiB. An eighth of the limit stays free, so 18 MiB are not enough.
    const select = { limits: { maxWorkingBytes: 18 * 2 ** 20 } }
    const file = await OpenFile.open(fileInput(data, select))
    await expect(viewOf(file, { steps: [] }, {})).rejects.toThrow(
      /needs at least 19 MiB of memory, and 18 MiB are allowed\. Set "store" to "disk"/u,
    )
    expect(file.engine.work.pixels).toEqual({})
    expect(file.engine.memory.busy).toBe(0)
    await file.close()
  })

  it('names a region when a step must read a level that is too large', async () => {
    const steps = [{ threshold: { above: 100, component: 1 } }, { objects: {} }]
    const limits = { maxWorkingBytes: 3 * 2 ** 20 }
    const view = await show(pyramid, steps, { dataset: 0, limits })
    const top = { x: 0, y: 0 }
    await expect(view.tile({ level: 0, ...top })).rejects.toThrow(
      'objects must read this whole level first, and 2,048 x 1,024 pixels are over the limits. Add a region',
    )
    // The objects of one level leave when the next one needs the room.
    for (const level of [1, 2, 3])
      expect(await view.tile({ level, ...top })).toMatchObject({ width: 256 })
    await view.close()
  })

  it('keeps copies in a temporary file, or in memory when that fails', async () => {
    const data = await photo(600, 700).png().toBuffer()
    // Other tests write to the shared folder at the same time, so this one has its own.
    const folder = await mkdtemp(join(tmpdir(), 'purejsimage-test-'))
    onTestFinished(() => rm(folder, { recursive: true, force: true }))
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, folder)
    onTestFinished(() => void vi.unstubAllEnvs())
    expect(tmpdir()).toBe(folder)
    const plain = await show(data)
    const expected = await Promise.all([0, 1, 2].map((level) => together(plain, level)))
    await plain.close()
    const probe = async (disk: OpenInput['disk']) => {
      const file = await OpenFile.open({ ...fileInput(data), ...(disk ? { disk } : {}) })
      const view = await viewOf(file, { steps: [] }, { store: 'disk' }, () => file.close())
      const reserved = file.engine.memory.busy
      for (const [level, { samples }] of expected.entries())
        expect(differences((await together(view, level)).samples, samples)).toBe(0)
      const used = file.engine.memory.busy
      await view.close()
      return { reserved, used, left: file.engine.memory.busy }
    }
    const bytes = 600 * 700 * 3
    const file = await probe(nodeDisk)
    expect(file).toEqual({ reserved: 0, used: 0, left: 0 })
    // No storage at all, and storage that is full after some writes.
    expect((await probe(async () => undefined)).reserved).toBeGreaterThan(bytes)
    let writes = 0
    const full = await probe(async (size) => {
      const store = await nodeDisk(size)
      if (!store) return
      const write: typeof store.write = async (position, part) => {
        if (++writes > 7) throw Object.assign(Error('full'), { code: 'ENOSPC' })
        await store.write(position, part)
      }
      return { read: store.read.bind(store), close: store.close.bind(store), write }
    })
    expect(full.reserved).toBe(0)
    expect(full.used).toBeGreaterThan(bytes)
    expect(full.left).toBe(0)
    expect(await readdir(folder)).toEqual([])
  })

  it('starts a large JPEG with a small decode and then makes all copies', async () => {
    const data = await photo(2408, 1801, 1, 1).toColourspace('b-w').jpeg().toBuffer()
    const file = await OpenFile.open(fileInput(data))
    const view = await viewOf(file, { steps: [] }, {}, () => file.close())
    const { work } = file.engine
    expect(view.levels[3]).toMatchObject({ width: 301, height: 226, source: 'reduced' })
    const small = await view.tile({ level: 3, x: 0, y: 0 })
    // Only 301 x 226 pixels are decoded for the first picture.
    expect(work.pixels).toMatchObject({ source: 301 * 226 })
    const region = { x: 1024, y: 1792, width: 256, height: 9 }
    const { data: expected } = await whole(data, [], { region })
    const bottom = await view.tile({ level: 0, x: 4, y: 7 })
    expect(bottom.pixels().data).toEqual(expected)
    // The small picture and the halves of the large one show the same.
    const half = await view.tile({ level: 2, x: 0, y: 0 })
    const near = half.rgba[4 * (100 * 256 + 100)] ?? 0
    expect(Math.abs(near - (small.rgba[4 * (50 * 256 + 50)] ?? 0))).toBeLessThan(40)
    await view.close()

    // Closing just the preview must also cancel the pending full-size pass
    const kept = await OpenFile.open(fileInput(data))
    const preview = await viewOf(kept, { steps: [] }, {})
    await preview.tile({ level: 3, x: 0, y: 0 })
    await preview.close()
    await nextTurn()
    expect(kept.engine.work.pixels.source).toBe(301 * 226)
    await kept.close()
  })

  it('starts a JPEG at the region that is viewed, and makes one picture from one level', async () => {
    const data = await photo(600, 900).jpeg().toBuffer()
    const region = { x: 100, y: 800, width: 200, height: 90 }
    const file = await OpenFile.open(fileInput(data, { region }))
    const view = await viewOf(file, { steps: [] }, {}, () => file.close())
    const { data: expected } = await whole(data, [], { region })
    const tile = await view.tile({ level: 0, x: 0, y: 0 })
    expect(tile.pixels().data).toEqual(expected)
    // This decoder starts at the first row, so the view uses one that jumps.
    expect(file.sources.decoded()).toEqual({ tiles: 0, starts: 0 })
    await view.close()

    const again = await OpenFile.open(fileInput(data))
    const one = await viewOf(again, { steps: [] }, { scale: 2.5 }, () => again.close())
    const all = await viewOf(again, { steps: [] })
    expect(one.levels).toEqual([all.levels[1]])
    expect(one.area).toEqual({ x: 0, y: 0, width: 600, height: 900 })
    const at = { x: 1, y: 1 }
    expect(await one.tile({ level: 0, ...at }).then(({ rgba }) => rgba)).toEqual(
      await all.tile({ level: 1, ...at }).then(({ rgba }) => rgba),
    )
    await all.close()
    await one.close()
  })

  it('takes a range from the caller and keeps it at every level', async () => {
    const size = { width: 700, height: 700, channels: 1 }
    const file = tiff({ ...size, type: 'uint16', sample: (_x, y) => y })
    const view = await show(file, [], {}, { tileSize: 512 })
    const input = await OpenFile.open(fileInput(file))
    const fixed = await viewOf(input, { steps: [] }, { tileSize: 512, range: [0, 510] }, () =>
      input.close(),
    )
    for (const level of [0, 1]) {
      const at = { level, x: 0, y: 0 }
      expect((await fixed.tile(at)).range).toEqual([0, 510])
      expect((await view.tile(at)).range).not.toEqual([0, 510])
    }
    const { rgba } = await fixed.tile({ level: 0, x: 0, y: 0 })
    expect(rgba[4 * 512 * 100]).toBe(50)
    await Promise.all([fixed.close(), view.close()])
  })
})

describe('an image that stays open', () => {
  const steps = (connectivity: 4 | 8) => [
    { blur: { sigma: 2 } },
    { threshold: { above: 'otsu' } },
    { objects: { connectivity } },
  ]
  const ask = async (file: OpenFile, program: readonly unknown[]) => {
    const [answer] = await answerFrom(file, [
      { steps: checkProgram(program), want: { kind: 'table' } },
    ])
    if (answer?.status !== 'fulfilled') throw answer?.reason
    return answer.value
  }
  it('runs no step before the one that changed and decodes nothing', async () => {
    const file = await OpenFile.open(fileInput(numbers, plane), 2 ** 24)
    const first = await ask(file, steps(4))
    const { work } = file.engine
    const before = structuredClone(work.pixels)
    expect(Object.keys(before)).toEqual(expect.arrayContaining(['source', 'blur', 'threshold']))
    const second = await ask(file, steps(8))
    expect(work.pixels).toEqual(before)
    expect(second.steps[1]).toEqual(first.steps[1])
    const { answers } = await runTogether(fileInput(numbers, plane), [
      { steps: checkProgram(steps(8)), want: { kind: 'table' } },
    ])
    expect(answers[0]).toMatchObject({
      value: { value: second.value, steps: second.steps },
    })
    // Another threshold needs the blurred samples again, and nothing before them.
    const other = [{ blur: { sigma: 2 } }, { threshold: { above: 400 } }, { objects: {} }]
    await ask(file, other)
    expect(work.pixels.source).toBe(before.source)
    expect(work.pixels.blur).toBe(before.blur)
    expect(work.pixels.threshold).toBeGreaterThan(before.threshold ?? 0)
    await file.close()
    await expect(ask(file, other)).rejects.toThrow('This image was closed')
    expect(file.engine.memory.busy).toBe(0)
  })
  it('stops results, views and traces when the image closes', async () => {
    for (const cacheBytes of [0, 2 ** 24]) {
      const image = openImage(numbers, { ...plane, cacheBytes })
      const chain = image.blur({ sigma: 2 }).threshold({ above: 'otsu' })
      const { data } = await chain.pixels()
      expect(data).toEqual((await whole(numbers, steps(4).slice(0, 2), plane)).data)
      const view = await chain.view()
      const reports = chain.trace()
      expect((await reports.next()).value).toMatchObject({ block: 'open' })
      const running = chain.objects().table()
      const tile = view.tile({ level: 0, x: 0, y: 0 })
      const stopped = Promise.allSettled([running, tile, chain.trace().next()])
      await image.close()
      for (const result of await stopped)
        expect(result).toMatchObject({ reason: { message: expect.stringContaining('was closed') } })
      await expect(reports.next()).rejects.toThrow('This image was closed. Open it again.')
      await expect(chain.view()).rejects.toThrow('This image was closed. Open it again.')
      await view.close()
    }
    expect(() => openImage(numbers, { cacheBytes: -1 })).toThrow('Set "cacheBytes" to a whole')
  })
  it('stays within the bytes that it may keep', async () => {
    const file = await OpenFile.open(fileInput(numbers, plane), 50_000)
    await ask(file, steps(4))
    const { memory } = file.engine
    expect(memory.busy + memory.idle).toBeLessThanOrEqual(50_000)
    await file.close()
  })
})

describe('trace', () => {
  const trace = (input: OpenInput, steps: readonly unknown[], options = {}) =>
    new Host(input).trace({ steps: checkProgram(steps) }, options)
  it('reports each step as it finishes, and a failure as the last one', async () => {
    const program = [
      { blur: { sigma: 2 } },
      { threshold: { above: 'otsu' }, name: 'spots' },
      { objects: {} },
      { blur: { sigma: 2, component: 3 } },
    ]
    const reports: StepReport[] = []
    for await (const report of trace(fileInput(numbers, plane), program)) reports.push(report)
    expect(reports.map(({ block, error }) => [block, error !== undefined])).toEqual([
      ['open', false],
      ['blur', false],
      ['threshold', false],
      ['objects', false],
      ['blur', true],
    ])
    const [opened, , threshold, objects, failed] = reports
    expect(opened?.result).toMatchObject({ width: 301, height: 207, scale: 1, exact: true })
    expect(threshold).toMatchObject({ name: 'spots', found: ['above'] })
    const { counts = [], low = 0, step = 0 } = threshold?.histogram ?? {}
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(301 * 207)
    // The bars and the level use the same numbers, so the marked part can be drawn on them.
    const above = Number(threshold?.used.above)
    const over = (bar: number) => counts.slice(bar).reduce((sum, count) => sum + count, 0)
    const bar = Math.floor((above - low) / step)
    const marks = threshold?.result?.rgba.filter((_, i) => i % 4 === 0)
    const shown = marks?.filter((value) => value === 255).length
    expect(shown).toBeGreaterThanOrEqual(over(bar + 1))
    expect(shown).toBeLessThanOrEqual(over(bar))
    const { data } = await whole(numbers, program.slice(0, 2), plane)
    expect(Array.from(marks ?? [], Number)).toEqual(
      Array.from({ length: data.length }, (_, i) => (data[i] ? 255 : 0)),
    )
    expect(objects?.result?.table?.rowCount).toBeGreaterThan(20)
    expect(failed?.error).toContain('Step 4 (blur) failed. There is no component 3.')
  })
  it('draws the opacity next to 16-bit samples', async () => {
    const pairs = [100, 65535, 300, 30000]
    const file = tiff({
      ...{ width: 2, height: 1, channels: 2, type: 'uint16' },
      sample: (x, _y, c) => pairs[2 * x + c] ?? 0,
    })
    const found: unknown[] = []
    for await (const { result } of trace(fileInput(file), []))
      found.push([result?.range, [...(result?.rgba ?? [])]])
    expect(found).toEqual([
      [
        [100, 300],
        [0, 0, 0, 255, 255, 255, 255, 117],
      ],
    ])
  })

  it('checks a condition only at full size', async () => {
    const program = [
      { threshold: { above: 400 } },
      { objects: {} },
      { expect: { rows: { max: 1 } } },
    ]
    const last = async (size: number) => {
      let report: StepReport | undefined
      for await (const made of trace(fileInput(numbers, plane), program, { size })) report = made
      return report
    }
    expect(await last(512)).toMatchObject({
      step: 3,
      error: expect.stringMatching(
        /^Step 3 \(expect\) failed\. The table has \d+ rows, expected at/u,
      ),
    })
    const small = await last(128)
    expect(small?.error).toBeUndefined()
    expect(small?.notes.at(-1)).toContain('was not checked, because it needs the image at full')
  })
  it('works on a small copy, and on the region that the program names', async () => {
    const region = { x: 1024, y: 512, width: 256, height: 128 }
    const program = [{ region }, { threshold: { above: 100, component: 1 } }]
    const input = fileInput(pyramid, { dataset: 0 })
    const found: unknown[] = []
    const areas: unknown[] = []
    for await (const { result } of trace(input, program, { size: 256 })) {
      found.push([result?.width, result?.height, result?.scale, result?.exact, result?.table])
      areas.push(result?.area)
    }
    expect(found).toEqual([
      [256, 128, 8, false, undefined],
      [256, 128, 1, true, undefined],
      [256, 128, 1, true, undefined],
    ])
    expect(areas).toEqual([{ x: 0, y: 0, width: 2048, height: 1024 }, region, region])
    const view = await show(pyramid, program, { dataset: 0 })
    expect(view.area).toEqual(region)
    await view.close()
  })
  it('tells how a turned picture lies in the source', async () => {
    const program = [
      { region: { x: 20, y: 10, width: 60, height: 40 } },
      { flip: { direction: 'horizontal' } },
    ]
    const area = { x: 20, y: 10, width: 60, height: 40 }
    const results: unknown[] = []
    for await (const { result } of trace(fileInput(numbers, plane), program)) results.push(result)
    expect(results[1]).not.toHaveProperty('flipX')
    expect(results[2]).toMatchObject({ area, flipX: true })
    expect(results[2]).not.toHaveProperty('flipY')
    const view = await show(numbers, program, plane)
    expect(view).toMatchObject({ area, flipX: true })
    await view.close()
  })
})

describe('view regressions', () => {
  const grid = (south: boolean) =>
    tiledGeoTiff({
      width: 256,
      height: 192,
      tile: 64,
      bits: 16,
      epsg: 32610,
      transform: [2, 0, 400000, 0, south ? 2 : -2, south ? 4199616 : 4200000],
      sample: (_, y) => (south ? 191 - y : y),
    })

  it('shows the same northern edge at every zoom through image blocks', async () => {
    const south = openImage(grid(true))
    const north = openImage(grid(false))
    const programs = (a: typeof south) => [
      a,
      a.flip({ direction: 'horizontal' }),
      a.rotate({ degrees: 90 }),
      a.blur({ sigma: 1 }),
      a.montage({ images: ['source', a.flip({ direction: 'horizontal' })], gap: 0 }),
      a.overlay({ with: a.threshold({ above: 90 }) }),
      a.match({ with: north }),
      a.threshold({ above: 90 }).outline({ width: 4 }),
      a.scaleBar({ length: 40, size: 10 }),
      a.calculate({ formula: 'image / 2' }),
    ]
    const other = programs(north)
    for (const [i, chain] of programs(south).entries()) {
      const reference = other[i]
      if (!reference) throw Error('Missing comparison')
      const a = await chain.view({ tileSize: 64 })
      const b = await reference.view({ tileSize: 64 })
      try {
        for (const level of [0, 1, 2]) {
          const at = { level, x: 0, y: 0 }
          const first = await a.tile(at)
          const second = await b.tile(at)
          expect(
            Buffer.compare(new Uint8Array(first.rgba.buffer), new Uint8Array(second.rgba.buffer)),
            `program ${i} level ${level}`,
          ).toBe(0)
        }
      } finally {
        await a.close()
        await b.close()
      }
    }
    await south.close()
    await north.close()
  })
  it('draws 40 metres and reports the grid at each zoom', async () => {
    const view = await openImage(grid(true))
      .scaleBar({ length: 40, size: 16, color: '#ff00ff' })
      .view({ tileSize: 64 })
    try {
      for (const [level, expected] of [20, 10, 5].entries()) {
        const { tiles, width, height } = await together(view, level)
        const last = tiles.at(-1)
        if (!last) throw Error('Missing corner')
        const rows = new Uint16Array(last.height)
        for (let i = 0; i < last.rgba.length; i += 4)
          if (last.rgba[i] === 255 && !last.rgba[i + 1] && last.rgba[i + 2] === 255) {
            const y = Math.floor(i / 4 / last.width)
            rows[y] = (rows[y] ?? 0) + 1
          }
        expect(rows.findLast((v) => v > 0)).toBe(expected)
        expect(view.notes.join(' ')).toContain(`40 m across ${expected} pixels`)
        const step = 2 * 2 ** level
        expect(last.pixels().axes).toMatchObject([
          { unit: 'm', coordinates: { step } },
          { unit: 'm', coordinates: { step: -step } },
        ])
        expect(width * height * step * step).toBe(256 * 192 * 4)
      }
    } finally {
      await view.close()
    }
  })
  it('scales text and outline widths with the pixels of the view', async () => {
    const file = openImage(grid(false))
    const label = await file.text({ text: 'H', size: 24, color: '#ff00ff' }).view({ tileSize: 64 })
    const outline = await file.threshold({ above: 64 }).outline({ width: 8 }).view({ tileSize: 64 })
    try {
      for (const level of [0, 1, 2]) {
        const at = { level, x: 0, y: 0 }
        const { rgba, width } = await label.tile(at)
        const ink = new Set<number>()
        for (let i = 0; i < rgba.length; i += 4)
          if (Number(rgba[i]) > Number(rgba[i + 1]) + 16) ink.add(Math.floor(i / 4 / width))
        // The ends of the strokes add two pixels above and below the 24 pixel capital.
        expect(Math.abs(ink.size - 28 / 2 ** level)).toBeLessThanOrEqual(1)
        const edge = await outline.tile({ ...at, y: level === 0 ? 1 : 0 })
        let thick = 0
        for (let y = 0; y < edge.height; y++) {
          const at = (y * edge.width + 16) * 4
          if (edge.rgba[at + 1] === 255 && !edge.rgba[at]) thick++
        }
        // Only the smallest level includes the bottom edge.
        expect(thick).toBe(((level === 2 ? 2 : 1) * 8) / 2 ** level)
      }
    } finally {
      await label.close()
      await outline.close()
      await file.close()
    }
  })
  it('reuses a flip when the next threshold changes', async () => {
    const file = await OpenFile.open(fileInput(numbers, plane), 2 ** 24)
    const ask = async (above: number) => {
      const steps = checkProgram([
        { blur: { sigma: 1.2 } },
        { flip: { direction: 'vertical' } },
        { threshold: { above } },
      ])
      const view = await viewOf(file, { steps }, { tileSize: 128 }, async () => {})
      await view.tile({ level: 0, x: 0, y: 0 })
      await view.close()
    }
    try {
      await ask(100)
      const before = { ...file.engine.work.pixels }
      await ask(120)
      const { source, blur, flip } = file.engine.work.pixels
      expect({ source, blur, flip }).toEqual({
        source: before.source,
        blur: before.blur,
        flip: before.flip,
      })
    } finally {
      await file.close()
    }
  })
  it('skips adjacent markers even at a type limit', () => {
    for (const [type, a, b] of [
      ['uint8', 0, 4],
      ['uint8', 251, 255],
      ['int16', -32768, -32764],
      ['int64', -2, 2],
      ['float32', 99, 103],
      ['float64', 99, 103],
    ] as const) {
      const missing = [a + 1, a + 2, a + 3]
      const [mean] = half(
        { kind: 'values', type, channels: 1 },
        2,
        [a, b],
        type === 'int64' ? missing.map(BigInt) : missing,
      )
      expect(Number(mean)).toBeGreaterThanOrEqual(a)
      expect(Number(mean)).toBeLessThanOrEqual(b)
      expect(missing).not.toContain(Number(mean))
    }
  })
})

it('starts one forward decoder for a screen larger than the first resize strips', async () => {
  // A result over 64 MiB runs in strips. Only a few hundred rows reach this screen.
  const bytes = await sharp({
    create: { width: 1200, height: 20000, channels: 3, background: 'red' },
  })
    .jpeg()
    .toBuffer()
  const file = await OpenFile.open(fileInput(bytes))
  const view = await viewOf(
    file,
    { steps: checkProgram([{ resize: { width: 1180 } }]) },
    { tileSize: 256 },
    () => file.close(),
  )
  try {
    await Promise.all(
      Array.from({ length: 16 }, (_, i) => view.tile({ level: 0, x: i % 4, y: Math.floor(i / 4) })),
    )
    expect(file.sources.decoded()?.starts).toBe(1)
  } finally {
    await view.close()
  }
})

it('keeps a real RGB average visible in a copy', () => {
  const missing = [100, 101, 102]
  expect(
    half(
      { kind: 'color', type: 'uint8', channels: 3 },
      2,
      [99, 99, 99, 103, 103, 103],
      missing,
    ).every((v) => missing.includes(Number(v))),
  ).toBe(false)
})
it('keeps real means between adjacent markers in a NetCDF valid range', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'y', length: 2 },
      { name: 'x', length: 256 },
    ],
    variables: [
      {
        name: 'signal',
        type: 'short',
        dimensions: ['y', 'x'],
        values: Array.from({ length: 512 }, (_, i) => (i % 2 ? 103 : 99)),
        attributes: [
          { name: '_FillValue', type: 'short', values: [100] },
          { name: 'missing_value', type: 'short', values: [101, 102] },
          { name: 'valid_range', type: 'short', values: [99, 103] },
        ],
      },
    ],
  })
  if (!bytes) throw Error('Expected NetCDF')
  const a = openImage(bytes)
  const view = await a.view({ tileSize: 64 })
  try {
    for (const level of [1, 2]) {
      const { samples } = await together(view, level)
      expect(samples.every((n) => n === 99 || n === 103)).toBe(true)
    }
    const { convert } = await import('../src/convert/node.ts')
    const exported = await convert(bytes, { width: 128, format: 'npy' })
    const plane = await openImage(exported.bytes, { axes: ['axis1', 'axis0'] }).pixels()
    expect([...plane.data].every((v) => v === 101)).toBe(true)
    const resized = await a.resize({ width: 128 }).pixels()
    expect([...resized.data].every((v) => v === 101)).toBe(true)
    for (const made of [
      resized,
      await a.median({ radius: 1 }).pixels(),
      await a.blur({ sigma: 1 }).pixels(),
    ]) {
      expect(made.components[0]?.missing).toBeUndefined()
      expect([...made.data].every((v) => v >= 99 && v <= 103)).toBe(true)
    }
  } finally {
    await view.close()
    await a.close()
  }
})

it('keeps the mean of real planes and drops their integer markers', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'z', length: 2 },
      { name: 'y', length: 2 },
      { name: 'x', length: 2 },
    ],
    variables: [
      {
        name: 'signal',
        type: 'short',
        dimensions: ['z', 'y', 'x'],
        values: [99, 103, 99, 100, 103, 99, 102, 101],
        attributes: [
          { name: '_FillValue', type: 'short', values: [100] },
          { name: 'missing_value', type: 'short', values: [101, 102] },
        ],
      },
    ],
  })
  if (!bytes) throw Error('Expected NetCDF')
  const root = openImage(bytes, { at: { z: 'all' } })
  try {
    const result = await root.project({ method: 'mean' }).pixels()
    expect([...result.data]).toEqual([101, 101, 99, Number.NaN])
    expect(result.components[0]?.missing).toBeUndefined()
  } finally {
    await root.close()
  }
})

it('keeps a valid RGB mean in a resized map and montage', async () => {
  const data = tiledGeoTiff({
    width: 128,
    height: 64,
    tile: 64,
    bits: 8,
    epsg: 32610,
    channels: 3,
    noData: 101,
    transform: [2, 0, 400000, 0, -2, 4200000],
    sample: (x) => (x % 2 ? 103 : 99),
  })
  const a = openImage(data, { dataset: 0 })
  try {
    const small = await a.resize({ width: 64 }).pixels()
    expect(small.components[0]?.missing).toContain(101)
    expect([...small.data.slice(0, 3)]).not.toEqual([101, 101, 101])
    const panel = await a.montage({ images: ['source'], size: 64 }).pixels()
    expect([...panel.data.slice(0, 3)]).not.toEqual([0, 0, 0])
  } finally {
    await a.close()
  }
})

it('does not apply an integer mask marker again to a measured share', async () => {
  const data = tiledGeoTiff({
    width: 256,
    height: 128,
    tile: 64,
    bits: 8,
    epsg: 32610,
    noData: 1,
    transform: [2, 0, 400000, 0, -2, 4200000],
    sample: (x) => (x % 4 < 2 ? 255 : 0),
  })
  const view = await openImage(data, { dataset: 0, kind: 'mask' }).view({ tileSize: 64 })
  try {
    const tile = await view.tile({ level: 2, x: 0, y: 0 })
    expect(tile.pixels().data[0]).toEqual(0.5)
    expect(tile.pixels().components[0]?.missing).toBeUndefined()
  } finally {
    await view.close()
  }
})
