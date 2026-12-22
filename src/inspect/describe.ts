import { invalidInput } from '../errors.ts'
import type { GeoRasterDescriptor } from '../geo/contracts.ts'
import { cfProjection } from '../netcdf/cf.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  type NormalizedScientificDatasetDescriptor as Descriptor,
  normalizeScientificDatasetDescriptor,
  type ScientificAxisCoordinates,
  type ScientificAxisDescriptor,
  type ScientificComponentDescriptor,
  type ScientificMetadataObject,
  type ScientificNoData,
  supportsScientificPlaneRead,
} from '../scientific/dataset.ts'
import type { PhotoMetadata } from './discover.ts'
import { photoGeometry } from './geometry.ts'
import { displayPlane } from './limits.ts'
import { discoveryBytes } from './source.ts'
import type { InspectedAxis, InspectedDataset, Inspection } from './types.ts'

export { photoGeometry } from './geometry.ts'

const maximum = 16

// Do not forward arbitrary channel names, dataset paths, CRS text, or embedded labels.
export function unitField(value: string | undefined) {
  return value && /^[\p{L}\d%°Åµ²³⁻+*·^./()_-]{1,24}$/u.test(value) && !value.startsWith('/')
    ? { unit: value }
    : {}
}

/** The unit of the samples, or the rule that turns stored counts into values with a unit. */
export function componentUnit(component: ScientificComponentDescriptor | undefined) {
  if (!component?.conversion) return unitField(component?.unit)
  const { scale, offset, unit } = component.conversion
  return { conversion: { scale, offset, ...unitField(unit) } }
}

export function axisKey(axis: ScientificAxisDescriptor, index: number) {
  if (axis.id === 'page') return 'frame'
  return /^(?:x|y|z|c|t|time|frame|channel|energy|shift|series|wavelength|mz|band|depth|azimuth|range|row|column|axis\d+|dim\d+)$/iu.test(
    axis.id,
  )
    ? axis.id
    : `axis-${index}`
}

export function describeAxis(axis: ScientificAxisDescriptor, index: number): InspectedAxis {
  const { coordinates, calibration } = axis
  const sources = calibration && ('kind' in calibration ? [calibration] : calibration)
  return {
    id: axisKey(axis, index),
    kind: axis.kind,
    length: axis.length,
    ...unitField(axis.unit),
    ...(axis.direction ? { direction: axis.direction } : {}),
    ...(sources ? { calibration: [...new Set(sources.map(({ kind }) => kind))] } : {}),
    coordinates:
      coordinates.type === 'lookup'
        ? {
            type: 'lookup',
            first: coordinates.values[0] ?? 0,
            last: coordinates.values.at(-1) ?? 0,
          }
        : coordinates.type === 'labels'
          ? { type: 'labels' }
          : coordinates,
  }
}

export function nativeNumber(value: number) {
  return Number.isFinite(value) ? value : String(value)
}

function noData(value: ScientificNoData | undefined) {
  if (!value) return {}
  const safe = (sample: number | string) =>
    typeof sample === 'number'
      ? nativeNumber(sample)
      : /^(?:NaN|[+-]?Infinity|[-+.0-9Ee]{1,32})$/iu.test(sample)
        ? sample
        : 'unspecified'
  return {
    noData: value.kind === 'scalar' ? safe(value.value) : value.values.slice(0, maximum).map(safe),
  }
}

const isFields = (value: unknown): value is ScientificMetadataObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function spatial(descriptor: Descriptor, geo?: GeoRasterDescriptor) {
  const ref = descriptor.spatialReference
  const missing = geo?.grid.noData
  const fill = missing && missing.kind !== 'none' ? missing : ref?.noData
  const mask = fill
    ? noData(fill)
    : descriptor.noDataValue !== undefined
      ? { noData: nativeNumber(descriptor.noDataValue) }
      : {}
  if (!ref && !geo) return mask
  const { authority, code } = geo?.spatialReference ?? ref?.crs ?? {}
  const transform = geo?.grid.pixelToWorld ?? ref?.pixelToModel
  const mapping = [
    ref?.metadata?.gridMapping,
    ...(geo?.spatialReference.evidence ?? []).map(({ metadata }) => metadata?.attributes),
  ].find(isFields)
  const projection = mapping && cfProjection((name) => mapping[name])
  return {
    ...mask,
    spatialReference: {
      kind: geo?.spatialReference.coordinateSystemType ?? ref?.crs.kind ?? 'unknown',
      ...(authority && /^[a-z0-9_-]{1,12}$/iu.test(authority) ? { authority } : {}),
      ...(typeof code === 'number' || (code && /^[a-z0-9_.-]{1,20}$/iu.test(code)) ? { code } : {}),
      pixelRegistration: geo?.grid.pixelRegistration ?? ref?.pixelInterpretation ?? 'unspecified',
      ...(transform ? { pixelToWorld: transform } : {}),
      ...(projection ? { projection } : {}),
    },
  }
}

export function xyAxes(descriptor: Descriptor): readonly [string, string] | undefined {
  const x = descriptor.axes.find((axis) => axis.id.toLowerCase() === 'x')
  const y = descriptor.axes.find((axis) => axis.id.toLowerCase() === 'y')
  if (x && y && supportsScientificPlaneRead(descriptor, [x.id, y.id])) return [x.id, y.id]
  const [east, ...easts] = descriptor.axes.filter((axis) => axis.direction === 'east')
  const [north, ...norths] = descriptor.axes.filter((axis) => axis.direction === 'north')
  if (
    east &&
    north &&
    !easts.length &&
    !norths.length &&
    supportsScientificPlaneRead(descriptor, [east.id, north.id])
  )
    return [east.id, north.id]
  const planes = descriptor.capabilities.planeReads
  if (planes.kind === 'ordered-axis-pairs' && planes.pairs.length === 1) {
    const pair = planes.pairs[0]
    const spatial = descriptor.axes.filter((axis) => axis.kind === 'space')
    if (pair?.every((id) => spatial.some((axis) => axis.id === id))) return pair
  }
  return undefined
}

export function describeDataset(
  descriptor: Descriptor,
  index: number,
  geo?: GeoRasterDescriptor,
): InspectedDataset {
  const { axes, levels, components, sampleType } = descriptor
  const xy = xyAxes(descriptor)
  const [column, row] = [xy?.[0], xy?.[1]].map((id) => axes.findIndex((axis) => axis.id === id))
  const across = axes[column ?? -1]
  const down = axes[row ?? -1]
  const frames = axes.find(
    (axis) => axis.id === 'frame' || axis.id === 'page' || axis.kind === 'time',
  )?.length
  const channels = axes.find((axis) => axis.kind === 'channel' || axis.kind === 'spectral')?.length
  const omitted = {
    axes: Math.max(0, axes.length - maximum),
    levels: Math.max(0, levels.length - maximum),
    components: Math.max(0, components.length - maximum),
  }
  const operations: InspectedDataset['operations'][number][] = []
  if (descriptor.capabilities.planeReads.kind !== 'none' && axes.length >= 2 && !omitted.axes) {
    if (
      xy &&
      (components.length === 1 ||
        (['uint8', 'uint16'].includes(sampleType) &&
          ['red,green,blue', 'red,green,blue,alpha'].includes(
            components.map((c) => c.kind).join(),
          )))
    )
      operations.push('preview')
    if (components.length === 1) operations.push('point')
    operations.push('extract')
  }
  return {
    index,
    ...(across && down
      ? {
          width: across.length,
          height: down.length,
          plane: [axisKey(across, column ?? 0), axisKey(down, row ?? 0)],
        }
      : {}),
    axes: axes.slice(0, maximum).map(describeAxis),
    sampleType,
    regionReads: descriptor.capabilities.regionReads,
    components: components
      .slice(0, maximum)
      .map((component) => ({ kind: component.kind, ...componentUnit(component) })),
    ...(frames ? { frames } : {}),
    ...(channels ? { channels } : {}),
    ...spatial(descriptor, geo),
    ...(levels.length > 1
      ? {
          levels: levels.slice(0, maximum).map((level) => ({
            level: level.level,
            lengths: axes
              .slice(0, maximum)
              .map(
                (axis) =>
                  level.axisLengths.find((item) => item.axisId === axis.id)?.length ?? axis.length,
              ),
          })),
        }
      : {}),
    ...(Object.values(omitted).some(Boolean) ? { omitted } : {}),
    operations,
  }
}

/** Describe a stored plane as the picture that its Orientation tag asks for. Samples keep their positions. */
export function orientedDescriptor(descriptor: Descriptor, orientation: number): Descriptor {
  const { swap, flipX, flipY } = photoGeometry({ width: 1, height: 1, orientation })
  const turned = (id: string) => (swap && id === 'x' ? 'y' : swap && id === 'y' ? 'x' : id)
  const along = (id: string, length: number, coordinates: ScientificAxisCoordinates) => {
    if (!(id === 'x' ? flipX : id === 'y' && flipY) || coordinates.type === 'index')
      return coordinates
    if (coordinates.type !== 'linear')
      return { ...coordinates, values: [...coordinates.values].reverse() }
    const { origin, step } = coordinates
    return { ...coordinates, origin: origin + step * (length - 1), step: -step }
  }
  return normalizeScientificDatasetDescriptor({
    ...descriptor,
    axes: descriptor.axes.map(({ id }) => {
      const stored = descriptor.axes.find((axis) => axis.id === turned(id))
      if (!stored) throw invalidInput('An Orientation tag needs X and Y axes')
      return { ...stored, id, coordinates: along(id, stored.length, stored.coordinates) }
    }),
    levels: descriptor.levels.map(({ axisLengths, axisCoordinates, ...level }) => ({
      ...level,
      axisLengths: axisLengths.map(({ axisId, length }) => ({ axisId: turned(axisId), length })),
      ...(axisCoordinates
        ? {
            axisCoordinates: axisCoordinates.map((stored) => {
              const id = turned(stored.axisId)
              const length = axisLengths.find((axis) => axis.axisId === stored.axisId)?.length ?? 1
              return { ...stored, axisId: id, coordinates: along(id, length, stored.coordinates) }
            }),
          }
        : {}),
    })),
  })
}

export function describeImage(
  metadata: PhotoMetadata,
  available: boolean,
  nativeComponents?: number,
): Pick<Inspection, 'image' | 'datasets'> {
  const { hasAlpha, orientation, bitDepth, frames } = metadata
  const operations: InspectedDataset['operations'][number][] = []
  if (available) operations.push('preview')
  if (nativeComponents === 1) operations.push('point')
  if (nativeComponents) operations.push('extract')
  const { width, height } = photoGeometry(metadata)
  const channels = metadata.channels ?? metadata.components
  return {
    image: {
      width: metadata.width,
      height: metadata.height,
      displayWidth: width,
      displayHeight: height,
      ...(orientation ? { orientation } : {}),
      ...(bitDepth ? { bitDepth } : {}),
      ...(metadata.animation ? { animation: metadata.animation } : {}),
      hasAlpha,
    },
    datasets: [
      {
        index: 0,
        width,
        height,
        plane: ['x', 'y'],
        axes: [
          { id: 'x', length: width, kind: 'space', coordinates: { type: 'index' } },
          { id: 'y', length: height, kind: 'space', coordinates: { type: 'index' } },
        ],
        ...(frames ? { frames } : {}),
        ...(channels ? { channels } : {}),
        operations,
      },
    ],
  }
}

/** Positions of the default display axes in `axes` and in the lengths of each level. */
export function planeIndices({ axes, plane }: InspectedDataset): readonly [number, number] {
  return [
    axes.findIndex(({ id }) => id === plane?.[0]),
    axes.findIndex(({ id }) => id === plane?.[1]),
  ]
}

// Use the smallest overview that still supplies the requested side, independent of level order.
export function previewLevel(dataset: InspectedDataset, side: number) {
  const [x, y] = planeIndices(dataset)
  let best: NonNullable<InspectedDataset['levels']>[number] | undefined
  let area = Infinity
  for (const level of dataset.levels ?? []) {
    const w = level.lengths[x]
    const h = level.lengths[y]
    if (w && h && Math.max(w, h) >= side && w * h < area) {
      best = level
      area = w * h
    }
  }
  return best
}

export function nextStep(
  dataset: InspectedDataset,
  count: number,
  reader: string,
  limits: Inspection['limits'],
  explicitReader?: string,
  isDefault = false,
): Pick<Inspection, 'next' | 'message'> {
  if (dataset.operations.includes('preview')) {
    const maxBytes = limits.maxWorkingBytes
    const args = explicitReader ? ['--reader', explicitReader] : []
    if (count > 1) args.push('--dataset', String(dataset.index))
    const choices = dataset.axes.filter(
      (axis) => axis.length > 1 && !dataset.plane?.includes(axis.id),
    )
    for (const axis of choices) args.push('--at', `${axis.id}=0`)
    const { width, height, sampleType, components } = dataset
    if (width && height && sampleType && components) {
      const bytes = components.length * rasterSampleBytes(sampleType)
      const [x, y] = planeIndices(dataset)
      const level = previewLevel(dataset, 512)
      const size = displayPlane(
        { width: level?.lengths[x] ?? width, height: level?.lengths[y] ?? height },
        { width: 512, height: 512 },
        bytes,
        !!dataset.regionReads,
        maxBytes,
      )
      // These uncompressed readers must fetch at least the selected rows outside
      // the shared header. Decoded size is not a read estimate for compressed tiles.
      if (
        size &&
        ['purejsimage/gsf', 'purejsimage/envi', 'purejsimage/geo/srtm-hgt'].includes(reader)
      ) {
        if (width * size.height * bytes - discoveryBytes > limits.maxExecutionBytes)
          return {
            message:
              'The preview exceeds maxExecutionBytes. Choose a smaller "region" or raise the read budget.',
          }
        if (
          size.sampled &&
          width * bytes > discoveryBytes &&
          size.height > limits.maxExecutionReads
        )
          return {
            message:
              'The sampled rows exceed maxExecutionReads. Choose a smaller "height" or raise the read budget.',
          }
      }
      if (!size) {
        if (!dataset.regionReads)
          return {
            message:
              'The reader needs the full plane. Use a smaller source or increase maxWorkingBytes.',
          }
        const edge = Math.min(512, Math.floor(Math.sqrt(maxBytes / (Math.max(4, bytes) + 4))))
        if (!edge)
          return { message: 'Increase maxWorkingBytes to hold at least one display sample.' }
        const w = Math.min(edge, width)
        const h = Math.min(edge, height)
        const region = [Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h].join(',')
        return {
          next: ['preview', 'INPUT', ...args, '--region', region, '--output', 'preview.png'],
          message:
            'The full plane exceeds the preview budget. The example selects a central region in source pixels.',
        }
      }
    }
    return {
      next: ['preview', 'INPUT', ...args, '--output', 'preview.png'],
      ...(choices.length || count > 1
        ? {
            message:
              count > 1 && isDefault
                ? `This file has ${count} datasets. "dataset" ${dataset.index} is the main picture and the default.${choices.length ? ' The example uses index 0 on each extra axis.' : ''}`
                : `This file has ${count} dataset${count === 1 ? '' : 's'}. The example uses "dataset" ${dataset.index} and index 0 on each extra axis.`,
          }
        : {}),
    }
  }
  if (['purejsimage/wdf', 'purejsimage/bcf', 'purejsimage/envi'].includes(reader)) {
    return { next: ['inspect', '--reader', reader.slice(12), '--input', 'INPUT', '--verbose'] }
  }
  return {
    message:
      'Inspect the axes before choosing a native selection. There is no default image plane.',
  }
}
