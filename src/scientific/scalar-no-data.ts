import { halfFloat } from '../float16.ts'
import type { ScientificDatasetDescriptor } from './dataset.ts'
import { writeRasterSample } from './samples.ts'

export interface ScalarNoData {
  readonly sample: number
  readonly spatial: number
  /** Further markers. Whole numbers are also held as `bigint` for 64-bit samples. */
  readonly others?: ReadonlySet<number | bigint>
  readonly excluded?: readonly [number, number]
  readonly minimum?: number | bigint
  readonly maximum?: number | bigint
}

/** Markers for samples kept in native storage. 64-bit samples never compare as rounded numbers. */
export interface SampleNoData extends ScalarNoData {
  readonly exactSample?: bigint | undefined
  readonly exactSpatial?: bigint | undefined
  /** NaN itself is a declared marker. Otherwise a NaN marker above means none is declared. */
  readonly nan: boolean
}

type NoDataFields = Pick<
  ScientificDatasetDescriptor,
  'noDataValue' | 'otherNoDataValues' | 'validRange' | 'noDataRange'
>
type NoDataDescriptor = NoDataFields &
  Pick<ScientificDatasetDescriptor, 'sampleType' | 'levels' | 'spatialReference'>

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
  const bound = (value: number | string) =>
    typeof value === 'string' ? BigInt(value) : marker(value)
  const { otherNoDataValues, validRange, noDataRange } = descriptor
  return {
    sample: marker(descriptor.noDataValue),
    spatial: marker(level === undefined ? undefined : spatialMarker(descriptor, level, component)),
    ...(otherNoDataValues
      ? {
          others: new Set(
            otherNoDataValues.flatMap((value) => {
              if (typeof value === 'string') return [BigInt(value)]
              const own = marker(value)
              return Number.isSafeInteger(own) ? [own, BigInt(own)] : [own]
            }),
          ),
        }
      : {}),
    ...(noDataRange ? { excluded: [marker(noDataRange[0]), marker(noDataRange[1])] as const } : {}),
    ...(validRange ? { minimum: bound(validRange[0]), maximum: bound(validRange[1]) } : {}),
  }
}

const listed = (
  value: number | bigint,
  { others, minimum, maximum, excluded }: ScalarNoData,
): boolean =>
  (minimum !== undefined && value < minimum) ||
  (maximum !== undefined && value > maximum) ||
  (excluded !== undefined && value >= excluded[0] && value <= excluded[1]) ||
  (others?.has(value) ?? false)

export const usableScalar = (value: number, missing: ScalarNoData): boolean =>
  Number.isFinite(value) &&
  value !== missing.sample &&
  value !== missing.spatial &&
  !listed(value, missing)

const exactMarker = (input: number | string | undefined): bigint | undefined => {
  if (typeof input === 'number') return Number.isSafeInteger(input) ? BigInt(input) : undefined
  const digits = input?.trim()
  return digits && /^[+-]?\d{1,20}$/u.test(digits) ? BigInt(digits) : undefined
}

/** Markers of one component, for operations that read native tiles. */
export const sampleNoData = (
  descriptor: NoDataDescriptor,
  component: number,
  level = 0,
): SampleNoData => {
  const spatial = spatialMarker(descriptor, level, component)
  return {
    ...scalarNoData(descriptor, level, component),
    exactSample: exactMarker(descriptor.noDataValue),
    exactSpatial: exactMarker(spatial),
    nan: [descriptor.noDataValue, spatial].some(
      (marker) => String(marker).trim().toLowerCase() === 'nan',
    ),
  }
}

export const usableSample = (value: number | bigint, missing: SampleNoData): boolean =>
  typeof value === 'bigint'
    ? value !== missing.exactSample && value !== missing.exactSpatial && !listed(value, missing)
    : usableScalar(value, missing)

// A one-sided limit leaves every finite sample on the other side in range.
export function storedMissing(
  marker: number | undefined,
  codes?: Iterable<number>,
  minimum = -Infinity,
  maximum = Infinity,
) {
  const other = new Set(codes)
  marker ??= other.values().next().value
  if (marker !== undefined) other.delete(marker)
  const others = [...other].filter(Number.isFinite)
  return {
    ...(marker === undefined ? {} : { noDataValue: marker }),
    ...(others.length ? { otherNoDataValues: others } : {}),
    ...(Number.isFinite(minimum) || Number.isFinite(maximum)
      ? {
          validRange: [
            Math.max(-Number.MAX_VALUE, minimum),
            Math.min(Number.MAX_VALUE, maximum),
          ] as const,
        }
      : {}),
  }
}

/** The markers and limits of a descriptor, for a dataset that keeps the stored samples. */
export const noDataFields = ({
  noDataValue,
  otherNoDataValues,
  validRange,
  noDataRange,
}: NoDataFields) => ({
  ...(noDataValue === undefined ? {} : { noDataValue }),
  ...(otherNoDataValues ? { otherNoDataValues } : {}),
  ...(noDataRange ? { noDataRange } : {}),
  ...(validRange ? { validRange } : {}),
})

/** JSON has no NaN. Descriptors read this spelling back as NaN. */
export const jsonNoDataValue = (value: number | undefined): number | 'NaN' | undefined =>
  Number.isNaN(value) ? 'NaN' : value
