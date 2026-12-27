import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { ScientificAxisDescriptor, ScientificDataset } from '../../scientific/dataset.ts'
import { finiteNumber, recordValue } from '../../scientific/input-values.ts'
import { resolveSpectralWindows } from '../../scientific/spectral-window-plan.ts'
import { prepareResolvedSpectralWindows } from '../../scientific/spectral-windows.ts'
import { parseQuestion, type Question } from './question.ts'
import type { PeakRatioRequest } from './request.ts'
import { spectralRequest } from './spectral.ts'

type Bounds = { readonly above?: number; readonly below?: number; readonly saturation?: number }
export type PlaceQuestion = Extract<Question, { operation: 'peak-ratio' }> &
  Bounds &
  ({ readonly above: number } | { readonly below: number }) & {
    readonly offset?: number
    readonly take?: number
    readonly spectra?: boolean
  }

export function placeQuestion(value: unknown) {
  const {
    above,
    below,
    saturation,
    offset = 0,
    take = 16,
    spectra = true,
    ...base
  } = recordValue(value, 'Peak ratio')
  const request = parseQuestion(base)
  if (request.operation !== 'peak-ratio' || (above === undefined && below === undefined))
    throw invalidInput('Set above or below on a peak-ratio request.')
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
  return { request, bounds, offset, take, spectra }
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
const lineOf = ({ x, y, stage, ratio, netA, netB, reason }: RatioPlace) =>
  [x, y, stage?.x, stage?.y, stage?.unit, ratio, netA, netB, reason && `"${reason}"`]
    .map((value) => value ?? '')
    .join(',')
const head = 'column,row,stage x,stage y,stage unit,ratio,net A,net B,reason'

/**
 * Spectra and details stay for the requested part of each list. The table has all matches and all
 * places without a ratio, in about 100 bytes each.
 */
export async function scanPlaces(
  dataset: ScientificDataset,
  request: PeakRatioRequest,
  { bounds, take, offset, spectra }: ReturnType<typeof placeQuestion>,
  maxWorkingBytes: number,
  options: AbortOptions,
  withTable = true,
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
  for (let i = 0; i < axis.length; i++) {
    const v = coordinate(axis, i)
    low = Math.min(low, v)
    high = Math.max(high, v)
    if (spectra) centers.push(v)
  }
  const cautions: string[] = []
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
  const prepared = prepareResolvedSpectralWindows(dataset, {
    ...resolved,
    retainSamples: true,
    ...(spectra ? { centers, selectedIndices: centers.map((_, i) => i) } : {}),
  })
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
  const stride = spectra ? axis.length : selected.length
  const positions = Int32Array.from(selected, (k, i) => (spectra ? k : i))
  const floor = sampleType === 'int16' ? -32768 : -Infinity
  const above = bounds.above ?? -Infinity,
    below = bounds.below ?? Infinity
  const rows: RatioPlace[] = [],
    invalid: RatioPlace[] = [],
    traces: Float64Array[] = []
  const table = withTable ? [head] : undefined
  let matches = 0,
    missing = 0,
    visited = 0
  for await (const tile of prepared.read(options)) {
    try {
      throwIfAborted(options.signal)
      const { samples, data, planeStrideElements: n } = tile
      if (!samples) throw invalidInput('Missing tile samples.')
      const count = tile.width * tile.height
      visited += count
      for (let i = 0; i < count; i++) {
        const netA = data[4 * n + i] ?? Number.NaN,
          netB = data[5 * n + i] ?? Number.NaN
        const ratio = data[6 * n + i] ?? Number.NaN
        let reason: string | undefined
        for (let j = 0; j < selected.length; j++) {
          const v = samples[i * stride + (positions[j] ?? 0)] ?? Number.NaN
          if (!Number.isFinite(v) || missingSamples.includes(v)) {
            reason = 'Missing or nonfinite sample in a window.'
            break
          }
          if (v >= ceiling || v <= floor) {
            reason = 'Possible saturation in a window. Check the detector limit.'
            break
          }
        }
        if (!reason) {
          if (netB <= 0) reason = 'Peak B is zero or negative after background subtraction.'
          else if (netA < 0) reason = 'Background A exceeds peak A.'
          else if (!Number.isFinite(ratio)) reason = 'The corrected ratio is not finite.'
        }
        if (!reason && !(ratio > above && ratio < below)) continue
        const index = reason ? missing++ : matches++
        const isShown = index >= offset && index - offset < take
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
        }
        table?.push(lineOf(place))
        if (!isShown) continue
        if (reason) invalid.push(place)
        else {
          rows.push(place)
          if (spectra)
            traces.push(Float64Array.from(samples.subarray(i * stride, (i + 1) * stride)))
        }
      }
    } finally {
      tile.release()
    }
  }
  if (visited !== request.roi.width * request.roi.height)
    throw invalidInput('Incomplete map. Check the region.')
  const more = Math.max(matches, missing) > offset + take
  return {
    size: { width: xAxis.length, height: yAxis.length },
    answer: { visited, matches, invalid: missing, other: visited - matches - missing },
    request: { ...request, ...bounds, offset, take, spectra },
    channels,
    cautions,
    rows,
    invalid,
    centers,
    traces,
    missingSamples,
    ...(table ? { table: `${table.join('\r\n')}\r\n` } : {}),
    ...(more ? { nextOffset: offset + take } : {}),
  }
}
