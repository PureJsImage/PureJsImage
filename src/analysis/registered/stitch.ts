import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { positiveInteger } from '../../scientific/dataset.ts'
import type { RoiPoint } from '../roi.ts'
import type { RoiTileRegion } from '../roi-sampling.ts'
import { mapPoint } from './frame.ts'
import type { PatchPlan } from './patch-plan.ts'
import { isInsidePatchGrid, type PatchData } from './patch-read.ts'

/** Exactly one value per input pixel, including padding. No implicit model scaling. */
export interface PatchPrediction {
  readonly id: string
  readonly index: number
  readonly data: PatchData
  readonly valid: Uint8Array
  readonly outputStride?: 1
}
export interface PredictionTile extends RoiTileRegion {
  readonly data: Float64Array
  /** Zero means uncovered. Otherwise this is the exact denominator. */
  readonly weights: Uint32Array
}
export interface StitchOptions extends AbortOptions {
  readonly kind: 'labels' | 'scores'
  readonly policy: 'core' | 'mean'
  readonly maxWorkingBytes?: number
  readonly maxReorder?: number
}

type Predictions = Iterable<PatchPrediction> | AsyncIterable<PatchPrediction>
type Sink = (tile: PredictionTile) => void | Promise<void>

function checked(plan: PatchPlan, p: PatchPrediction, labels: boolean) {
  const [w, h] = plan.request.size
  const { id, x, y } = plan.geometry(p.index)
  if (p.id !== id) throw invalidInput('Foreign patch ID')
  if (
    (p.outputStride !== undefined && p.outputStride !== 1) ||
    !ArrayBuffer.isView(p.data) ||
    p.data.length !== w * h ||
    !(p.valid instanceof Uint8Array) ||
    p.valid.length !== w * h
  )
    throw invalidInput('Prediction must match the full patch geometry at stride one')
  for (let j = 0, k = 0; j < h; j++) {
    for (let i = 0; i < w; i++, k++) {
      if (p.valid[k] === 0) continue
      if (p.valid[k] !== 1) throw invalidInput('Invalid prediction validity bit')
      if (!isInsidePatchGrid(plan, x + i + 0.5, y + j + 0.5))
        throw invalidInput('Prediction marks padding or masked pixels valid')
      if (!Number.isFinite(p.data[k]) || (labels && !Number.isSafeInteger(p.data[k])))
        throw invalidInput('Expected finite scores or safe integer labels')
    }
  }
  // Borrowed prediction views can retain large model buffers. Copy only the compact samples.
  return {
    index: p.index,
    id: p.id,
    data: Float64Array.from(p.data),
    valid: Uint8Array.from(p.valid),
  }
}

function output(region: RoiTileRegion): PredictionTile {
  const n = region.width * region.height
  return { ...region, data: new Float64Array(n), weights: new Uint32Array(n) }
}

export function stitchWorkingBytes(
  plan: PatchPlan,
  policy: StitchOptions['policy'],
  maxReorder: number,
) {
  const {
    size: [w, h],
    halo,
  } = plan.request
  const ringRows = Math.min(plan.height, h - 2 * halo)
  return (
    (maxReorder + 1) * w * h * 9 + (policy === 'core' ? w * h : plan.width * (ringRows + 1)) * 12
  )
}

/** Sink writes are provisional until this resolves. Discard partial output on any error. */
export async function stitchPredictions(
  plan: PatchPlan,
  results: Predictions,
  sink: Sink,
  options: StitchOptions,
) {
  const { policy, kind, maxReorder = 0, signal } = options
  throwIfAborted(signal)
  if (
    !['core', 'mean'].includes(policy) ||
    !['labels', 'scores'].includes(kind) ||
    (kind === 'labels' && policy === 'mean')
  )
    throw invalidInput('Use core ownership for categorical labels')
  if (!Number.isSafeInteger(maxReorder) || maxReorder < 0 || maxReorder > 1024)
    throw invalidInput('Invalid reorder limit')
  const { width, height } = plan
  const {
    size: [w, h],
    halo,
    stride,
  } = plan.request
  const ringRows = Math.min(height, h - 2 * halo)
  const bytes = stitchWorkingBytes(plan, policy, maxReorder)
  if (
    !Number.isSafeInteger(bytes) ||
    bytes > positiveInteger(options.maxWorkingBytes ?? 67108864, 'maxWorkingBytes') ||
    bytes > 2147483647
  )
    throw limitExceeded('Stitch working set exceeds budget')
  const ring = policy === 'mean' ? output({ x: 0, y: 0, width, height: ringRows }) : undefined
  let expected = 0,
    completed = 0,
    covered = 0
  async function emit(tile: PredictionTile) {
    throwIfAborted(signal)
    for (const n of tile.weights) if (n) covered++
    await sink(tile)
    throwIfAborted(signal)
  }
  async function process(p: PatchPrediction) {
    const { x, y, core } = plan.geometry(p.index)
    if (!ring) {
      const tile = output({ x: x + core.x, y: y + core.y, width: core.width, height: core.height })
      let k = 0
      for (let j = core.y; j < core.y + core.height; j++) {
        for (let i = core.x; i < core.x + core.width; i++, k++) {
          const offset = j * w + i
          if (!p.valid[offset]) continue
          tile.data[k] = p.data[offset] ?? 0
          tile.weights[k] = 1
        }
      }
      await emit(tile)
      return
    }
    for (let j = halo; j < h - halo && j + y < height; j++) {
      const row = ((j + y) % ringRows) * width
      for (let i = halo; i < w - halo && i + x < width; i++) {
        const offset = j * w + i
        if (!p.valid[offset]) continue
        const k = row + x + i
        const sum = (ring.data[k] ?? 0) + (p.data[offset] ?? 0)
        const n = (ring.weights[k] ?? 0) + 1
        if (!Number.isFinite(sum) || n > 4294967295)
          throw limitExceeded('Score sum or weight overflow')
        ring.data[k] = sum
        ring.weights[k] = n
      }
    }
    if ((p.index + 1) % plan.columns !== 0) return
    const end = p.index + 1 === plan.count ? height : y + halo + stride[1]
    for (; completed < end; completed++) {
      const row = (completed % ringRows) * width
      const tile = output({ x: 0, y: completed, width, height: 1 })
      for (let i = 0; i < width; i++) {
        const n = ring.weights[row + i] ?? 0
        tile.weights[i] = n
        tile.data[i] = n ? (ring.data[row + i] ?? 0) / n : 0
        ring.weights[row + i] = 0
        ring.data[row + i] = 0
      }
      await emit(tile)
    }
  }
  const pending = new Map<number, PatchPrediction>()
  for await (const p of results) {
    throwIfAborted(signal)
    if (p.index < expected || pending.has(p.index)) throw invalidInput('Duplicate prediction')
    if (p.index > expected + maxReorder) throw limitExceeded('Prediction outside reorder limit')
    pending.set(p.index, checked(plan, p, kind === 'labels'))
    while (pending.has(expected)) {
      const next = pending.get(expected)
      if (!next) throw invalidInput('Missing prediction')
      pending.delete(expected++)
      await process(next)
    }
  }
  throwIfAborted(signal)
  if (expected !== plan.count) throw invalidInput(`Missing prediction at patch ${expected}`)
  return { covered, uncovered: width * height - covered, workingBytes: bytes }
}

export async function collectPredictions(
  plan: PatchPlan,
  results: Predictions,
  options: StitchOptions,
) {
  throwIfAborted(options.signal)
  const budget = positiveInteger(options.maxWorkingBytes ?? 67108864, 'maxWorkingBytes')
  const { width, height } = plan
  const bytes = width * height * 12
  if (bytes >= budget || bytes > 268435456) throw limitExceeded('Use a tile sink for this output')
  const out = output({ x: 0, y: 0, width, height })
  const summary = await stitchPredictions(
    plan,
    results,
    (tile) => {
      for (let j = 0; j < tile.height; j++) {
        const dest = (tile.y + j) * width + tile.x,
          start = j * tile.width
        out.data.set(tile.data.subarray(start, start + tile.width), dest)
        out.weights.set(tile.weights.subarray(start, start + tile.width), dest)
      }
    },
    { ...options, maxWorkingBytes: budget - bytes },
  )
  return { ...out, ...summary, workingBytes: summary.workingBytes + bytes }
}

/** Continuous patch coordinates. Accept only the owning core, so exact seam duplicates disappear. */
export function ownedPatchPoint(
  plan: PatchPlan,
  index: number,
  point: RoiPoint,
  valid: Uint8Array,
) {
  const patch = plan.geometry(index)
  const { x, y, core, fromBase } = patch
  const [w, h] = plan.request.size
  if (valid.length !== w * h || !Number.isFinite(point.x) || !Number.isFinite(point.y))
    throw invalidInput('Invalid patch point or mask')
  // A fractional spacing can put an exact seam just below its integer edge
  // after projection. Match only the round trip of that particular internal edge.
  function local(axis: 'x' | 'y', size: number, limit: number) {
    const value = point[axis]
    const edge = Math.round(value)
    if (edge === value || (edge !== core[axis] && edge !== core[axis] + size)) return value
    const global = patch[axis] + edge
    if (global <= 0 || global >= limit) return value
    const scale = axis === 'x' ? 0 : 4,
      offset = axis === 'x' ? 2 : 5
    const base = global * plan.gridToBase[scale] + plan.gridToBase[offset]
    return base * fromBase[scale] + fromBase[offset] === value ? edge : value
  }
  const px = local('x', core.width, plan.width),
    py = local('y', core.height, plan.height)
  if (
    px < core.x ||
    py < core.y ||
    px >= core.x + core.width ||
    py >= core.y + core.height ||
    valid[Math.floor(py) * w + Math.floor(px)] !== 1 ||
    !isInsidePatchGrid(plan, x + px, y + py)
  )
    return undefined
  return mapPoint(plan.gridToBase, { x: x + px, y: y + py })
}
