import { invalidInput } from '../errors.ts'
import type { GeoRasterDescriptor } from '../geo/contracts.ts'
import {
  type NormalizedScientificDatasetDescriptor as Descriptor,
  normalizeScientificDatasetDescriptor,
  type ScientificAxisCoordinates,
  type ScientificAxisDescriptor,
  type ScientificMetadataObject,
  type ScientificNoData,
  supportsScientificPlaneRead,
} from '../scientific/dataset.ts'
import { noDataFields } from '../scientific/scalar-no-data.ts'
import { axisKey, componentUnit, nativeNumber, unitField } from './describe.ts'
import { photoGeometry } from './geometry.ts'
import type { InspectedAxis, InspectedDataset } from './types.ts'

const maximum = 16

export function describeAxis(axis: ScientificAxisDescriptor, index: number): InspectedAxis {
  const { coordinates, calibration } = axis
  const channelUnits =
    axis.kind === 'channel'
      ? axis.entries?.slice(0, maximum).map((entry) => unitField(entry.unit).unit ?? null)
      : undefined
  const sources = calibration && ('kind' in calibration ? [calibration] : calibration)
  return {
    id: axisKey(axis, index),
    kind: axis.kind,
    length: axis.length,
    ...unitField(axis.unit),
    ...(channelUnits?.some(Boolean) ? { channelUnits } : {}),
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

async function spatial(descriptor: Descriptor, geo?: GeoRasterDescriptor) {
  const ref = descriptor.spatialReference
  const missing = geo?.grid.noData
  const fill = missing && missing.kind !== 'none' ? missing : ref?.noData
  const { noDataValue, otherNoDataValues, ...ranges } = noDataFields(descriptor)
  const mask = {
    ...(fill
      ? noData(fill)
      : noDataValue !== undefined
        ? { noData: nativeNumber(noDataValue) }
        : {}),
    ...(otherNoDataValues
      ? {
          otherNoData: otherNoDataValues
            .slice(0, maximum)
            .map((v) => (typeof v === 'string' ? v : nativeNumber(v))),
        }
      : {}),
    ...ranges,
  }
  if (!ref && !geo) return mask
  const { authority, code } = geo?.spatialReference ?? ref?.crs ?? {}
  const transform = geo?.grid.pixelToWorld ?? ref?.pixelToModel
  const mapping = [
    ref?.metadata?.gridMapping,
    ...(geo?.spatialReference.evidence ?? []).map(({ metadata }) => metadata?.attributes),
  ].find(isFields)
  const projection =
    (mapping &&
      (await import('../netcdf/cf-projection.ts')).cfProjection((name) => mapping[name])) ??
    (code === undefined
      ? (await import('./projection.ts')).projectionOf(
          ref?.metadata?.wkt,
          ref?.metadata?.projectionInfo ?? geo?.formatEvidence?.projectionInfo,
        )
      : undefined)
  const kind = geo?.spatialReference.coordinateSystemType ?? ref?.crs.kind ?? 'unknown'
  const pixelRegistration = geo?.grid.pixelRegistration ?? ref?.pixelInterpretation ?? 'unspecified'
  // A GDAL no-data tag alone gives no position.
  if (
    fill &&
    kind === 'unknown' &&
    pixelRegistration === 'unspecified' &&
    !authority &&
    code === undefined &&
    !transform &&
    !projection
  )
    return mask
  return {
    ...mask,
    spatialReference: {
      kind,
      ...(authority && /^[a-z0-9_-]{1,12}$/iu.test(authority) ? { authority } : {}),
      ...(typeof code === 'number' || (code && /^[a-z0-9_.-]{1,20}$/iu.test(code)) ? { code } : {}),
      pixelRegistration,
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

/** The axes of an array that holds one picture, when the file does not say which one runs across. */
export async function arrayAxes(
  descriptor: Descriptor,
  { at }: { readonly at?: Readonly<Record<string, number>> },
) {
  return xyAxes(descriptor) ? undefined : (await import('./planes.ts')).flatAxes(descriptor, at)
}

export const rowsByColumns = ([across, down]: readonly [string, string]) =>
  `The file does not say which axis runs across. The array is read as rows by columns: "${across}" runs across and "${down}" runs down.`

export async function describeDataset(
  descriptor: Descriptor,
  index: number,
  geo?: GeoRasterDescriptor,
): Promise<InspectedDataset> {
  const { axes, levels, components, sampleType } = descriptor
  const odim = descriptor.metadata?.odim
  const radar =
    isFields(odim) &&
    typeof odim.quantity === 'string' &&
    /^[A-Z][A-Z0-9_]{0,15}$/u.test(odim.quantity) &&
    typeof odim.undetect === 'number'
      ? { quantity: odim.quantity, undetect: odim.undetect }
      : {}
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
    components: components.slice(0, maximum).map((component) => ({
      kind: component.kind,
      ...radar,
      ...componentUnit(component),
      ...(component.valueTable ? { valueTable: component.valueTable } : {}),
      ...(component.whiteIsZero ? { whiteIsZero: true } : {}),
    })),
    ...(frames ? { frames } : {}),
    ...(channels ? { channels } : {}),
    ...(await spatial(descriptor, geo)),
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
