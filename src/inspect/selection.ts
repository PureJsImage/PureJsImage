import { sourceFacts } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { resolveLimits } from '../limits.ts'
import type { CropOptions } from '../pipeline.ts'
import { calculateResizeDimensions } from '../resize-dimensions.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'
import {
  type NormalizedScientificDatasetDescriptor as Descriptor,
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { mainDatasetIndex } from '../scientific/names.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { getScientificDatasetIdentity, identifyScientificDataset } from '../scientific/reader.ts'
import { axisKey, unitField } from './describe.ts'
import { orientedDescriptor, xyAxes } from './describe-dataset.ts'
import { checkedRegion, pageMessage, photoGeometry } from './geometry.ts'
import { InspectionError, type Session } from './inspect.ts'
import { maxPages } from './limits.ts'
import type { InspectionOptions } from './types.ts'

export interface SelectionOptions extends InspectionOptions {
  readonly axes?: readonly [string, string]
  readonly at?: Readonly<Record<string, number>>
  readonly level?: number
  readonly frame?: number
  readonly channel?: number | string
  readonly component?: number
  readonly stored?: boolean
  /**
   * `values` asks for the numbers of a file that also gives a color picture. `mask` and `labels` are
   * for `openImage` and `openView`.
   */
  readonly kind?: import('../engine/types.ts').ImageKind
  /** `partial` shows the readable part of a damaged JPEG. `false` also refuses what is repaired. */
  readonly tolerantDecoding?: boolean | 'partial' | undefined
  /** Zero-based pixels of the displayed photo or full-resolution plane, or of an explicit level. */
  readonly region?: Readonly<CropOptions>
}

export interface SelectedIndex {
  readonly axis: string
  readonly index: number
  readonly coordinate?: number
  readonly unit?: string
}

export interface Selection {
  readonly component?: number
  readonly page?: number
  /** For a PDF scan, the first figure on the page. Use "page" to reopen the whole scan. */
  readonly dataset: number
  readonly level: number
  readonly axes: readonly [string, string]
  readonly fixed: readonly SelectedIndex[]
  /** Rectangle actually read, in pixels of the reported level. */
  readonly region: Readonly<CropOptions>
  /** Original crop when preview mapped full-resolution pixels to an overview. */
  readonly fullResolutionRegion?: Readonly<CropOptions>
  readonly defaults: readonly string[]
}

export interface NativeSelection {
  readonly dataset: ScientificDataset
  readonly request: NormalizedScientificPlaneReadRequest
  readonly selection: Selection
  readonly previewSize?: Readonly<{ width: number; height: number }>
}

export function choose(
  session: Session,
  code: 'CHOOSE_DATASET' | 'CHOOSE_PLANE',
  message: string,
): never {
  throw new InspectionError({ ...session.inspection, status: 'ambiguous', code, message })
}

export function namedDataset(
  session: Session,
  options: Pick<SelectionOptions, 'dataset' | 'channel'>,
) {
  const { opened } = session
  if (
    options.dataset !== undefined ||
    typeof options.channel !== 'string' ||
    opened.kind !== 'native' ||
    !opened.namedChannels
  )
    return
  const name = options.channel
  const matches = opened.document.datasets.flatMap(({ descriptor }, index) =>
    descriptor.axes.some(
      (axis) => axis.kind === 'channel' && axis.entries?.some((entry) => entry.name === name),
    )
      ? [index]
      : [],
  )
  if (!matches.length)
    throw invalidInput(
      `No channel of this ${opened.document.format} file has that name. ${opened.namedChannels.summary}`,
    )
  if (matches.length > 1)
    choose(
      session,
      'CHOOSE_DATASET',
      `Several parts have that channel. Set "dataset" to one of ${matches.join(', ')}.`,
    )
  return matches[0]
}

const defaultDataset = ({ opened, main }: Session) =>
  main ?? (opened.kind === 'native' ? (mainDatasetIndex(opened.document.datasets) ?? 0) : 0)

/** The datasets of a file that is no PDF, or undefined for an ordinary picture. */
export const measuredDocument = async (
  { opened }: Session,
  { page }: { readonly page?: number | undefined },
) => {
  if (page !== undefined) throw invalidInput(pageMessage)
  return opened.kind === 'native' ? opened.document : opened.native?.open()
}

export async function selectedDataset(session: Session, options: SelectionOptions) {
  const { opened } = session
  if (opened.kind === 'native' && opened.pdf) return opened.pdf.select(options)
  const document = await measuredDocument(session, options)
  if (!document)
    throw unsupportedOperation(
      'This is an ordinary picture without measured datasets. Use preview to see it, or convert it to NPY to get the number of every pixel.',
    )
  const index =
    options.dataset ??
    namedDataset(session, options) ??
    session.main ??
    mainDatasetIndex(document.datasets)
  if (index === undefined)
    choose(
      session,
      'CHOOSE_DATASET',
      `This file has ${document.datasets.length} datasets. Set "dataset" to a zero-based index from 0 through ${document.datasets.length - 1}.`,
    )
  const entry = document.datasets[index]
  if (!entry) throw invalidInput('Dataset index is outside the document')
  const result = await document.openDataset(entry.id, options)
  const dataset = 'scientificDataset' in result ? result.scientificDataset : result
  const budget = session.inspection.limits.maxWorkingBytes
  if (opened.kind === 'native') {
    const orientation = opened.orientations?.get(entry.id)
    return orientation ? orientedTiff(dataset, orientation, budget) : dataset
  }
  if (!opened.codec[sourceFacts]?.frameGeometry) return dataset
  const frame = options.frame ?? options.at?.frame ?? 0
  const metadata =
    frame === 0
      ? opened.metadata
      : await opened.codec.metadata(opened.source, resolveLimits({ maxFrames: maxPages }), {
          frame,
          ...(options.signal ? { signal: options.signal } : {}),
        })
  if (!metadata.orientation || metadata.orientation === 1) return dataset
  return orientedTiff(dataset, metadata.orientation, budget)
}

// Expose the same displayed X/Y indices to point reads, NPY and scalar previews.
// The native reader still decodes only the corresponding stored rectangle.
function orientedTiff(dataset: ScientificDataset, orientation: number, budget: number) {
  const descriptor = orientedDescriptor(dataset.descriptor, orientation)
  const { sampleType } = descriptor
  const channels = descriptor.components.length
  const pixelBytes = channels * rasterSampleBytes(sampleType)
  const { storage } = dataset
  /** The size and the turn of one level. */
  const geometryAt = (level: number) => {
    const size = (id: string) =>
      resolveScientificAxisAtResolutionLevel(dataset.descriptor, id, level).length
    return photoGeometry({ width: size('x'), height: size('y'), orientation })
  }
  // Counted from the other side, stored tiles only form the same grid when they fit exactly.
  const fits = (flip: boolean, size: number, tile: number) =>
    !flip || tile >= size || size % tile === 0
  const oriented: ScientificDataset = {
    descriptor,
    ...(storage && {
      storage: {
        counts: storage.counts,
        async plane(plane) {
          const stored = await storage.plane(plane)
          const { width, height, swap, flipX, flipY } = geometryAt(plane.resolutionLevel ?? 0)
          if (!stored || (stored.forward && (swap || flipY))) return
          const [across, down] = swap ? [stored.tile[1], stored.tile[0]] : stored.tile
          if (!fits(flipX, width, across) || !fits(flipY, height, down)) return
          return { ...stored, tile: [across, down] }
        },
      },
    }),
    async *readPlane(request) {
      const region = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width, height, resolutionLevel: level } = region
      const geometry = geometryAt(level)
      const { swap, flipX, flipY } = geometry
      const stored = { ...region, ...geometry.stored(region) }
      if (width === 1 && height === 1) {
        for await (const block of dataset.readPlane(stored)) yield { ...block, x, y }
        return
      }
      const stride = width * pixelBytes
      const bytes = stride * height
      if (2 * bytes + stride + 4 * (height + stored.height) > budget)
        throw limitExceeded(
          'The oriented TIFF region exceeds maxWorkingBytes. Choose a smaller region.',
        )
      const data = new Uint8Array(bytes)
      await copyNativePlane(dataset, stored, data, stored.width)
      const stepX = (swap ? stored.width : 1) * pixelBytes * (flipX ? -1 : 1)
      const stepY = (swap ? 1 : stored.width) * pixelBytes * (flipY ? -1 : 1)
      const first = (flipX ? (1 - width) * stepX : 0) + (flipY ? (1 - height) * stepY : 0)
      const format = { sampleType, channels, planar: false }
      for (let j = 0; j < height; j++) {
        // Consumers may keep a block after asking for the next one.
        const row = new Uint8Array(stride)
        let from = first + j * stepY
        for (let i = 0, to = 0; i < width; i++, from += stepX) {
          for (let c = 0; c < pixelBytes; c++) row[to++] = data[from + c] ?? 0
        }
        yield { x, y: y + j, width, height: 1, stride, format, data: row }
      }
    },
  }
  const parent = getScientificDatasetIdentity(dataset)
  if (!parent) return oriented
  // Displayed and stored indices name different pixels, so caches must not mix them.
  const datasetId = `${parent.datasetId}#orientation=${orientation}`
  return identifyScientificDataset(oriented, Object.freeze({ ...parent, datasetId }))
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
  const names = descriptor.axes
    .map((axis, index) => `"${axisKey(axis, index)}" (${axis.length})`)
    .join(', ')
  if (options.axes) {
    if (!Array.isArray(options.axes) || options.axes.length !== 2)
      throw invalidInput('Select two display axes')
    const resolve = (key: string) => {
      const axis = descriptor.axes.find((axis, index) => axisKey(axis, index) === key)
      if (!axis) throw invalidInput(`Set "axes" to two of ${names}.`)
      return axis.id
    }
    return [resolve(options.axes[0]), resolve(options.axes[1])] as const
  }
  const axes = xyAxes(descriptor)
  if (!axes)
    choose(
      session,
      'CHOOSE_PLANE',
      `There is no unambiguous X/Y image. ${
        descriptor.axes.length < 2
          ? 'Use a measurement reader.'
          : `Set "axes" to two of ${names}: first the one that runs across, then the one that runs down.`
      }`,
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
  const nameOf = (axis: ScientificAxisDescriptor) => `"${publicKey(descriptor, axis.id)}"`
  const set = (field: string, axes: readonly ScientificAxisDescriptor[], index: number) => {
    const [axis, ...more] = axes
    if (!axis || more.length)
      throw invalidInput(
        `"${field}" does not name one axis of this image. ${
          field === 'channel' && descriptor.components.length > 1
            ? `Set "component" to a number from 0 to ${descriptor.components.length - 1} for one value of each pixel.`
            : available.length
              ? `Set "at" to an index along ${available.map(nameOf).join(', ')}.`
              : 'The image has one plane, so leave it out.'
        }`,
      )
    if (fixed.has(axis.id)) throw invalidInput(`Choose the index along ${nameOf(axis)} once.`)
    if (!Number.isSafeInteger(index) || index < 0)
      throw invalidInput(`Set "${field}" to an index from 0 to ${axis.length - 1}.`)
    fixed.set(axis.id, index)
  }
  if (
    options.at !== undefined &&
    (!options.at || typeof options.at !== 'object' || Array.isArray(options.at))
  )
    throw invalidInput('Expected named axis indices')
  for (const [key, index] of Object.entries(options.at ?? {}))
    set(
      `at.${key}`,
      available.filter((axis) => publicKey(descriptor, axis.id) === key),
      index,
    )
  if (options.channel !== undefined) {
    const axes = available.filter((axis) => axis.kind === 'channel' || axis.kind === 'spectral')
    if (typeof options.channel === 'string') {
      const matches =
        axes[0]?.entries?.flatMap((entry, index) =>
          entry.name === options.channel ? [index] : [],
        ) ?? []
      if (axes[0] && (matches.length !== 1 || matches[0] === undefined))
        throw invalidInput(
          `${matches.length ? 'Several channels have' : 'No channel has'} that name. Set "channel" to an index from 0 to ${axes[0].length - 1}.`,
        )
      set('channel', axes, matches[0] ?? 0)
    } else set('channel', axes, options.channel)
  }
  if (options.frame !== undefined)
    set(
      'frame',
      available.filter((axis) => axis.id === 'frame' || axis.id === 'page' || axis.kind === 'time'),
      options.frame,
    )
  return { fixed, available }
}

function overview(
  descriptor: Descriptor,
  source: NormalizedScientificPlaneReadRequest,
  bounds: Readonly<{ width: number; height: number }>,
) {
  const { displayAxes, fixedIndices } = source
  const baseWidth = resolveScientificAxisAtResolutionLevel(descriptor, displayAxes[0], 0).length
  const baseHeight = resolveScientificAxisAtResolutionLevel(descriptor, displayAxes[1], 0).length
  const target = calculateResizeDimensions(source.width, source.height, {
    ...bounds,
    fit: 'inside',
    withoutEnlargement: true,
  })
  if (target.width === source.width && target.height === source.height) return
  let bestSize = baseWidth * baseHeight
  let best: (CropOptions & { resolutionLevel: number }) | undefined
  for (const { level, axisLengths } of descriptor.levels) {
    const length = (id: string) => axisLengths.find((item) => item.axisId === id)?.length ?? 0
    const width = length(displayAxes[0])
    const height = length(displayAxes[1])
    if (
      width * height >= bestSize ||
      fixedIndices.some(({ axisId, index }) => index >= length(axisId))
    )
      continue
    // Round both axes outwards. Test the actual pixel count after rounding.
    const x = Math.floor((source.x * width) / baseWidth)
    const y = Math.floor((source.y * height) / baseHeight)
    const right = Math.ceil(((source.x + source.width) * width) / baseWidth)
    const bottom = Math.ceil(((source.y + source.height) * height) / baseHeight)
    if (right - x < target.width || bottom - y < target.height) continue
    best = { resolutionLevel: level, x, y, width: right - x, height: bottom - y }
    bestSize = width * height
  }
  if (!best) return
  const request = normalizeScientificPlaneReadRequest(descriptor, { ...source, ...best })
  return { request, target }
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
  for (const axis of available) {
    if (fixed.has(axis.id)) continue
    const key = publicKey(descriptor, axis.id)
    if (
      axis.length > 1 &&
      !['frame', 'page', 'z', 'time', 't'].includes(axis.id.toLowerCase()) &&
      axis.kind !== 'time'
    )
      choose(
        session,
        'CHOOSE_PLANE',
        `Set "at.${key}" to an index from 0 through ${axis.length - 1}.`,
      )
    fixed.set(axis.id, 0)
    defaults.push(key)
  }
  const region = checkedRegion(options.region)
  const source = normalizeScientificPlaneReadRequest(descriptor, {
    displayAxes,
    fixedIndices: Array.from(fixed, ([axisId, index]) => ({ axisId, index })),
    resolutionLevel: options.level ?? 0,
    ...region,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  const reduced =
    bounds && options.level === undefined && descriptor.levels.length > 1
      ? overview(descriptor, source, bounds)
      : undefined
  const request = reduced?.request ?? source
  const { x, y, width, height, resolutionLevel: level } = request
  const scan =
    session.opened.kind === 'native' && options.dataset === undefined
      ? session.opened.pdf?.report.pages[(options.page ?? 1) - 1]
      : undefined
  return {
    dataset,
    request,
    ...(reduced && region ? { previewSize: reduced.target } : {}),
    selection: {
      ...(options.component === undefined ? {} : { component: options.component }),
      ...(scan ? { page: scan.page } : {}),
      dataset:
        scan?.firstDataset ??
        options.dataset ??
        namedDataset(session, options) ??
        defaultDataset(session),
      level,
      axes: [publicKey(descriptor, displayAxes[0]), publicKey(descriptor, displayAxes[1])],
      fixed: request.fixedIndices.map(({ axisId, index }) =>
        selectedIndex(descriptor, axisId, index, level),
      ),
      region: { x, y, width, height },
      ...(reduced && region ? { fullResolutionRegion: region } : {}),
      defaults,
    },
  }
}
