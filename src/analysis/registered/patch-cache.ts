import { throwIfAborted } from '../../abort.ts'
import {
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import { type NumericTileSource, numericTileSampleOffset } from '../../scientific/numeric-tile.ts'
import {
  createTileDatasetIdentityForScientificDataset,
  createTileRuntime,
} from '../tile-runtime.ts'
import { numericTileSourceToTileSource } from '../tile-source.ts'
import type { PatchPlan } from './patch-plan.ts'

/** Cache scope is exactly one iterator. A second run never inherits stale decoded pixels. */
export function patchCache(
  dataset: ScientificDataset,
  raw: NumericTileSource,
  plan: PatchPlan,
  signal: AbortSignal,
) {
  if (!plan.tileCache) return
  const {
    size: [tw, th],
    maxBytes,
  } = plan.tileCache
  const runtime = createTileRuntime({
    limits: {
      maxTotalManagedBytes: maxBytes,
      maxCacheBytes: maxBytes,
      maxTileBytes: maxBytes,
      maxInFlightBytes: maxBytes,
      maxLeasedBytes: maxBytes,
      maxTilePixels: tw * th,
      maxConcurrency: plan.concurrency,
    },
  })
  const provider = numericTileSourceToTileSource(raw)
  const { level } = plan.request
  const identity = createTileDatasetIdentityForScientificDataset(dataset, {
    sessionId: plan.id,
    unidentifiedDatasetId: level.datasetId,
  })
  const source: NumericTileSource = {
    descriptor: raw.descriptor,
    planRead: () => ({ maximumEmittedTileRetainedBytes: maxBytes, delivery: 'streamed' }),
    async *readNumericTiles(input) {
      const request = normalizeScientificPlaneReadRequest(raw.descriptor, input)
      const { displayAxes, fixedIndices, resolutionLevel, x, y, width, height } = request
      for (let top = Math.floor(y / th) * th; top < y + height; top += th) {
        for (let left = Math.floor(x / tw) * tw; left < x + width; left += tw) {
          throwIfAborted(signal)
          const tile = await runtime.request(provider, {
            address: {
              cacheClass: 'source',
              namespace: 'patch',
              dataset: identity,
              displayAxes,
              fixedIndices,
              resolutionLevel,
              x: left,
              y: top,
              width: Math.min(tw, level.width - left),
              height: Math.min(th, level.height - top),
            },
            priority: 'visible',
            signal,
          })
          try {
            const u = Math.max(left, x),
              v = Math.max(top, y)
            const offset = numericTileSampleOffset(tile, u - left, v - top, 0)
            // Keep native strides. The caller copies the intersection before resuming this generator.
            yield {
              ...tile,
              x: u,
              y: v,
              width: Math.min(left + tile.width, x + width) - u,
              height: Math.min(top + tile.height, y + height) - v,
              data: tile.data.subarray(offset),
              release() {},
            }
          } finally {
            tile.release()
          }
        }
      }
    },
  }
  return { source, runtime }
}
