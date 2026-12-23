import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import type { RasterBlock, RasterSampleType } from '../src/raster.ts'
import {
  measureScientificPlane,
  normalizeScientificDatasetDescriptor,
  numericTileSampleOffset,
  rasterBlockToNumericTile,
  readScientificValue,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificPlaneSelection,
  type ScientificReader,
} from '../src/scientific/index.ts'
import { fitsReader } from '../src/scientific/readers/fits.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { MemorySource } from '../src/source.ts'

const demo = 'docs-astro/public/demo-data/scientific'

const openFixture = async (
  reader: ScientificReader,
  path: string,
  id: string,
): Promise<ScientificDataset> => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const document = await reader.open({
    primary: { id: name, name, source: new MemorySource(readFileSync(`${demo}/${path}`)) },
  })
  return document.openDataset(id)
}

const cubePlane: ScientificPlaneSelection = {
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'axis-3', index: 1 }],
}

// Reads one pixel from a whole-plane readPlane stream, the long way.
const planeSample = async (
  dataset: ScientificDataset,
  request: ScientificPlaneReadRequest,
  x: number,
  y: number,
): Promise<number> => {
  let found: number | undefined
  for await (const block of dataset.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    try {
      const inside =
        x >= tile.x && x < tile.x + tile.width && y >= tile.y && y < tile.y + tile.height
      const value = tile.data[numericTileSampleOffset(tile, x - tile.x, y - tile.y, 0)]
      if (inside && typeof value === 'number') found = value
    } finally {
      tile.release()
    }
  }
  if (found === undefined) throw new Error(`No sample at (${x}, ${y})`)
  return found
}

interface Trace {
  reads: ScientificPlaneReadRequest[]
  released: number
  closed: number
}

// A one-row dataset whose blocks hold canonical big-endian samples.
const synthetic = (
  sampleType: RasterSampleType,
  write: (view: DataView) => void,
  options: {
    readonly components?: number
    readonly planeReads?: 'x-y' | 'any'
    readonly blocks?: number
    readonly beforeYield?: () => void
  } = {},
): { dataset: ScientificDataset; trace: Trace } => {
  const trace: Trace = { reads: [], released: 0, closed: 0 }
  const components = options.components ?? 1
  const dataset: ScientificDataset = {
    descriptor: normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        { id: 'x', kind: 'space', length: 4, coordinates: { type: 'index' } },
        { id: 'y', kind: 'space', length: 3, coordinates: { type: 'index' } },
      ],
      sampleType,
      components: Array.from({ length: components }, (_, index) => ({
        id: `c${index}`,
        kind: 'scalar' as const,
      })),
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads:
          options.planeReads === 'any'
            ? { kind: 'any-axis-pair' }
            : { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    }),
    async *readPlane(request) {
      trace.reads.push(request)
      try {
        for (let index = 0; index < (options.blocks ?? 1); index++) {
          options.beforeYield?.()
          const bytes = sampleType.endsWith('64') ? 8 : 4
          const data = new Uint8Array(bytes * components)
          write(new DataView(data.buffer))
          const block: RasterBlock = {
            x: request.x ?? 0,
            y: request.y ?? 0,
            width: 1,
            height: 1,
            stride: data.length,
            format: { sampleType, channels: components, planar: false },
            data,
            release: () => {
              trace.released++
            },
          }
          yield block
        }
      } finally {
        trace.closed++
      }
    },
  }
  return { dataset, trace }
}

const rejectsWith = async (promise: Promise<unknown>, code: string, message: RegExp) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(ImageError)
  if (!(error instanceof ImageError)) return
  expect(error.code).toBe(code)
  expect(error.message).toMatch(message)
}

describe('readScientificValue', () => {
  it('reads GSF heights without a plane on a two-axis dataset', async () => {
    const field = await openFixture(gsfReader, 'hela/hela-z.gsf', 'surface')
    const a = await readScientificValue(field, { x: 144, y: 81 })
    const b = await readScientificValue(field, { x: 81, y: 144 })
    expect(a).toBe(1.3661323237101897e-6)
    expect(b).toBe(1.3583223790192278e-6)
    expect(((a - b) * 1e9).toFixed(2)).toBe('7.81')
    const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
    expect(await readScientificValue(field, { x: 144, y: 81, plane })).toBe(a)
  })

  it('reads a FITS cube plane with BSCALE and BZERO, matching readPlane', async () => {
    const cube = await openFixture(fitsReader, 'synthetic-cube.fits', 'hdu-0')
    const { range } = await measureScientificPlane(cube, {
      plane: cubePlane,
      range: { mode: 'dataset' },
    })
    expect(range).toEqual({ min: 2.75, max: 245.75 })
    for (const [x, y] of [
      [0, 0],
      [64, 48],
      [127, 95],
    ] as const) {
      const value = await readScientificValue(cube, { x, y, plane: cubePlane })
      expect(value).toBe(await planeSample(cube, cubePlane, x, y))
      expect(value).toBeGreaterThanOrEqual(range.min)
      expect(value).toBeLessThanOrEqual(range.max)
    }
    // Stored int16 sample 114 scales to 100 + 0.25 * 114.
    expect(await readScientificValue(cube, { x: 64, y: 48, plane: cubePlane })).toBe(128.75)
  })

  it('requires a plane when more than two axes exist and names them', async () => {
    const cube = await openFixture(fitsReader, 'synthetic-cube.fits', 'hdu-0')
    await rejectsWith(
      readScientificValue(cube, { x: 1, y: 1 }),
      'INVALID_INPUT',
      /needs plane: \{ displayAxes, fixedIndices \} for dataset axes x, y, axis-3$/u,
    )
    await rejectsWith(
      readScientificValue(cube, {
        x: 1,
        y: 1,
        plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
      }),
      'INVALID_INPUT',
      /must fix non-singleton axis axis-3/u,
    )
  })

  it('requires a plane when both orders of two axes are readable', async () => {
    const { dataset, trace } = synthetic('float32', (view) => view.setFloat32(0, 5), {
      planeReads: 'any',
    })
    await rejectsWith(
      readScientificValue(dataset, { x: 1, y: 2 }),
      'INVALID_INPUT',
      /dataset axes x, y$/u,
    )
    const plane = { displayAxes: ['y', 'x'], fixedIndices: [] } as const
    expect(await readScientificValue(dataset, { x: 2, y: 3, plane })).toBe(5)
    expect(trace.reads.at(-1)).toMatchObject({ displayAxes: ['y', 'x'], x: 2, y: 3 })
  })

  it('rejects coordinates outside the plane or that are not integers before reading', async () => {
    const { dataset, trace } = synthetic('float32', (view) => view.setFloat32(0, 1))
    for (const [x, y] of [
      [0.5, 0],
      [0, -1],
      [Number.NaN, 0],
      [0, Number.POSITIVE_INFINITY],
    ]) {
      await rejectsWith(
        readScientificValue(dataset, { x: x ?? 0, y: y ?? 0 }),
        'INVALID_INPUT',
        /must be non-negative integers/u,
      )
    }
    await rejectsWith(
      readScientificValue(dataset, { x: 4, y: 0 }),
      'INVALID_INPUT',
      /\(4, 0\) is outside the 4 × 3 plane/u,
    )
    await rejectsWith(
      readScientificValue(dataset, { x: 0, y: 3 }),
      'INVALID_INPUT',
      /outside the 4 × 3 plane/u,
    )
    await rejectsWith(
      readScientificValue(dataset, {
        x: 0,
        y: 0,
        plane: { displayAxes: ['x', 'z'], fixedIndices: [] },
      }),
      'INVALID_INPUT',
      /Unknown scientific display axis z/u,
    )
    expect(trace.reads).toHaveLength(0)
  })

  it('reads one 1 × 1 region and releases the block', async () => {
    const { dataset, trace } = synthetic('float32', (view) => view.setFloat32(0, -2.5))
    expect(await readScientificValue(dataset, { x: 3, y: 2 })).toBe(-2.5)
    expect(trace.reads).toEqual([
      expect.objectContaining({ x: 3, y: 2, width: 1, height: 1, displayAxes: ['x', 'y'] }),
    ])
    expect(trace).toMatchObject({ released: 1, closed: 1 })
  })

  it('returns 64-bit integers that fit a number and rejects the rest', async () => {
    const exact = synthetic('int64', (view) => view.setBigInt64(0, -(2n ** 53n) + 1n))
    expect(await readScientificValue(exact.dataset, { x: 0, y: 0 })).toBe(-(2 ** 53) + 1)
    const large = synthetic('uint64', (view) => view.setBigUint64(0, 2n ** 53n + 1n))
    await rejectsWith(
      readScientificValue(large.dataset, { x: 0, y: 0 }),
      'INVALID_INPUT',
      /cannot be represented exactly as float64/u,
    )
    expect(large.trace).toMatchObject({ released: 1, closed: 1 })
  })

  it('rejects datasets with more than one component', async () => {
    const { dataset, trace } = synthetic('float32', () => {}, { components: 2 })
    await rejectsWith(
      readScientificValue(dataset, { x: 0, y: 0 }),
      'INVALID_INPUT',
      /needs one stored component; this dataset has 2/u,
    )
    expect(trace.reads).toHaveLength(0)
  })

  it('rejects a reader that returns more than one block and closes it', async () => {
    const { dataset, trace } = synthetic('float32', () => {}, { blocks: 2 })
    await rejectsWith(
      readScientificValue(dataset, { x: 0, y: 0 }),
      'INVALID_INPUT',
      /unexpected block for one sample/u,
    )
    expect(trace).toMatchObject({ released: 2, closed: 1 })
  })

  it('honours an aborted request or plane signal', async () => {
    const { dataset, trace } = synthetic('float32', () => {})
    const reason = new Error('stop')
    await expect(
      readScientificValue(dataset, { x: 0, y: 0, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason)
    const plane = {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      signal: AbortSignal.abort(reason),
    } as const
    await expect(readScientificValue(dataset, { x: 0, y: 0, plane })).rejects.toBe(reason)
    expect(trace.reads).toHaveLength(0)

    const controller = new AbortController()
    const running = synthetic('float32', () => {}, {
      beforeYield: () => controller.abort(reason),
    })
    await expect(
      readScientificValue(running.dataset, { x: 1, y: 1, signal: controller.signal }),
    ).rejects.toBe(reason)
    expect(running.trace).toMatchObject({ released: 1, closed: 1 })
    expect(running.trace.reads[0]?.signal).toBe(controller.signal)
  })
})
