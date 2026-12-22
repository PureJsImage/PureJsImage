import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { runTogether } from '../src/blocks/session.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { blankTile } from '../src/engine/tile.ts'
import type { EngineImage, SampleType, Tile } from '../src/engine/types.ts'
import { localInput } from '../src/inspect/node-input.ts'
import { nodePlatform } from '../src/node-platform.ts'
import type { ImageInput } from '../src/node-source.ts'
import { halve } from '../src/view/halve.ts'
import { type FileInput, OpenFile } from '../src/view/open-file.ts'
import { type ImageView, openView, type ViewOptions, viewOf } from '../src/view/view.ts'

const fileInput = (data: ImageInput, select: SourceOptions = {}): FileInput => ({
  select,
  resolve: (given) => localInput(data, given),
  platform: async () => nodePlatform,
})
const show = (
  data: ImageInput,
  steps: readonly unknown[] = [],
  select: SourceOptions = {},
  options: ViewOptions = {},
) => openView(fileInput(data, select), checkProgram(steps), options)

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

/** An NPY file with rows of `width` numbers. */
function npy(width: number, values: Uint16Array | Float32Array) {
  const type = values instanceof Uint16Array ? '<u2' : '<f4'
  const shape = `(${values.length / width}, ${width})`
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

const photo = (width: number, height: number, orientation = 1) => {
  const data = new Uint8Array(width * height * 3)
  for (let i = 0; i < data.length; i++) data[i] = (i % 251) ^ ((i / width) & 127)
  return sharp(data, { raw: { width, height, channels: 3 } }).withMetadata({ orientation })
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

  it('uses stored levels that fit, and runs a program on them', async () => {
    const steps = [{ region: { x: 512, y: 256, width: 512, height: 300 } }, { gray: {} }]
    const view = await show(pyramid, steps, { dataset: 0 }, { tileSize: 96 })
    expect(view.levels.map(({ width, height, source }) => [width, height, source])).toEqual([
      [512, 300, 'stored'],
      [256, 150, 'stored'],
      [128, 75, 'stored'],
      [64, 38, 'reduced'],
    ])
    for (const level of [0, 1, 2]) {
      const { data } = await whole(pyramid, steps, { dataset: 0, level })
      expect(differences((await together(view, level)).samples, data)).toBe(0)
    }
    await view.close()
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
      const view = await viewOf(file, [], { tileSize: 64 }, () => file.close())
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
})
