import type { MeasurementReads } from '../analysis/measurements/source.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { validNames } from '../input-keys.ts'
import { type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import {
  resolveScientificPlaneComponents,
  type ScientificConversion,
} from '../scientific/dataset.ts'
import { recordValue } from '../scientific/input-values.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { exportScientificNpy } from '../scientific/npy-export.ts'
import {
  sampleNoData,
  scalarNoData,
  usableSample,
  usableScalar,
} from '../scientific/scalar-no-data.ts'
import { readScientificValue } from '../scientific/value.ts'
import type { ImageInput } from '../source.ts'
import { componentUnit, nativeNumber } from './describe.ts'
import { discover } from './discover.ts'
import { type Session, withInput } from './inspect.ts'
import {
  type NativeSelection,
  type SelectedIndex,
  type Selection,
  type SelectionOptions,
  selectedDataset,
  selectedIndex,
  selectPlane,
} from './selection.ts'

export interface PointOptions extends Omit<SelectionOptions, 'region'> {
  readonly x: number
  readonly y: number
}

interface NativeResult {
  readonly schemaVersion: 1
  readonly selection: Selection
  readonly sampleType: RasterSampleType
  readonly unit?: string
  /** Set when samples are stored counts. The value is `sample * scale + offset`, in this unit. */
  readonly conversion?: ScientificConversion
  readonly reads: MeasurementReads
}

export interface PointResult extends NativeResult {
  /** Nonfinite values and 64-bit integers are exact JSON strings. */
  readonly value: number | string
  /** The value that the stored number stands for, by `conversion`. */
  readonly described?: number
  readonly valid: boolean
  readonly position: readonly [SelectedIndex, SelectedIndex]
}

export interface ExtractResult extends NativeResult {
  readonly npy: Uint8Array<ArrayBuffer>
  /** NPY axis order, calibration and selected native coordinates. May contain source labels. */
  readonly sidecar: string
}

async function sample({ dataset, request }: NativeSelection) {
  const { descriptor } = dataset
  if (descriptor.components.length !== 1)
    throw unsupportedOperation(
      'A point requires one component. Export a 1 by 1 region to keep all components.',
    )
  if (descriptor.sampleType === 'uint64' || descriptor.sampleType === 'int64') {
    const bytes = new Uint8Array(8)
    await copyNativePlane(dataset, request, bytes, 1)
    const view = new DataView(bytes.buffer)
    const value = descriptor.sampleType === 'uint64' ? view.getBigUint64(0) : view.getBigInt64(0)
    const missing = sampleNoData(descriptor, 0, request.resolutionLevel)
    return { value: String(value), valid: usableSample(value, missing) }
  }
  const value = await readScientificValue(dataset, { x: request.x, y: request.y, plane: request })
  return {
    value: nativeNumber(value),
    valid: usableScalar(value, scalarNoData(descriptor, request.resolutionLevel)),
  }
}

/** Read one scalar at zero-based coordinates without applying display settings. */
export async function readPoint(input: ImageInput, options: PointOptions): Promise<PointResult> {
  return withInput(input, options, (session) => pointIn(session, options), discover)
}

export async function pointIn(session: Session, options: PointOptions): Promise<PointResult> {
  if (
    !Number.isSafeInteger(options.x) ||
    !Number.isSafeInteger(options.y) ||
    options.x < 0 ||
    options.y < 0
  )
    throw invalidInput('Use nonnegative integer point coordinates')
  const dataset = await selectedDataset(session, options)
  const native = selectPlane(session, dataset, {
    ...options,
    region: { x: options.x, y: options.y, width: 1, height: 1 },
  })
  const { request, selection } = native
  const { descriptor } = dataset
  const [component] = resolveScientificPlaneComponents(descriptor, request.fixedIndices)
  const { conversion } = component ?? {}
  const found = await sample(native)
  return {
    schemaVersion: 1,
    selection,
    sampleType: descriptor.sampleType,
    ...componentUnit(component),
    position: [
      selectedIndex(descriptor, request.displayAxes[0], options.x, request.resolutionLevel),
      selectedIndex(descriptor, request.displayAxes[1], options.y, request.resolutionLevel),
    ],
    ...found,
    ...(conversion && found.valid
      ? { described: Number(found.value) * conversion.scale + conversion.offset }
      : {}),
    reads: session.meter.snapshot(),
  }
}

const extractOptions: Readonly<Record<keyof SelectionOptions, true>> = {
  at: true,
  axes: true,
  channel: true,
  companions: true,
  dataset: true,
  frame: true,
  level: true,
  limits: true,
  name: true,
  reader: true,
  region: true,
  signal: true,
}

/** Keep original samples and their precision, including all components. */
export async function extract(
  input: ImageInput,
  options: SelectionOptions = {},
): Promise<ExtractResult> {
  checkExtract(options)
  return withInput(input, options, (session) => extractIn(session, options), discover)
}

function checkExtract(options: SelectionOptions) {
  for (const key of Object.keys(options)) {
    if (Object.hasOwn(extractOptions, key)) continue
    const hint = /^(?:output|path|file)$/iu.test(key)
      ? 'extract returns the file as "npy". Save those bytes. '
      : ''
    throw invalidInput(
      `Unknown extract option "${key.slice(0, 64)}". ${hint}Use ${validNames(key, Object.keys(extractOptions))}.`,
    )
  }
}

export async function extractIn(
  session: Session,
  options: SelectionOptions,
): Promise<ExtractResult> {
  checkExtract(options)
  const dataset = await selectedDataset(session, options)
  const { request, selection } = selectPlane(session, dataset, options)
  const { descriptor } = dataset
  const components = resolveScientificPlaneComponents(descriptor, request.fixedIndices)
  const bytes =
    request.width *
    request.height *
    descriptor.components.length *
    rasterSampleBytes(descriptor.sampleType)
  if (
    !Number.isSafeInteger(bytes) ||
    bytes + 4 * request.height > session.inspection.limits.maxWorkingBytes
  )
    throw limitExceeded('The NPY selection exceeds maxWorkingBytes. Choose a smaller "region".')
  const { npy, sidecar } = await exportScientificNpy(dataset, request)
  return {
    schemaVersion: 1,
    selection,
    sampleType: descriptor.sampleType,
    ...(components.length === 1 ? componentUnit(components[0]) : {}),
    npy,
    sidecar: JSON.stringify({
      ...recordValue(JSON.parse(sidecar), 'NPY sidecar'),
      selection,
      spatialNoData:
        descriptor.levels.find((level) => level.level === request.resolutionLevel)?.spatialReference
          ?.noData ?? descriptor.spatialReference?.noData,
      validity:
        'Exclude nonfinite values and declared no-data markers at the source precision, values outside validRange and values inside noDataRange.',
    }),
    reads: session.meter.snapshot(),
  }
}
