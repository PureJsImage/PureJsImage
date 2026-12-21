import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import {
  type NormalizedScientificDatasetDescriptor as Descriptor,
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { axisKey, unitField, xyAxes } from './describe.ts'
import { InspectionError, type Session } from './inspect.ts'
import type { InspectionOptions } from './types.ts'

export interface SelectionOptions extends InspectionOptions {
  readonly axes?: readonly [string, string]
  readonly at?: Readonly<Record<string, number>>
  readonly level?: number
  readonly frame?: number
  readonly channel?: number
  /** Zero-based rectangle in the selected level before display transforms. */
  readonly region?: Readonly<CropOptions>
}

export interface SelectedIndex {
  readonly axis: string
  readonly index: number
  readonly coordinate?: number
  readonly unit?: string
}

export interface Selection {
  readonly dataset: number
  readonly level: number
  readonly axes: readonly [string, string]
  readonly fixed: readonly SelectedIndex[]
  readonly region: Readonly<CropOptions>
  readonly defaults: readonly string[]
}

export interface NativeSelection {
  readonly dataset: ScientificDataset
  readonly request: NormalizedScientificPlaneReadRequest
  readonly selection: Selection
}

export function choose(
  session: Session,
  code: 'CHOOSE_DATASET' | 'CHOOSE_PLANE',
  message: string,
): never {
  throw new InspectionError({ ...session.inspection, status: 'ambiguous', code, message })
}

export async function selectedDataset(session: Session, options: SelectionOptions) {
  const { opened } = session
  if (opened.kind !== 'native')
    throw unsupportedOperation(
      'Use preview for ordinary images. A numeric operation needs a native dataset.',
    )
  const { document } = opened
  if (document.datasets.length !== 1 && options.dataset === undefined)
    choose(session, 'CHOOSE_DATASET', 'Choose a zero-based dataset index with --dataset.')
  const entry = document.datasets[options.dataset ?? 0]
  if (!entry) throw invalidInput('Dataset index is outside the document')
  const result = await document.openDataset(entry.id, options)
  return 'scientificDataset' in result ? result.scientificDataset : result
}

function publicKey(descriptor: Descriptor, id: string) {
  const index = descriptor.axes.findIndex((axis) => axis.id === id)
  const axis = descriptor.axes[index]
  if (!axis) throw invalidInput('Unknown axis')
  return axisKey(axis, index)
}

export function selectedIndex(
  descriptor: Descriptor,
  id: string,
  index: number,
  level: number,
): SelectedIndex {
  const axis = resolveScientificAxisAtResolutionLevel(descriptor, id, level)
  const coords = axis.coordinates
  const coordinate =
    coords.type === 'linear'
      ? coords.origin + coords.step * index
      : coords.type === 'lookup'
        ? coords.values[index]
        : undefined
  return {
    axis: publicKey(descriptor, id),
    index,
    ...(coordinate !== undefined && Number.isFinite(coordinate)
      ? { coordinate, ...unitField(axis.unit) }
      : {}),
  }
}

export function planeAxes(session: Session, descriptor: Descriptor, options: SelectionOptions) {
  if (descriptor.axes.length > 16)
    throw limitExceeded('Use the reader directly for datasets with more than sixteen axes')
  if (options.axes) {
    if (!Array.isArray(options.axes) || options.axes.length !== 2)
      throw invalidInput('Select two display axes')
    const resolve = (key: string) => {
      const axis = descriptor.axes.find((axis, index) => axisKey(axis, index) === key)
      if (!axis) throw invalidInput('Select axes from the inspection result')
      return axis.id
    }
    return [resolve(options.axes[0]), resolve(options.axes[1])] as const
  }
  const axes = xyAxes(descriptor)
  if (!axes)
    choose(
      session,
      'CHOOSE_PLANE',
      'There is no unambiguous X/Y image. Select an ordered pair with --axes or use a measurement reader.',
    )
  return axes
}

export function fixedChoices(
  descriptor: Descriptor,
  display: readonly string[],
  options: SelectionOptions,
) {
  const fixed = new Map<string, number>()
  const available = descriptor.axes.filter((axis) => !display.includes(axis.id))
  const set = (axes: readonly ScientificAxisDescriptor[], index: number) => {
    const axis = axes[0]
    if (
      !axis ||
      axes.length !== 1 ||
      fixed.has(axis.id) ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      throw invalidInput('Choose one index for each distinct non-display axis listed by inspect')
    fixed.set(axis.id, index)
  }
  if (
    options.at !== undefined &&
    (!options.at || typeof options.at !== 'object' || Array.isArray(options.at))
  )
    throw invalidInput('Expected named axis indices')
  for (const [key, index] of Object.entries(options.at ?? {}))
    set(
      available.filter((axis) => publicKey(descriptor, axis.id) === key),
      index,
    )
  if (options.channel !== undefined)
    set(
      available.filter((axis) => axis.kind === 'channel' || axis.kind === 'spectral'),
      options.channel,
    )
  if (options.frame !== undefined)
    set(
      available.filter((axis) => axis.id === 'frame' || axis.kind === 'time'),
      options.frame,
    )
  return { fixed, available }
}

function overview(
  descriptor: Descriptor,
  axes: readonly [string, string],
  bounds: Readonly<{ width: number; height: number }>,
) {
  let best = 0
  let bestSize = Infinity
  for (const { level, axisLengths } of descriptor.levels) {
    const width = axisLengths.find((item) => item.axisId === axes[0])?.length
    const height = axisLengths.find((item) => item.axisId === axes[1])?.length
    if (!width || !height) continue
    if ((width >= bounds.width || height >= bounds.height) && width * height < bestSize) {
      best = level
      bestSize = width * height
    }
  }
  return best
}

export function checkedRegion(region: SelectionOptions['region']) {
  if (region === undefined) return
  const { x, y, width, height } = region
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  )
    throw invalidInput('Use a nonnegative origin and positive integer width and height')
  return { x, y, width, height }
}

export function selectPlane(
  session: Session,
  dataset: ScientificDataset,
  options: SelectionOptions,
  bounds?: Readonly<{ width: number; height: number }>,
): NativeSelection {
  const { descriptor } = dataset
  const displayAxes = planeAxes(session, descriptor, options)
  const { fixed, available } = fixedChoices(descriptor, displayAxes, options)
  const defaults: string[] = []
  if (options.dataset === undefined) defaults.push('dataset')
  if (!options.axes) defaults.push('axes')
  if (options.level === undefined) defaults.push('level')
  if (!options.region) defaults.push('region')
  // A crop always uses source indices unless the caller names a level.
  const level =
    options.level ?? (bounds && !options.region ? overview(descriptor, displayAxes, bounds) : 0)
  for (const axis of available) {
    if (fixed.has(axis.id)) continue
    const key = publicKey(descriptor, axis.id)
    if (
      axis.length > 1 &&
      !['frame', 'z', 'time', 't'].includes(axis.id.toLowerCase()) &&
      axis.kind !== 'time'
    )
      choose(
        session,
        'CHOOSE_PLANE',
        `Select ${key} with --at ${key}=INDEX (0 to ${axis.length - 1}).`,
      )
    fixed.set(axis.id, 0)
    defaults.push(key)
  }
  const request = normalizeScientificPlaneReadRequest(descriptor, {
    displayAxes,
    fixedIndices: Array.from(fixed, ([axisId, index]) => ({ axisId, index })),
    resolutionLevel: level,
    ...checkedRegion(options.region),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  const { x, y, width, height } = request
  return {
    dataset,
    request,
    selection: {
      dataset: options.dataset ?? 0,
      level,
      axes: [publicKey(descriptor, displayAxes[0]), publicKey(descriptor, displayAxes[1])],
      fixed: request.fixedIndices.map(({ axisId, index }) =>
        selectedIndex(descriptor, axisId, index, level),
      ),
      region: { x, y, width, height },
      defaults,
    },
  }
}
