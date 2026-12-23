import { expect, it } from 'vitest'
import { numericTileSourceToTileSource } from '../src/analysis/tile-source.ts'
import { normalizeScientificDatasetDescriptor } from '../src/scientific/index.ts'
import type { NumericSampleType, NumericTile } from '../src/scientific/numeric-tile.ts'

const width = 23
const height = 17
const components = 3
const sample = (x: number, y: number, c: number) => (y * 41 + x * 5 + c * 11) % 120

const arrays = {
  uint8: Uint8Array,
  int8: Int8Array,
  uint16: Uint16Array,
  int16: Int16Array,
  uint32: Uint32Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
}
type Tested = keyof typeof arrays
type Rect = readonly [x: number, y: number, width: number, height: number]

// Full rows, partial widths, single pixels and rows that end with the image.
const partition: readonly Rect[] = [
  [0, 0, 23, 3],
  [0, 3, 7, 5],
  [7, 3, 15, 2],
  [7, 5, 15, 3],
  [22, 3, 1, 5],
  [0, 8, 1, 1],
  [1, 8, 22, 1],
  [0, 9, 23, 8],
]

// Rows are padded, and the samples start inside a larger buffer. Every spare sample is 99.
function tile(
  type: Tested,
  layout: NumericTile['layout'],
  [x, y, w, h]: Rect,
  padding: number,
): NumericTile {
  const planar = layout === 'planar'
  const rowStrideElements = w * (planar ? 1 : components) + padding
  const planeStrideElements = rowStrideElements * h
  const Data = arrays[type]
  const backing = new Data(4 + planeStrideElements * (planar ? components : 1)).fill(99)
  const data = backing.subarray(4)
  for (let row = 0; row < h; row++)
    for (let column = 0; column < w; column++)
      for (let c = 0; c < components; c++)
        data[
          planar
            ? c * planeStrideElements + row * rowStrideElements + column
            : row * rowStrideElements + column * components + c
        ] = sample(x + column, y + row, c)
  return {
    x,
    y,
    width: w,
    height: h,
    sampleType: type,
    componentCount: components,
    layout,
    rowStrideElements,
    ...(planar ? { planeStrideElements } : {}),
    data,
    release() {},
  }
}

async function merge(type: NumericSampleType, tiles: readonly NumericTile[]) {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    sampleType: type,
    components: ['red', 'green', 'blue'].map((id) => ({ id, kind: 'other' })),
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
    },
  })
  const source = numericTileSourceToTileSource({
    descriptor,
    planRead: () => ({ maximumEmittedTileRetainedBytes: 65_536, delivery: 'streamed' }),
    async *readNumericTiles() {
      yield* tiles
    },
  })
  const result = await source.readTile({
    address: {
      cacheClass: 'source',
      namespace: 'test',
      dataset: {
        semantic: { kind: 'derived-dataset', domain: 'test', sha256: '0'.repeat(64) },
        generation: 0,
      },
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 0,
      x: 0,
      y: 0,
      width,
      height,
    },
    priority: 'visible',
    signal: new AbortController().signal,
    target: { sampleType: type, layout: 'interleaved' },
  })
  return result.tile
}

const types: readonly Tested[] = [
  'uint8',
  'int8',
  'uint16',
  'int16',
  'uint32',
  'int32',
  'float32',
  'float64',
]

it.each(types)('copies %s rows exactly like single samples', async (type) => {
  const expected = Array.from({ length: width * height * components }, (_, i) =>
    sample(Math.floor(i / components) % width, Math.floor(i / components / width), i % components),
  )
  for (const padding of [0, 5]) {
    // Planar input still copies one sample at a time.
    for (const layout of ['interleaved', 'planar'] as const) {
      const merged = await merge(
        type,
        partition.map((rect) => tile(type, layout, rect, padding)),
      )
      expect(merged.rowStrideElements).toBe(width * components)
      expect(Array.from(merged.data, Number)).toEqual(expected)
    }
  }
})

it.each(['interleaved', 'planar'] as const)('rejects bad %s coverage', async (layout) => {
  const tiles = partition.map((rect) => tile('uint8', layout, rect, 2))
  // One repeated pixel in the middle of a row, a repeated row and a missing tile.
  for (const extra of [
    [9, 4, 1, 1],
    [0, 2, 23, 1],
  ] as const)
    await expect(merge('uint8', [...tiles, tile('uint8', layout, extra, 0)])).rejects.toThrow(
      'Numeric tile source overlaps output pixels',
    )
  await expect(merge('uint8', tiles.slice(0, -1))).rejects.toThrow('left uncovered output pixels')
})
