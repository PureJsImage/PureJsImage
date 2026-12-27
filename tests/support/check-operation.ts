import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { createTileRuntime, type TileRuntime } from '../../src/analysis/runtime.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import {
  type DirectNumericTileDataset,
  numericTileSampleOffset,
  resolveNumericTileSource,
} from '../../src/scientific/numeric-tile.ts'
import { seriesValues } from '../instrument-fixtures.ts'
import type { FormatSample, OpenedSample } from './every-format.ts'

export interface Plane extends OpenedSample {
  displayAxes: readonly [string, string]
  width: number
  height: number
}

export interface Operation {
  name: string
  compare?(tiled: unknown, whole: unknown): string
  refuse?(input: Plane): string | undefined
  run(
    input: Plane,
    runtime: TileRuntime,
    tileSize: number,
  ): Promise<{ output: unknown; defects: readonly string[] }>
}

export function axis(dataset: ScientificDataset, id: string) {
  const result = dataset.descriptor.axes.find((a) => a.id === id)
  if (!result) throw Error(`Missing axis ${id}`)
  return result
}

// Request separate rectangles even when a lazy operation returns a single tile per request.
// Normalize planar, interleaved and padded rows and reject incomplete or duplicate coverage.
export async function samples(
  dataset: ScientificDataset,
  displayAxes: Plane['displayAxes'],
  fixedIndices: Plane['fixedIndices'],
  tileSize: number,
  region = {
    x: 0,
    y: 0,
    width: axis(dataset, displayAxes[0]).length,
    height: axis(dataset, displayAxes[1]).length,
  },
) {
  const source = resolveNumericTileSource(dataset)
  const count = dataset.descriptor.components.length
  const out = new Array<number | bigint>(region.width * region.height * count)
  let written = 0
  for (let y = region.y; y < region.y + region.height; y += tileSize) {
    for (let x = region.x; x < region.x + region.width; x += tileSize) {
      const width = Math.min(tileSize, region.x + region.width - x),
        height = Math.min(tileSize, region.y + region.height - y)
      for await (const tile of source.readNumericTiles({
        displayAxes,
        fixedIndices,
        x,
        y,
        width,
        height,
      })) {
        try {
          assert.equal(tile.componentCount, count)
          assert(
            tile.x >= x &&
              tile.y >= y &&
              tile.x + tile.width <= x + width &&
              tile.y + tile.height <= y + height,
            'Out-of-bounds tile',
          )
          for (let dy = 0; dy < tile.height; dy++)
            for (let dx = 0; dx < tile.width; dx++)
              for (let c = 0; c < count; c++) {
                const i =
                  ((tile.y + dy - region.y) * region.width + tile.x + dx - region.x) * count + c
                assert.equal(out[i], undefined, 'Overlapping tiles')
                const value = tile.data[numericTileSampleOffset(tile, dx, dy, c)]
                assert(value !== undefined)
                out[i] = value
                written++
              }
        } finally {
          tile.release()
        }
      }
    }
  }
  assert.equal(written, out.length, 'Missing output samples')
  return out
}

export async function checkInput(sample: FormatSample, input: OpenedSample) {
  const { dataset, displayAxes, fixedIndices, x, y } = input
  const values = displayAxes
    ? await samples(dataset, displayAxes, fixedIndices, sample.pixels.length, {
        x,
        y,
        width: sample.pixels.length,
        height: 1,
      })
    : await seriesValues(dataset)
  for (const [i, expected] of sample.pixels.entries()) {
    const actual = Number(values[i * dataset.descriptor.components.length])
    const tolerance = Number.isInteger(expected) ? 0 : Math.abs(expected) * 1e-7
    assert(
      Object.is(actual, expected) || Math.abs(actual - expected) <= tolerance,
      `${sample.id} at ${x + i},${y} expected ${expected}, got ${actual}`,
    )
  }
}

function track(dataset: ScientificDataset) {
  let outstanding = 0,
    reads = 0
  function lease(release?: () => void) {
    reads++
    outstanding++
    let released = false
    return () => {
      assert(!released, 'Double release')
      released = true
      outstanding--
      release?.()
    }
  }
  const numeric = resolveNumericTileSource(dataset)
  const source: DirectNumericTileDataset = {
    descriptor: dataset.descriptor,
    async *readPlane(request) {
      for await (const block of dataset.readPlane(request))
        yield { ...block, release: lease(block.release) }
    },
    numericTileSource: {
      ...numeric,
      descriptor: dataset.descriptor,
      async *readNumericTiles(request) {
        for await (const tile of numeric.readNumericTiles(request))
          yield { ...tile, release: lease(tile.release) }
      },
    },
  }
  return {
    source,
    check(success: boolean) {
      assert.equal(outstanding, 0, 'Unreleased source tiles')
      if (success) assert(reads > 0, 'Operation did not read its input')
    },
  }
}

export async function execute(op: Operation, input: Plane, tileSize: number, limit: number) {
  const runtime = createTileRuntime({
    metrics: true,
    limits: {
      maxTotalManagedBytes: limit,
      maxOperationWorkingBytes: Math.floor(limit / 2),
      maxCacheBytes: Math.floor(limit / 4),
    },
  })
  const tracking = track(input.dataset)
  let success = false
  try {
    const result = await op.run({ ...input, dataset: tracking.source }, runtime, tileSize)
    success = true
    return result
  } finally {
    await runtime.dispose()
    tracking.check(success)
    const { memory, tasks } = runtime.metrics()
    if (success) assert(memory.highWaterTotalManagedBytes > 0, 'Missing memory metrics')
    assert.equal(tasks.releaseFailures, 0)
    assert.equal(memory.totalManagedBytes, 0, 'Managed memory retained after dispose')
    assert(memory.highWaterTotalManagedBytes <= limit, 'Managed memory exceeded the limit')
  }
}

export async function checkOperation(
  op: Operation,
  opened: OpenedSample,
  limit = 1024 * 1024,
  expectedError?: (error: unknown) => string | undefined,
) {
  const { displayAxes, dataset } = opened
  if (!displayAxes) {
    assert.equal(dataset.descriptor.axes.length, 1)
    return { refusal: '1D' }
  }
  // Compare the whole selected plane or a small top-left window of large rasters.
  const width = Math.min(16, axis(dataset, displayAxes[0]).length)
  const height = Math.min(16, axis(dataset, displayAxes[1]).length)
  const input = { ...opened, displayAxes, width, height }
  const refusal = op.refuse?.(input)
  if (refusal) return { refusal }
  const size = Math.max(width, height)
  async function run(tileSize: number) {
    try {
      return await execute(op, input, tileSize, limit)
    } catch (error) {
      const reason = expectedError?.(error)
      if (!reason) throw error
      return reason
    }
  }
  const whole = await run(size + 1)
  const tiled = await run(Math.ceil(size / 2))
  if (typeof whole === 'string') {
    assert.equal(tiled, whole, 'Only the whole run failed or the errors differ')
    return { defects: [whole] }
  }
  if (typeof tiled === 'string') return { defects: [...whole.defects, `tile-${tiled}`] }
  assert.deepEqual(tiled.defects, whole.defects)
  if (!isDeepStrictEqual(tiled.output, whole.output)) {
    assert(op.compare, 'Tiled output differs from whole')
    return { defects: [...whole.defects, op.compare(tiled.output, whole.output)] }
  }
  return { defects: whole.defects }
}
