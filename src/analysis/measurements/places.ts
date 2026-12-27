import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded } from '../../errors.ts'
import type { ScientificAxisDescriptor, ScientificDataset } from '../../scientific/dataset.ts'
import { finiteNumber, recordValue } from '../../scientific/input-values.ts'
import { scalarNoData } from '../../scientific/scalar-no-data.ts'
import { spectralStorage } from '../../scientific/spectra-source.ts'
import { decimalCenter, spectralCenter } from '../../scientific/spectral-center.ts'
import { resolveSpectralWindows } from '../../scientific/spectral-window-plan.ts'
import {
  type PreparedSpectralWindows,
  prepareResolvedSpectralWindows,
  reduceSelectedSpectra,
} from '../../scientific/spectral-windows.ts'
import { planSpectrumRuns, readSpectrumRuns } from '../../scientific/spectrum-runs.ts'
import { parseQuestion, type Question } from './question.ts'
import type { PeakRatioRequest } from './request.ts'
import { spectralRequest } from './spectral.ts'

type Bounds = { readonly above?: number; readonly below?: number; readonly saturation?: number }
type Order = 'file' | 'highest' | 'lowest'
export type PlaceQuestion = Extract<Question, { operation: 'peak-ratio' }> &
  Bounds &
  ({ readonly above: number } | { readonly below: number } | { readonly order: Order }) & {
    readonly order?: Order
    readonly reject?: 'windows' | 'spectrum'
    readonly offset?: number
    readonly take?: number
    readonly spectra?: boolean
  }

export function placeQuestion(value: unknown) {
  const {
    above,
    below,
    saturation,
    reject = 'windows',
    order,
    offset = 0,
    take = 16,
    spectra = true,
    ...base
  } = recordValue(value, 'Peak ratio')
  if (order !== undefined && order !== 'file' && order !== 'highest' && order !== 'lowest')
    throw invalidInput('Set order to "highest", "lowest" or "file".')
  if (reject !== 'windows' && reject !== 'spectrum')
    throw invalidInput(
      'Set reject to "windows" or "spectrum". Set saturation to the first clipped count.',
    )
  const request = parseQuestion(base)
  if (
    request.operation !== 'peak-ratio' ||
    (above === undefined && below === undefined && order === undefined)
  )
    throw invalidInput(
      'Set above, below or order ("highest", "lowest" or "file") on a peak-ratio request.',
    )
  const bounds = {
    ...(above === undefined ? {} : { above: finiteNumber(above, 'above') }),
    ...(below === undefined ? {} : { below: finiteNumber(below, 'below') }),
    ...(saturation === undefined ? {} : { saturation: finiteNumber(saturation, 'saturation') }),
  }
  if ((bounds.above ?? -Infinity) >= (bounds.below ?? Infinity))
    throw invalidInput('Set above to a smaller number than below.')
  if (
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= request.roi.width * request.roi.height
  )
    throw invalidInput('Set offset to a whole number from 0 to one less than the number of places.')
  if (typeof take !== 'number' || !Number.isSafeInteger(take) || take < 1 || take > 32)
    throw invalidInput('Choose take from 1 to 32. Use offset for the next places.')
  if (typeof spectra !== 'boolean') throw invalidInput('Set spectra to true or false.')
  return { request, bounds, offset, take, spectra, reject, order } as const
}

export interface RatioPlace {
  readonly x: number
  readonly y: number
  readonly stage?: { readonly x: number; readonly y: number; readonly unit: string }
  readonly sumA: number | null
  readonly meanA: number | null
  readonly netA: number | null
  readonly sumB: number | null
  readonly meanB: number | null
  readonly netB: number | null
  readonly ratio: number | null
  readonly reason?: string
  readonly sample?: {
    readonly channel: number
    readonly position: number
    readonly value: number | string
  }
}

function coordinate(axis: ScientificAxisDescriptor, index: number) {
  const c = axis.coordinates
  const value =
    c.type === 'linear'
      ? c.origin + index * c.step
      : c.type === 'lookup'
        ? c.values[index]
        : undefined
  if (value === undefined || !Number.isFinite(value))
    throw invalidInput('Check the axis calibration.')
  return value
}

const numeric = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : null)

/** One line of the table for a place. A place without a ratio gives the reason. */
const lineOf = ({ x, y, stage, ratio, netA, netB, reason, sample }: RatioPlace) =>
  [
    x,
    y,
    stage?.x,
    stage?.y,
    stage?.unit,
    ratio,
    netA,
    netB,
    sample?.channel,
    sample?.position,
    sample?.value,
    reason && `"${reason}"`,
  ]
    .map((value) => value ?? '')
    .join(',')
const head = 'column,row,stage x,stage y,stage unit,ratio,net A,net B,channel,position,value,reason'

// Keep the worst of the retained places at the root. A better place reuses its trace.
// A deep page keeps only the calculations and reads up to 32 traces again at the end.
function rankedPlaces(limit: number, order: Order, fastY: boolean, bands: number) {
  type Entry = { place: RatioPlace; trace?: Float64Array }
  const heap: Entry[] = []
  const direction = order === 'highest' ? -1 : order === 'lowest' ? 1 : 0
  function compare(a: RatioPlace, b: RatioPlace) {
    return (
      direction * ((a.ratio ?? 0) - (b.ratio ?? 0)) ||
      (fastY ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x)
    )
  }
  function add(place: RatioPlace) {
    let i = heap.length
    let entry: Entry
    if (i < limit) {
      entry = bands ? { place, trace: new Float64Array(bands) } : { place }
      while (i > 0) {
        const parent = (i - 1) >> 1
        const other = heap[parent]
        if (!other || compare(other.place, place) >= 0) break
        heap[i] = other
        i = parent
      }
    } else {
      const worst = heap[0]
      if (!worst || compare(place, worst.place) >= 0) return
      entry = worst
      entry.place = place
      i = 0
      while (true) {
        let child = 2 * i + 1
        let other = heap[child]
        if (!other) break
        const right = heap[child + 1]
        if (right && compare(right.place, other.place) > 0) {
          child++
          other = right
        }
        if (compare(place, other.place) >= 0) break
        heap[i] = other
        i = child
      }
    }
    heap[i] = entry
    return entry.trace
  }
  return {
    add,
    page: (offset: number) => heap.sort((a, b) => compare(a.place, b.place)).slice(offset),
  }
}

// WiRE has no missing marker. Both comparisons also exclude NaN and infinities.
function firstBadCount(samples: Float32Array, start: number, length: number, ceiling: number) {
  for (let k = 0; k < length; k++) {
    const value = samples[start + k] ?? Number.NaN
    if (!(value < ceiling && value > -Infinity)) return k
  }
  return length
}

// A contiguous row already has every channel in pixel order. Check it before the next
// read replaces it. Keep the same read limits and reduction kernels as the tile reader.
async function* placeTiles(
  dataset: ScientificDataset,
  prepared: PreparedSpectralWindows,
  options: AbortOptions,
) {
  const { plan } = prepared
  const { selection, spectralAxis, selectedIndices, maximumReadBytes } = plan
  const runs =
    plan.access === 'interleaved-spectra' && plan.tileWidth === selection.width
      ? planSpectrumRuns(dataset, spectralAxis, selection, selectedIndices, maximumReadBytes)
      : undefined
  if (runs?.layout.fastAxis !== 'x' || selectedIndices.length !== runs.layout.bands) {
    yield* prepared.read(options)
    return
  }
  const missing = scalarNoData(dataset.descriptor, selection.resolutionLevel)
  for await (const run of readSpectrumRuns(runs, { ...selection, ...options })) {
    const { data: samples, count: width, target } = run
    if (
      !(
        samples instanceof Float32Array ||
        samples instanceof Uint16Array ||
        samples instanceof Int16Array
      )
    )
      throw invalidInput('Expected WDF or ENVI samples.')
    const x = selection.x + (target % selection.width)
    const y = selection.y + Math.floor(target / selection.width)
    const row = { ...selection, x, y, width, height: 1 }
    const { values } = reduceSelectedSpectra(
      { ...plan, selection: row },
      samples,
      missing,
      options.signal,
    )
    yield { x, y, width, height: 1, samples, planeStrideElements: width, data: values }
  }
}

/**
 * Spectra and details stay for the requested part of each list. The table has all matches and all
 * places without a ratio, in about 100 bytes each.
 */
export async function scanPlaces(
  dataset: ScientificDataset,
  request: PeakRatioRequest,
  { bounds, take, offset, spectra, reject, order }: ReturnType<typeof placeQuestion>,
  maxWorkingBytes: number,
  options: AbortOptions,
  withTable = true,
  full = true,
) {
  const axes = dataset.descriptor.axes
  const xAxis = axes.find((a) => a.id === 'x')
  const yAxis = axes.find((a) => a.id === 'y')
  const axis = axes.find((a) => a.id === request.spectralAxis)
  if (!xAxis || !yAxis || !axis || axis.kind !== 'spectral')
    throw invalidInput('Choose the spectral axis and spatial map listed by inspect.')
  const resolved = resolveSpectralWindows(
    dataset.descriptor,
    spectralRequest(request, maxWorkingBytes),
  )
  if (spectra && axis.length > 65536)
    throw limitExceeded('A spectrum exceeds 65536 channels. Set spectra to false.')
  let low = Infinity,
    high = -Infinity
  const centers: number[] = []
  const centerAt = spectralCenter(axis)
  const decimalAt = decimalCenter(axis)
  for (let i = 0; i < axis.length; i++) {
    const v = centerAt(i)
    low = Math.min(low, v, decimalAt(i))
    high = Math.max(high, v, decimalAt(i))
    if (full) centers.push(v)
  }
  const cautions: string[] = resolved.warning ? [resolved.warning] : []
  const channels: Record<string, readonly number[]> = {}
  for (const output of resolved.outputs) {
    if (output.kind !== 'window') continue
    const key = output.name.replace('sum', 'peak').replace('mean', 'background')
    if (output.from < low || output.to > high) {
      const range = `${low} to ${high} ${axis.unit}`
      if (key.startsWith('peak')) throw invalidInput(`Choose ${key} within ${range}.`)
      cautions.push(`${key} extends beyond the axis. Only centers within ${range} count.`)
    }
    channels[key] = output.indices
  }
  let plan = {
    ...resolved,
    retainSamples: true,
    ...(full ? { centers, selectedIndices: centers.map((_, i) => i) } : {}),
  }
  let prepared: PreparedSpectralWindows
  try {
    prepared = prepareResolvedSpectralWindows(dataset, plan)
  } catch (error) {
    // An optional check must not cost a caller the answer under a small working limit.
    if (
      !full ||
      spectra ||
      reject === 'spectrum' ||
      !(error instanceof ImageError) ||
      error.code !== 'LIMIT_EXCEEDED'
    )
      throw error
    full = false
    plan = { ...resolved, retainSamples: true }
    prepared = prepareResolvedSpectralWindows(dataset, plan)
  }
  const { sampleType, missingSamples } = prepared.plan
  const maximum =
    sampleType === 'int16'
      ? 32767
      : sampleType === 'uint16'
        ? 65535
        : sampleType === 'uint32'
          ? 4294967295
          : 3.4028234663852886e38
  const ceiling = Math.min(bounds.saturation ?? Infinity, maximum)
  const selected = resolved.selectedIndices
  const stride = full ? axis.length : selected.length
  const inWindow = new Uint8Array(axis.length)
  for (const k of selected) inWindow[k] = 1
  if (!full && stride < axis.length)
    cautions.push(
      'Only the four windows were checked. Set reject to "spectrum" to check every channel.',
    )
  const floor = sampleType === 'int16' ? -32768 : -Infinity
  const above = bounds.above ?? -Infinity,
    below = bounds.below ?? Infinity
  const layout = spectralStorage.get(dataset)
  const fastY = order !== undefined && !!layout && 'fastAxis' in layout && layout.fastAxis === 'y'
  const limit = offset + take
  const ranked = (order !== undefined && order !== 'file') || fastY
  const keep = ranked ? limit : take
  const best = rankedPlaces(keep, order ?? 'file', fastY, spectra && keep <= 32 ? stride : 0)
  const gaps = rankedPlaces(fastY ? limit : take, 'file', fastY, 0)
  let outside = 0,
    outsideMatches = 0
  const hits = withTable ? ['x,y,ratio'] : undefined
  const table = withTable ? [head] : undefined
  let matches = 0,
    missing = 0,
    visited = 0
  for await (const tile of placeTiles(dataset, prepared, options)) {
    try {
      throwIfAborted(options.signal)
      const { samples, data, planeStrideElements: n } = tile
      if (!samples) throw invalidInput('Missing tile samples.')
      const counts =
        samples instanceof Float32Array && missingSamples.length === 0 ? samples : undefined
      const count = tile.width * tile.height
      visited += count
      for (let i = 0; i < count; i++) {
        const netA = data[4 * n + i] ?? Number.NaN,
          netB = data[5 * n + i] ?? Number.NaN
        const ratio = data[6 * n + i] ?? Number.NaN
        let reason: string | undefined
        let sample: RatioPlace['sample']
        let affected = false
        const first = counts ? firstBadCount(counts, i * stride, stride, ceiling) : 0
        for (let j = first; j < stride; j++) {
          const v = samples[i * stride + j] ?? Number.NaN
          if (v > floor && v < ceiling && !missingSamples.includes(v)) continue
          const channel = full ? j : (selected[j] ?? 0)
          if (reject === 'windows' && !inWindow[channel]) {
            affected = true
            continue
          }
          sample = {
            channel,
            position: centerAt(channel),
            value: Number.isFinite(v) ? v : String(v),
          }
          const where = inWindow[channel] ? 'in a window' : 'outside the windows'
          reason =
            !Number.isFinite(v) || missingSamples.includes(v)
              ? `Missing or nonfinite sample ${where}.`
              : `Possible saturation ${where}. Check the detector limit.`
          break
        }
        if (!reason) {
          if (netB <= 0) reason = 'Peak B is zero or negative after background subtraction.'
          else if (netA < 0) reason = 'Background A exceeds peak A.'
          else if (!Number.isFinite(ratio)) reason = 'The corrected ratio is not finite.'
        }
        if (!reason) {
          if (affected) outside++
          if (!(ratio > above && ratio < below)) continue
          if (affected) outsideMatches++
        }
        const index = reason ? missing++ : matches++
        const isShown = (reason ? fastY : ranked) || (index >= offset && index < limit)
        if (!isShown && !table) continue
        const x = tile.x + (i % tile.width),
          y = tile.y + Math.floor(i / tile.width)
        const stage =
          xAxis.unit &&
          xAxis.unit === yAxis.unit &&
          xAxis.coordinates.type !== 'index' &&
          yAxis.coordinates.type !== 'index'
            ? { x: coordinate(xAxis, x), y: coordinate(yAxis, y), unit: xAxis.unit }
            : undefined
        const place: RatioPlace = {
          x,
          y,
          ...(stage ? { stage } : {}),
          sumA: numeric(data[i]),
          meanA: numeric(data[n + i]),
          sumB: numeric(data[2 * n + i]),
          meanB: numeric(data[3 * n + i]),
          netA: numeric(netA),
          netB: numeric(netB),
          ratio: reason ? null : ratio,
          ...(reason ? { reason } : {}),
          ...(sample ? { sample } : {}),
        }
        table?.push(lineOf(place))
        if (!reason) hits?.push(`${x},${y},${ratio}`)
        if (!isShown) continue
        const trace = (reason ? gaps : best).add(place)
        if (trace) trace.set(samples.subarray(i * stride, (i + 1) * stride))
      }
    } finally {
      if ('release' in tile) tile.release()
    }
  }
  if (visited !== request.roi.width * request.roi.height)
    throw invalidInput('Incomplete map. Check the region.')
  if (outside)
    cautions.push(
      `Missing, nonfinite or saturated samples outside the windows affect ${outside} of ${visited - missing} usable places and ${outsideMatches} of ${matches} matches. Set "reject":"spectrum" to exclude them.`,
    )
  const invalid = gaps.page(fastY ? offset : 0).map((entry) => entry.place)
  const page = best.page(ranked ? offset : 0)
  const rows = page.map((entry) => entry.place)
  const traces: Float64Array[] = []
  if (spectra)
    for (const { place, trace } of page) {
      if (trace) {
        traces.push(trace)
        continue
      }
      const selection = { ...plan.selection, x: place.x, y: place.y, width: 1, height: 1 }
      const point = prepareResolvedSpectralWindows(dataset, { ...plan, selection })
      for await (const tile of point.read(options)) {
        try {
          if (!tile.samples || tile.data[6 * tile.planeStrideElements] !== place.ratio)
            throw invalidInput('The spectrum changed. Run again with a stable file.')
          traces.push(Float64Array.from(tile.samples))
        } finally {
          tile.release()
        }
      }
    }
  const more = Math.max(matches, missing) > offset + take
  return {
    size: { width: xAxis.length, height: yAxis.length },
    answer: { visited, matches, invalid: missing, other: visited - matches - missing },
    request: { ...request, ...bounds, offset, take, spectra, reject, ...(order ? { order } : {}) },
    channels,
    cautions,
    rows,
    invalid,
    centers,
    traces,
    missingSamples,
    ...(hits ? { matchesCsv: `${hits.join('\r\n')}\r\n` } : {}),
    ...(table ? { table: `${table.join('\r\n')}\r\n` } : {}),
    ...(more ? { nextOffset: offset + take } : {}),
  }
}
