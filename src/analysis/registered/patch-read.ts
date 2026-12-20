import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import type { ScientificDataset } from '../../scientific/dataset.ts'
import {
  type NumericArray,
  type NumericTileSource,
  nativeView,
  resolveNumericTileSource,
  resolveNumericTileSourceReadPlan,
  validateNumericTile,
} from '../../scientific/numeric-tile.ts'
import { type ScalarNoData, scalarNoData, usableScalar } from '../../scientific/scalar-no-data.ts'
import { coordinateFrame, requireFrame } from './frame.ts'
import type { PatchGeometry, PatchPlan } from './patch-plan.ts'
import { requirePatchSource } from './patch-plan.ts'
import { member } from './region.ts'

export type PatchData = Exclude<NumericArray, BigInt64Array | BigUint64Array>
export interface ImagePatch extends PatchGeometry {
  readonly data: PatchData
  readonly valid: Uint8Array
  /** Cumulative for the batches read in this iterator. Does not include reader-private storage. */
  readonly cache?: {
    readonly hits: number
    readonly misses: number
    readonly evictions: number
    readonly peakManagedBytes: number
    readonly decodedBytes: number
  }
  readonly reads: {
    readonly tiles: number
    readonly samples: number
    readonly bytes: number
    readonly ownedArrayBytes: number
  }
}

/** Continuous coordinates in the global output grid. The selected level covers its in-bounds centers. */
export function isInsidePatchGrid(plan: PatchPlan, gx: number, gy: number) {
  const {
    request: { extent, roi },
    gridToBase: m,
    gridToRoi: r,
  } = plan
  return (
    gx >= 0 &&
    gy >= 0 &&
    gx * m[0] < extent.width &&
    gy * m[4] < extent.height &&
    (!roi || member(roi, gx * r[0] + r[2], gy * r[4] + r[5]))
  )
}

function axisWeights(
  start: number,
  length: number,
  step: number,
  offset: number,
  limit: number,
  grid: number,
  linear: boolean,
) {
  const first = new Float64Array(length),
    second = new Float64Array(length),
    fraction = new Float64Array(length)
  let lo = limit,
    hi = 0
  for (let i = 0; i < length; i++) {
    const global = Math.max(0, Math.min(grid - 1, start + i))
    const p = (global + 0.5) * step + offset - (linear ? 0.5 : 0)
    const left = Math.floor(p)
    const a = Math.min(limit - 1, Math.max(0, left))
    const b = linear && p !== left ? Math.min(limit - 1, Math.max(0, left + 1)) : a
    first[i] = a
    second[i] = b
    fraction[i] = linear ? p - left : 0
    lo = Math.min(lo, a)
    hi = Math.max(hi, b)
  }
  for (let i = 0; i < length; i++) {
    first[i] = (first[i] ?? 0) - lo
    second[i] = (second[i] ?? 0) - lo
  }
  return { first, second, fraction, start: lo, length: hi - lo + 1 }
}

async function extract(
  source: NumericTileSource,
  plan: PatchPlan,
  markers: readonly ScalarNoData[],
  index: number,
  signal: AbortSignal,
): Promise<ImagePatch> {
  throwIfAborted(signal)
  const patch = plan.geometry(index)
  const { request, gridToLevel: m, gridToRoi: r } = plan
  const {
    size: [w, h],
    channels,
    level,
    sampling,
    layout,
    outputType,
    scale,
    roi,
    padding,
  } = request
  const nc = channels.length,
    linear = sampling === 'bilinear'
  const col = axisWeights(patch.x, w, m[0], m[2], level.width, plan.sampleWidth, linear)
  const row = axisWeights(patch.y, h, m[4], m[5], level.height, plan.sampleHeight, linear)
  const width = col.length,
    height = row.length
  const read = { x: col.start, y: row.start, width, height }
  const values = new Float64Array(width * height * nc)
  const seen = new Uint8Array(width * height)
  // Include both three-vector weight tables, support and outputs. Borrowed tiles and cache are separate.
  const reads = {
    tiles: 0,
    samples: 0,
    bytes: 0,
    ownedArrayBytes: (w + h) * 24 + values.byteLength + seen.byteLength + plan.outputBytes,
  }
  const { series, displayAxes, resolutionLevel } = level
  for (let pass = 0; pass < (series ? nc : 1); pass++) {
    seen.fill(0)
    const fixedIndices = series
      ? [...level.fixedIndices, { axisId: series.id, index: channels[pass] ?? 0 }]
      : level.fixedIndices
    const selection = { displayAxes, fixedIndices, resolutionLevel, ...read, signal }
    const bound = resolveNumericTileSourceReadPlan(
      source,
      selection,
    ).maximumEmittedTileRetainedBytes
    if (bound > (plan.tileCache?.maxBytes ?? plan.sourceBytes))
      throw limitExceeded('Numeric source exceeds the patch tile budget')
    for await (const tile of source.readNumericTiles(selection)) {
      try {
        throwIfAborted(signal)
        validateNumericTile(tile)
        if (tile.data.buffer.byteLength > bound)
          throw limitExceeded('Patch source exceeded its declared tile bound')
        const x = tile.x - read.x,
          y = tile.y - read.y
        if (
          x < 0 ||
          y < 0 ||
          x + tile.width > width ||
          y + tile.height > height ||
          tile.componentCount !== source.descriptor.components.length
        )
          throw invalidInput('Patch tile outside its requested support')
        reads.tiles++
        reads.samples += tile.width * tile.height * tile.componentCount
        reads.bytes += tile.width * tile.height * tile.componentCount * tile.data.BYTES_PER_ELEMENT
        const planar = tile.layout === 'planar'
        const step = planar ? 1 : tile.componentCount
        const plane = planar ? (tile.planeStrideElements ?? 0) : 1
        for (let j = 0; j < tile.height; j++) {
          const begin = (y + j) * width + x
          for (let i = begin; i < begin + tile.width; i++) {
            if (seen[i]) throw invalidInput('Duplicate patch source pixels')
            seen[i] = 1
          }
          for (let c = series ? pass : 0; c < (series ? pass + 1 : nc); c++) {
            const missing = markers[c]
            if (!missing) throw invalidInput('Missing channel selection')
            let k = j * tile.rowStrideElements + (series ? 0 : (channels[c] ?? 0) * plane)
            for (let i = begin; i < begin + tile.width; i++, k += step) {
              const sample = Number(tile.data[k])
              values[i * nc + c] = usableScalar(sample, missing) ? sample : Number.NaN
            }
          }
        }
      } finally {
        tile.release()
      }
    }
    if (seen.includes(0)) throw invalidInput('Incomplete source coverage for patch')
  }
  const data = nativeView(new Uint8Array(w * h * nc * rasterSampleBytes(outputType)), outputType)
  if (data instanceof BigUint64Array || data instanceof BigInt64Array)
    throw invalidInput('Unsupported integer storage')
  const valid = new Uint8Array(w * h)
  const fill = padding.mode === 'constant' ? padding.value : 0
  const xStep = layout === 'HWC' ? nc : 1,
    channelStep = layout === 'HWC' ? 1 : w * h
  for (let j = 0; j < h; j++) {
    throwIfAborted(signal)
    const gy = patch.y + j + 0.5
    const y0 = (row.first[j] ?? 0) * width,
      y1 = (row.second[j] ?? 0) * width,
      fy = row.fraction[j] ?? 0
    const line = gy > 0 && gy < plan.sampleHeight
    const sampleY = Math.min(plan.sampleHeight - 0.5, Math.max(0.5, gy))
    for (let i = 0; i < w; i++) {
      const p = j * w + i,
        gx = patch.x + i + 0.5
      const inside = line && gx > 0 && gx < plan.sampleWidth
      // Edge padding can duplicate an ROI-excluded sample. Keep its fill value too.
      const selected =
        !roi ||
        member(
          roi,
          Math.min(plan.sampleWidth - 0.5, Math.max(0.5, gx)) * r[0] + r[2],
          sampleY * r[4] + r[5],
        )
      const x0 = col.first[i] ?? 0,
        x1 = col.second[i] ?? 0,
        fx = col.fraction[i] ?? 0
      let usable = true
      for (let c = 0; c < nc; c++) {
        let v = values[(y0 + x0) * nc + c] ?? Number.NaN
        if (linear) {
          const top = v * (1 - fx) + (values[(y0 + x1) * nc + c] ?? Number.NaN) * fx
          const bottom =
            (values[(y1 + x0) * nc + c] ?? Number.NaN) * (1 - fx) +
            (values[(y1 + x1) * nc + c] ?? Number.NaN) * fx
          v = top * (1 - fy) + bottom * fy
        }
        const s = scale?.[c]
        if (s) v = v * s.gain + s.bias
        if (!Number.isFinite(v) || (outputType === 'float32' && !Number.isFinite(Math.fround(v))))
          usable = false
        data[p * xStep + c * channelStep] = v
      }
      if (!usable || !selected || (!inside && padding.mode === 'constant')) {
        for (let c = 0; c < nc; c++) data[p * xStep + c * channelStep] = fill
      }
      if (usable && inside && selected) valid[p] = 1
    }
  }
  return { ...patch, data, valid, reads }
}

/** Each yielded patch is caller-owned. No reads are started beyond the current bounded batch. */
export async function* readPatches(
  dataset: ScientificDataset,
  plan: PatchPlan,
  options: AbortOptions = {},
): AsyncGenerator<ImagePatch> {
  throwIfAborted(options.signal)
  requirePatchSource(plan, dataset)
  const { base, level, components, sampleType } = plan.request
  if (
    dataset.descriptor.sampleType !== sampleType ||
    JSON.stringify(components) !== JSON.stringify(dataset.descriptor.components)
  )
    throw invalidInput('Patch source component mismatch')
  requireFrame(coordinateFrame(dataset.descriptor, base), base)
  requireFrame(coordinateFrame(dataset.descriptor, level), level)
  const source = resolveNumericTileSource(dataset)
  const markers = plan.request.channels.map((c) =>
    scalarNoData(source.descriptor, level.resolutionLevel, level.series ? 0 : c),
  )
  const controller = new AbortController()
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal
  const cache = plan.tileCache
    ? (await import('./patch-cache.ts')).patchCache(dataset, source, plan, signal)
    : undefined
  try {
    for (let i = 0; i < plan.count; i += plan.concurrency) {
      throwIfAborted(signal)
      const batch = []
      for (let j = i; j < Math.min(plan.count, i + plan.concurrency); j++)
        batch.push(extract(cache?.source ?? source, plan, markers, j, signal))
      try {
        for (const patch of await Promise.all(batch)) {
          throwIfAborted(signal)
          if (!cache) yield patch
          else {
            const {
              cache: { hits, misses, evictions },
              memory,
              tasks,
            } = cache.runtime.metrics()
            yield {
              ...patch,
              cache: {
                hits,
                misses,
                evictions,
                peakManagedBytes: memory.highWaterTotalManagedBytes,
                decodedBytes: tasks.decodedInputBytes,
              },
            }
          }
        }
      } catch (error) {
        controller.abort(error)
        await Promise.allSettled(batch)
        throw error
      }
    }
  } finally {
    controller.abort()
    await cache?.runtime.dispose()
  }
}
