import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  positiveInteger,
  requiredString,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import type { NumericArray } from '../../scientific/numeric-tile.ts'
import { scalarNoData, usableScalar } from '../../scientific/scalar-no-data.ts'
import { readScalarStrips } from '../../scientific/scalar-strips.ts'
import { packedSpectra } from '../../scientific/spectra-source.ts'
import { decimalCenter, inWindow, spectralCenter } from '../../scientific/spectral-center.ts'
import { planSpectrumRuns, readSpectrumRuns } from '../../scientific/spectrum-runs.ts'
import { coordinateFrame, type PlaneBinding, type Registration, requireFrame } from './frame.ts'
import { planRegisteredRegion, type RegionLimits } from './region.ts'

export interface CountWindow {
  readonly name: string
  /** 'bin' means inclusive zero-based indices. Otherwise match the axis unit exactly. */
  readonly unit: string
  readonly from: number
  readonly to: number
}
export interface CountRecipe {
  readonly roi: unknown
  readonly windows: readonly CountWindow[]
  /** Known gaps, in zero-based detector row coordinates. */
  readonly missingRows?: readonly number[]
}
export interface CountTarget {
  readonly dataset: ScientificDataset
  readonly binding: PlaneBinding
}
export interface CountLimits extends RegionLimits {
  readonly maxWorkingBytes?: number
  readonly maxSamples?: number
}
export interface CountSamples {
  readonly x: number
  readonly y: number
  /** One XY row, native bin fastest. Borrowed until the callback returns. */
  readonly counts: Float64Array
  /** 1 for counted spectra, 2 for invalid spectra. */
  readonly validity: Uint8Array
}
export interface CountRunOptions extends AbortOptions {
  readonly onSamples?: (samples: CountSamples) => void | Promise<void>
}

function selectBins(
  axis: ScientificAxisDescriptor,
  windows: readonly CountWindow[],
  earlier: boolean,
) {
  if (!Array.isArray(windows) || windows.length > 64) throw invalidInput('Select up to 64 windows')
  const names = new Set<string>()
  const c = axis.coordinates
  const centerAt = spectralCenter(axis)
  const decimalAt = earlier ? centerAt : decimalCenter(axis)
  return Object.freeze(
    windows.map((window: CountWindow) => {
      const { name, from, to, unit } = window
      requiredString(name, 'window name')
      if (
        names.has(name) ||
        name.length > 128 ||
        !Number.isFinite(from) ||
        !Number.isFinite(to) ||
        from > to
      )
        throw invalidInput('Expected unique window names and finite ordered bounds')
      names.add(name)
      const bin = unit === 'bin'
      if (
        !bin &&
        (!axis.unit || unit !== axis.unit || (c.type !== 'linear' && c.type !== 'lookup'))
      )
        throw unsupportedOperation(
          'Window requires matching energy calibration. Use bin indices instead',
        )
      if (
        bin &&
        (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to >= axis.length)
      )
        throw invalidInput('Bin bounds must be valid channel indices')
      const indices: number[] = []
      for (let i = 0; i < axis.length; i++) {
        if (bin ? i >= from && i <= to : inWindow(centerAt(i), decimalAt(i), from, to))
          indices.push(i)
      }
      if (!indices.length) throw invalidInput('No channel centers in window')
      return Object.freeze({ name, from, to, unit, indices: Object.freeze(indices) })
    }),
  )
}

function add(a: number, b: number) {
  const value = a + b
  if (!Number.isSafeInteger(value))
    throw limitExceeded('Detector count total exceeds safe integer range')
  return value
}

function sumSpectra(
  sums: Float64Array,
  input: Exclude<NumericArray, BigInt64Array | BigUint64Array>,
) {
  for (let i = 0; i < input.length; ) {
    for (let k = 0; k < sums.length; k++) sums[k] = (sums[k] ?? 0) + (input[i++] ?? 0)
  }
}

/** Plan against the target's native storage. The reusable recipe contains no registration. */
export function planRegisteredSpectrum(
  target: CountTarget,
  registration: Registration,
  recipe: CountRecipe,
  limits: CountLimits = {},
  /** Repeat a result of version 1.0.0, which compared only calculated positions. */
  earlier = false,
) {
  const { dataset, binding } = target
  const { descriptor } = dataset
  const frame = coordinateFrame(descriptor, binding)
  requireFrame(frame, registration.to)
  const { series: axis, displayAxes, fixedIndices, resolutionLevel } = frame
  if (
    !axis ||
    !descriptor.capabilities.regionReads ||
    descriptor.components.length !== 1 ||
    descriptor.components[0]?.unit !== 'counts' ||
    !['uint8', 'uint16', 'uint32'].includes(descriptor.sampleType)
  )
    throw unsupportedOperation('Select a spatial count dataset and a varying detector axis')
  const channels = axis.length
  const axisId = axis.id
  if (channels > 65536) throw limitExceeded('At most 65536 detector bins')
  const budget = positiveInteger(limits.maxWorkingBytes ?? 8388608, 'maxWorkingBytes')
  const fixed = channels * 12
  const perPixel = channels * 24 + 2
  const capacity = Math.floor((budget - fixed) / perPixel)
  if (capacity < 1) throw limitExceeded('Insufficient working bytes for one spectrum')
  const windows = selectBins(axis, recipe.windows, earlier)
  const gaps = recipe.missingRows ?? []
  if (
    !Array.isArray(gaps) ||
    gaps.length > 65536 ||
    gaps.some((y) => !Number.isSafeInteger(y) || y < 0 || y >= frame.height)
  )
    throw invalidInput('Missing rows must be valid detector indices')
  const missingRows = new Set<number>(gaps)
  const region = planRegisteredRegion(registration, recipe.roi, {
    ...limits,
    tileWidth: Math.min(capacity, limits.tileWidth ?? 256),
  })
  if (region.candidates * channels > positiveInteger(limits.maxSamples ?? 536870912, 'maxSamples'))
    throw limitExceeded('Reduce the detector bounds or raise maxSamples')
  const missing = scalarNoData(descriptor, resolutionLevel)
  const packed =
    resolutionLevel === 0 &&
    displayAxes[0] === 'x' &&
    displayAxes[1] === 'y' &&
    fixedIndices.length === 0
      ? packedSpectra.get(dataset)
      : undefined
  const selection = { displayAxes, fixedIndices, resolutionLevel, ...region.bounds }
  const native = planSpectrumRuns(
    dataset,
    axis.id,
    selection,
    [0, channels - 1],
    Math.min(budget - fixed, 1048576),
  )
  const bytes = rasterSampleBytes(descriptor.sampleType)
  const access = packed ? 'indexed-events' : native ? 'contiguous-spectra' : 'scalar-planes'
  const width = region.candidates ? Math.min(region.tileWidth, region.bounds.width) : 0
  // Each destination contributes at most one unsigned sample per bin.
  // Prove the worst-case sum once before skipping the general missing-value pass.
  const exact =
    Number.isNaN(missing.sample) &&
    Number.isNaN(missing.spatial) &&
    missing.excluded === undefined &&
    missing.others === undefined &&
    missing.minimum === undefined &&
    region.candidates <= Math.floor(Number.MAX_SAFE_INTEGER / (2 ** (8 * bytes) - 1))
  const costs = {
    access,
    maximumSamples: region.candidates * channels,
    maximumLogicalBytes: region.candidates * channels * bytes,
    maximumWorkingBytes: fixed + perPixel * width,
    // Spectrum, packed scratch, expanded row, validity and one membership strip.
    ownedArrayBytes: fixed + width * (8 * channels + 2),
    directArrayBytes: fixed + width,
    transferBytes: packed ? 0 : null,
  }
  async function run(options: CountRunOptions = {}) {
    const { signal, onSamples } = options
    throwIfAborted(signal)
    const spectrum = new Float64Array(channels)
    const direct = exact && !onSamples && (packed?.axisId === axisId || !!native)
    const scratch = new Float64Array(direct ? 0 : width * channels)
    const bins = new Uint32Array(channels)
    const validity = new Uint8Array(direct ? 0 : width)
    let selected = 0,
      included = 0,
      invalid = 0,
      missingCoverage = 0,
      outsideOverlap = 0,
      calls = 0,
      decodedSamples = 0
    for (const tile of region.masks(signal)) {
      outsideOverlap += tile.outsideOverlap
      for (let offset = 0; offset < tile.data.length; ) {
        if (!tile.data[offset]) {
          offset++
          continue
        }
        const start = offset
        while (tile.data[offset]) offset++
        const count = offset - start
        selected += count
        if (missingRows.has(tile.y)) {
          missingCoverage += count
          continue
        }
        const x = tile.x + start,
          y = tile.y
        const request = {
          displayAxes,
          fixedIndices,
          resolutionLevel,
          x,
          y,
          width: count,
          height: 1,
          ...(signal ? { signal } : {}),
        }
        throwIfAborted(signal)
        if (packed && packed.axisId === axisId) {
          for (let p = 0; p < count; p++) {
            packed.readCounts(x + p, y, 0, bins)
            if (direct) sumSpectra(spectrum, bins)
            else scratch.set(bins, p * channels)
          }
          packed.recordBlock?.()
          calls++
        } else if (native) {
          for await (const span of readSpectrumRuns(native, request)) {
            if (direct) sumSpectra(spectrum, span.data)
            else scratch.set(span.data, span.target * channels)
            calls++
          }
        } else {
          for (let k = 0; k < channels; k++) {
            throwIfAborted(signal)
            const plane = {
              ...request,
              fixedIndices: [...fixedIndices, { axisId, index: k }],
            }
            for await (const strip of readScalarStrips(dataset, plane)) {
              for (let p = 0; p < count; p++)
                scratch[p * channels + k] = strip.data[p] ?? Number.NaN
              calls++
            }
          }
        }
        decodedSamples += count * channels
        if (direct) {
          included += count
          continue
        }
        for (let p = 0; p < count; p++) {
          const base = p * channels
          let valid = true
          for (let k = 0; k < channels; k++) {
            const v = scratch[base + k] ?? Number.NaN
            if (!usableScalar(v, missing)) {
              valid = false
              break
            }
            if (!Number.isSafeInteger(v) || v < 0)
              throw invalidInput('Unsigned native counts required')
          }
          validity[p] = valid ? 1 : 2
          if (!valid) {
            invalid++
            continue
          }
          included++
          for (let k = 0; k < channels; k++)
            spectrum[k] = add(spectrum[k] ?? 0, scratch[base + k] ?? 0)
        }
        if (onSamples)
          await onSamples({
            x,
            y,
            counts: scratch.subarray(0, count * channels),
            validity: validity.subarray(0, count),
          })
        throwIfAborted(signal)
      }
    }
    const totals = windows.map((w) => {
      let total = 0
      for (const k of w.indices) total = add(total, spectrum[k] ?? 0)
      return { name: w.name, counts: included ? total : null }
    })
    const status = !selected
      ? 'empty'
      : !included
        ? 'unavailable'
        : invalid || missingCoverage || region.clipped
          ? 'partial'
          : 'complete'
    return {
      status,
      unit: 'counts' as const,
      selected,
      included,
      invalid,
      missingCoverage,
      excluded: region.candidates - selected,
      outsideOverlap,
      outsideRoi: region.candidates - selected - outsideOverlap,
      spectrum,
      totals,
      observed: {
        calls,
        decodedSamples,
        logicalBytes: decodedSamples * bytes,
        peakOwnedBytes:
          spectrum.byteLength + bins.byteLength + scratch.byteLength + validity.byteLength + width,
        transferBytes: packed ? 0 : null,
      },
    }
  }
  return Object.freeze({ region, windows, channels, costs, run })
}
