import { throwIfAborted } from '../../abort.ts'
import { ImageError } from '../../errors.ts'
import { throwMissing } from '../../host-globals.ts'
import { cfAxisMeaning, cfPixelToModel, cfProjection, cfReferenceSystem } from '../../netcdf/cf.ts'
import { rasterSampleBytes } from '../../raster.ts'
import type { ZarrArrayMetadata, ZarrStore } from '../../zarr/core.ts'
import type {
  ScientificAffineTransform,
  ScientificAxisDescriptor,
  ScientificComponentDescriptor,
  ScientificSpatialReference,
  ScientificValidRange,
} from '../dataset.ts'
import { readRasterBigIntSample, readRasterSample } from '../samples.ts'
import { sampleNoData, usableSample } from '../scalar-no-data.ts'
import { isRecord } from './zarr-group.ts'
import { finite, missingValues, packing, zarrSampleType, zarrValues } from './zarr-values.ts'

type Attributes = Readonly<Record<string, unknown>>

const maximumValues = 65_536

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined)
/** Equal steps, except for the rounding that the stored type causes. Undefined when not ordered. */
const coordinatesOf = (values: readonly number[], float32: boolean) => {
  const origin = values[0]
  const last = values.at(-1)
  if (origin === undefined || last === undefined || !values.every(Number.isFinite)) return undefined
  if (values.length === 1) return { type: 'lookup' as const, values }
  const step = (last - origin) / (values.length - 1)
  const rounding = 16 * (float32 ? 2 ** -24 : 2 ** -53) * Math.max(Math.abs(origin), Math.abs(last))
  let regular = Math.abs(step) > 2 * rounding
  for (const [index, value] of values.entries()) {
    if (index && !((value - (values[index - 1] ?? NaN)) * step > 0)) return undefined
    if (Math.abs(value - (origin + index * step)) > rounding) regular = false
  }
  return regular ? { type: 'linear' as const, origin, step } : { type: 'lookup' as const, values }
}

const sixNumbers = (value: unknown): ScientificAffineTransform | undefined => {
  if (!Array.isArray(value) || value.length !== 6) return undefined
  const [a, b, c, d, e, f] = value.map(finite)
  return [a, b, c, d, e, f].includes(undefined)
    ? undefined
    : [a ?? 0, b ?? 0, c ?? 0, d ?? 0, e ?? 0, f ?? 0]
}

export interface ZarrArrayPlace {
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly component: ScientificComponentDescriptor
  readonly noDataValue?: number
  readonly otherNoDataValues?: readonly (number | string)[]
  readonly validRange?: ScientificValidRange
  readonly spatialReference?: ScientificSpatialReference
}

/**
 * Coordinates, unit, scale and place that xarray, CF and GeoZarr attributes declare for the arrays
 * of one group. Whatever cannot be used leaves a gap. The samples stay as stored.
 */
export const createZarrPlaces = (
  store: ZarrStore,
  resourceId: string,
  declared: ReadonlyMap<string, Attributes>,
  signal?: AbortSignal,
) => {
  let remaining = maximumValues
  const vectors = new Map<string, Omit<ScientificAxisDescriptor, 'id'> | undefined>()
  const nodes = new Map<string, Attributes>()

  // A grid mapping is an array without a shape, so only its attributes are read.
  const attributesOf = async (path: string): Promise<Attributes> => {
    const known = declared.get(path) ?? nodes.get(path)
    if (known) return known
    let found: Attributes = {}
    try {
      const file = store.format === 3 ? 'zarr.json' : '.zattrs'
      const json = await store.readJsonOptional(path ? `${path}/${file}` : file, signal)
      const attributes = store.format === 3 && isRecord(json) ? json.attributes : json
      if (isRecord(attributes)) found = attributes
    } catch (error) {
      throwIfAborted(signal)
      throwMissing(error)
      if (!(error instanceof ImageError)) throw error
    }
    nodes.set(path, found)
    return found
  }

  const readVector = async (path: string, name: string, length: number) => {
    const file = store.format === 2 ? '.zarray' : 'zarr.json'
    if (length > remaining || !(await store.resolve(`${path}/${file}`, signal))) return undefined
    const array = await store.openArray(path, signal)
    if (array.shape.length !== 1 || array.shape[0] !== length || array.dimensionNames?.[0] !== name)
      return undefined
    const { scale, offset } = packing(array.attributes)
    if (scale === undefined || offset === undefined) return undefined
    remaining -= length
    const data = await store.readRegion(array, [0], [length], signal)
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const sampleType = zarrSampleType(array)
    const width = rasterSampleBytes(sampleType)
    const values: number[] = []
    const missing = sampleNoData(
      {
        sampleType,
        ...missingValues(array, store.format),
      },
      0,
    )
    for (let i = 0; i < data.byteLength; i += width) {
      const value =
        sampleType === 'int64' || sampleType === 'uint64'
          ? readRasterBigIntSample(view, i, sampleType)
          : readRasterSample(data, view, i, sampleType)
      if (
        !usableSample(value, missing) ||
        (typeof value === 'bigint' && !Number.isSafeInteger(Number(value)))
      )
        return undefined
      values.push(Number(value) * scale + offset)
    }
    const coordinates = coordinatesOf(values, array.dataType === 'float32')
    if (!coordinates) return undefined
    const { units, standard_name, axis } = array.attributes
    const unit = text(units)
    return {
      name,
      length,
      ...cfAxisMeaning(unit, text(standard_name), text(axis)),
      ...(unit ? { unit } : {}),
      coordinates,
      calibration: { kind: 'embedded', resourceId, locator: path },
    } satisfies Omit<ScientificAxisDescriptor, 'id'>
  }

  const vector = async (path: string, name: string, length: number) => {
    const key = `${path}:${length}`
    if (!vectors.has(key)) {
      let found: Omit<ScientificAxisDescriptor, 'id'> | undefined
      try {
        found = await readVector(path, name, length)
      } catch (error) {
        throwIfAborted(signal)
        throwMissing(error)
        if (!(error instanceof ImageError)) throw error
      }
      vectors.set(key, found)
    }
    return vectors.get(key)
  }

  return async (
    image: ZarrArrayMetadata,
    indices: readonly ScientificAxisDescriptor[],
  ): Promise<ZarrArrayPlace> => {
    const folder = image.path.slice(0, image.path.lastIndexOf('/') + 1)
    const names = image.dimensionNames ?? []
    const mapping = text(image.attributes.grid_mapping)
    const group = image.path ? await attributesOf(folder.slice(0, -1)) : {}
    const rowsAndColumns = names.at(-2) === 'y' && names.at(-1) === 'x'
    const transform = rowsAndColumns ? sixNumbers(group['spatial:transform']) : undefined
    const mapped = rowsAndColumns && (mapping || transform)
    const axes: ScientificAxisDescriptor[] = []
    for (const [index, axis] of indices.entries()) {
      const name = names[index]
      const simple = name && /^[\w-][\w.-]*$/u.test(name)
      const found = simple ? await vector(`${folder}${name}`, name, axis.length) : undefined
      const own = { ...axis, ...found }
      // A mapped grid is measured along x and y, even without a standard name.
      const towards = mapped && (name === 'x' ? 'east' : name === 'y' ? 'north' : undefined)
      axes.push(towards ? { ...own, kind: 'space', direction: towards } : own)
    }
    const component: ScientificComponentDescriptor = {
      id: 'value',
      kind: 'scalar',
      ...zarrValues(image),
    }
    const missing = missingValues(image, store.format)
    const spatialReference = await placeOf(folder, mapping, group, transform, axes)
    return {
      axes,
      component,
      ...missing,
      ...(spatialReference ? { spatialReference } : {}),
    }
  }

  async function placeOf(
    folder: string,
    mapping: string | undefined,
    group: Attributes,
    transform: ScientificAffineTransform | undefined,
    axes: readonly ScientificAxisDescriptor[],
  ): Promise<ScientificSpatialReference | undefined> {
    const [x, ...xs] = axes.filter(({ direction }) => direction === 'east')
    const [y, ...ys] = axes.filter(({ direction }) => direction === 'north')
    if (!x || !y || xs.length || ys.length) return undefined
    const described =
      mapping && /^[\w-][\w.-]*$/u.test(mapping) ? await attributesOf(folder + mapping) : undefined
    const projection = described && cfProjection((name) => described[name])
    const wkt = described && (text(described.crs_wkt) ?? text(described.spatial_ref))
    const code = /^EPSG:([1-9]\d*)$/u.exec(text(group['proj:code']) ?? '')?.[1]
    if (!described && !(transform && code)) return undefined
    const named = cfReferenceSystem(wkt, projection?.name)
    const crs = named.code || !code ? named : { ...named, authority: 'EPSG', code }
    const metadata = projection
      ? { gridMapping: { grid_mapping_name: projection.name, ...projection.parameters } }
      : {}
    // GeoZarr states the transform itself, and its cells start at pixel edges unless it says node.
    if (transform)
      return {
        crs,
        pixelInterpretation:
          group['spatial:registration'] === 'node' ? 'pixel-is-point' : 'pixel-is-area',
        pixelToModel: transform,
        metadata,
      }
    const [column, row] = [x.coordinates, y.coordinates]
    const grid =
      column.type === 'linear' && row.type === 'linear'
        ? cfPixelToModel([column, x.unit], [row, y.unit], projection, crs, wkt)
        : undefined
    return {
      crs,
      pixelInterpretation: 'pixel-is-point',
      ...(grid ? { pixelToModel: grid.pixelToModel } : {}),
      metadata,
    }
  }
}
