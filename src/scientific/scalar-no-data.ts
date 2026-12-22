import { halfFloat } from '../float16.ts'
import type { ScientificDatasetDescriptor } from './dataset.ts'
import { writeRasterSample } from './samples.ts'

export interface ScalarNoData {
  readonly sample: number
  readonly spatial: number
  /** Samples from `low` through `high` are missing too. NaN when the file declares no range. */
  readonly low: number
  readonly high: number
}

/** Markers for samples kept in native storage. 64-bit samples never compare as rounded numbers. */
export interface SampleNoData extends ScalarNoData {
  readonly exactSample?: bigint | undefined
  readonly exactSpatial?: bigint | undefined
  /** NaN itself is a declared marker. Otherwise a NaN marker above means none is declared. */
  readonly nan: boolean
}

type NoDataDescriptor = Pick<
  ScientificDatasetDescriptor,
  'sampleType' | 'noDataValue' | 'noDataRange' | 'levels' | 'spatialReference'
>

const spatialMarker = (
  descriptor: NoDataDescriptor,
  level: number,
  component: number,
): number | string | undefined => {
  const noData =
    descriptor.levels?.find((item) => item.level === level)?.spatialReference?.noData ??
    descriptor.spatialReference?.noData
  return noData?.kind === 'scalar' ? noData.value : noData?.values[component]
}

// A decimal header value must compare at the precision of the stored samples.
// NaN never matches a finite sample when no marker is declared.
export const scalarNoData = (
  descriptor: NoDataDescriptor,
  level?: number,
  component = 0,
): ScalarNoData => {
  const marker = (input: number | string | undefined) => {
    if (input === undefined || (typeof input === 'string' && !input.trim())) return Number.NaN
    const value = Number(input)
    if (descriptor.sampleType === 'float32') return Math.fround(value)
    if (descriptor.sampleType === 'float16') {
      const view = new DataView(new ArrayBuffer(2))
      writeRasterSample(view, 0, 'float16', value)
      return halfFloat(view.getUint16(0))
    }
    return value
  }
  return {
    sample: marker(descriptor.noDataValue),
    spatial: marker(level === undefined ? undefined : spatialMarker(descriptor, level, component)),
    low: descriptor.noDataRange?.[0] ?? Number.NaN,
    high: descriptor.noDataRange?.[1] ?? Number.NaN,
  }
}

export const usableScalar = (value: number, missing: ScalarNoData): boolean =>
  Number.isFinite(value) &&
  value !== missing.sample &&
  value !== missing.spatial &&
  !(value >= missing.low && value <= missing.high)

const exactMarker = (input: number | string | undefined): bigint | undefined => {
  if (typeof input === 'number') return Number.isSafeInteger(input) ? BigInt(input) : undefined
  const digits = input?.trim()
  return digits && /^[+-]?\d{1,20}$/u.test(digits) ? BigInt(digits) : undefined
}

/** Markers of one component at level zero, for operations that read native tiles. */
export const sampleNoData = (descriptor: NoDataDescriptor, component: number): SampleNoData => {
  const spatial = spatialMarker(descriptor, 0, component)
  return {
    ...scalarNoData(descriptor, 0, component),
    exactSample: exactMarker(descriptor.noDataValue),
    exactSpatial: exactMarker(spatial),
    nan: [descriptor.noDataValue, spatial].some(
      (marker) => String(marker).trim().toLowerCase() === 'nan',
    ),
  }
}

export const usableSample = (value: number | bigint, missing: SampleNoData): boolean =>
  typeof value === 'bigint'
    ? value !== missing.exactSample &&
      value !== missing.exactSpatial &&
      !(value >= missing.low && value <= missing.high)
    : usableScalar(value, missing)

/** JSON has no NaN. Descriptors read this spelling back as NaN. */
export const jsonNoDataValue = (value: number | undefined): number | 'NaN' | undefined =>
  Number.isNaN(value) ? 'NaN' : value
