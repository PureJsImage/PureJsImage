import type { AbortOptions } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { declaredSampleType, unsignedNumber } from '../../netcdf/samples.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { sameStorage } from '../plane-storage.ts'
import { readRasterSample } from '../samples.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import type { Hdf5File } from './hdf5-file.ts'
import { type Hdf5ScientificDataset, hdf5SampleType } from './hdf5-raster.ts'
import { attributeMap, hdf5NumericArrays } from './hdf5-reader.ts'

type Attributes = ReadonlyMap<string, Hdf5Attribute>

const text = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

// NetCDF-C writes numeric attributes as vectors, even for a single value.
const numbers = (attrs: Attributes, key: string, expected?: number) => {
  const attr = attrs.get(key)
  if (!attr) return undefined
  const { datatype, dataspace, data } = attr
  const count = dataspace.elementCount
  if (
    dataspace.rank > 1 ||
    count < 1 ||
    (expected !== undefined && count !== expected) ||
    (datatype.kind !== 'integer' && datatype.kind !== 'float')
  ) {
    throw invalidInput(`Invalid NetCDF-4 ${key} attribute`)
  }
  if (count > 256) throw limitExceeded(`NetCDF-4 ${key} exceeds 256 values`)
  const sampleType = hdf5SampleType(datatype)
  const width = datatype.byteLength
  const bytes = datatype.byteOrder === 'little-endian' && width > 1 ? data.slice() : data
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const values: number[] = []
  for (let offset = 0; offset < bytes.length; offset += width) {
    if (bytes !== data) bytes.subarray(offset, offset + width).reverse()
    values.push(readRasterSample(bytes, view, offset, sampleType))
  }
  return values
}

const scalar = (attrs: Attributes, key: string) => numbers(attrs, key, 1)?.[0]

const packingFor = (attrs: Attributes, type: RasterSampleType, stored: RasterSampleType) => {
  // Markers and range limits use the stored type, also when `_Unsigned` changes the samples.
  const samples = (key: string, expected?: number) => {
    const values = numbers(attrs, key, expected)
    return type === stored ? values : values?.map((value) => unsignedNumber(value, type))
  }
  const scale = scalar(attrs, 'scale_factor')
  const offset = scalar(attrs, 'add_offset')
  const fill = samples('_FillValue', 1)?.[0]
  const missing = samples('missing_value')
  const range = samples('valid_range', 2)
  const min = samples('valid_min', 1)?.[0]
  const max = samples('valid_max', 1)?.[0]
  if (
    scale === undefined &&
    offset === undefined &&
    fill === undefined &&
    !missing &&
    !range &&
    min === undefined &&
    max === undefined
  )
    return undefined
  if (type === 'uint64' || type === 'int64')
    throw unsupportedOperation('NetCDF-4 packed 64-bit integer variables require raw reads')
  if (range && (min !== undefined || max !== undefined))
    throw invalidInput('NetCDF-4 valid_range conflicts with valid_min or valid_max')
  const lower = range?.[0] ?? min
  const upper = range?.[1] ?? max
  if (
    [scale, offset, lower, upper].some((value) => value !== undefined && !Number.isFinite(value)) ||
    (lower !== undefined && upper !== undefined && lower > upper)
  ) {
    throw invalidInput('Invalid NetCDF-4 packing or validity bounds')
  }
  const mask = new Set(missing)
  if (fill !== undefined) mask.add(fill)
  return {
    scale: scale ?? 1,
    offset: offset ?? 0,
    lower: lower ?? -Infinity,
    upper: upper ?? Infinity,
    mask,
    marker: fill ?? missing?.[0],
  }
}

type Packing = NonNullable<ReturnType<typeof packingFor>>

const decode = (value: number, packing: Packing) =>
  value < packing.lower || value > packing.upper || packing.mask.has(value)
    ? NaN
    : value * packing.scale + packing.offset

const unpack = (data: Uint8Array, type: RasterSampleType, packing: Packing) => {
  const width = rasterSampleBytes(type)
  const source = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const bytes = new Uint8Array((data.byteLength / width) * 8)
  const target = new DataView(bytes.buffer)
  for (let offset = 0, out = 0; offset < data.byteLength; offset += width, out += 8) {
    const value = readRasterSample(data, source, offset, type)
    target.setFloat64(out, decode(value, packing), false)
  }
  return bytes
}

const cfDataset = (
  raw: Hdf5ScientificDataset,
  axes: readonly ScientificAxisDescriptor[],
  unit: string | undefined,
  packing: Packing | undefined,
): ScientificDataset => {
  const type = raw.descriptor.sampleType
  const descriptor = normalizeScientificDatasetDescriptor({
    ...raw.descriptor,
    axes,
    sampleType: packing ? 'float64' : type,
    ...(packing &&
    (packing.mask.size || Number.isFinite(packing.lower) || Number.isFinite(packing.upper))
      ? { noDataValue: NaN }
      : {}),
    components: [{ id: 'value', kind: 'scalar', ...(unit ? { unit } : {}) }],
    metadata: {
      ...raw.descriptor.metadata,
      cf: {
        storedSampleType: type,
        ...(packing
          ? {
              scale_factor: packing.scale,
              add_offset: packing.offset,
              missingValues: [...packing.mask].map((n) => (Number.isFinite(n) ? n : String(n))),
              ...(Number.isFinite(packing.lower) ? { valid_min: packing.lower } : {}),
              ...(Number.isFinite(packing.upper) ? { valid_max: packing.upper } : {}),
            }
          : {}),
      },
    },
  })
  const format = Object.freeze({ sampleType: 'float64' as const, channels: 1, planar: false })
  return Object.freeze({
    descriptor,
    ...sameStorage(raw),
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      if (!packing) return yield* raw.readPlane(request)
      const { width, height } = normalizeScientificPlaneReadRequest(descriptor, request)
      if (width > Math.floor(268_435_456 / 8 / height))
        throw limitExceeded('NetCDF-4 unpacked plane exceeds 256 MiB')
      for await (const block of raw.readPlane(request)) {
        yield Object.freeze({
          ...block,
          format,
          stride: block.width * 8,
          data: unpack(block.data, type, packing),
        })
      }
    },
    async *readSeries(request: Readonly<ScientificSeriesReadRequest>) {
      if (!packing) return yield* raw.readSeries(request)
      const { length } = normalizeScientificSeriesReadRequest(descriptor, request)
      if (length > 268_435_456 / 8) throw limitExceeded('NetCDF-4 unpacked series exceeds 256 MiB')
      for await (const block of raw.readSeries(request)) {
        yield Object.freeze({ ...block, format, data: unpack(block.data, type, packing) })
      }
    },
  })
}

const dimension = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) throw invalidInput('Invalid NetCDF-4 dimension ID')
  return value
}

export const netcdf4CoordinateAxis = async (
  raw: Hdf5ScientificDataset,
  path: string,
  resourceId: string,
  attrs: Attributes,
  packing: Packing | undefined,
  options: AbortOptions,
): Promise<ScientificAxisDescriptor> => {
  const axis = raw.descriptor.axes[0]
  if (!axis || raw.descriptor.axes.length !== 1)
    throw invalidInput('NetCDF-4 coordinate scale must be one-dimensional')
  const stored: number[] = []
  const type = raw.descriptor.sampleType
  const width = rasterSampleBytes(type)
  for await (const block of raw.readSeries({ axisId: axis.id, fixedIndices: [], ...options })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let offset = 0; offset < block.data.byteLength; offset += width)
      stored.push(readRasterSample(block.data, view, offset, type))
  }
  const values = packing ? stored.map((value) => decode(value, packing)) : stored
  const origin = values[0]
  if (values.length !== axis.length || origin === undefined || !values.every(Number.isFinite))
    throw invalidInput(`Invalid NetCDF-4 coordinate values for ${path}`)
  // Rounding hides the equal steps of packed coordinates, so compare the stored numbers.
  const first = stored[0] ?? 0
  const storedStep = (stored[1] ?? first) - first
  const step = packing ? storedStep * packing.scale : storedStep
  let regular = values.length > 1
  for (let i = 1; i < values.length; i++) {
    const value = values[i] ?? NaN
    const previous = values[i - 1] ?? NaN
    if (!step || (step > 0 ? value <= previous : value >= previous))
      throw invalidInput(`Nonmonotonic NetCDF-4 coordinates for ${path}`)
    if (stored[i] !== first + i * storedStep) regular = false
  }
  const name = path.slice(path.lastIndexOf('/') + 1)
  const unit = text(attrs, 'units')
  const standard = text(attrs, 'standard_name')
  const kind = text(attrs, 'axis')?.toUpperCase()
  const temporal = kind === 'T' || standard === 'time' || unit?.includes(' since ')
  // Units decide first. Some producers label both vectors longitude.
  const angle = /^degrees?_?(north|east|n|e)$/iu.exec(unit ?? '')?.[1]?.[0]?.toLowerCase()
  const north =
    angle === 'n' ||
    (!angle && (/^(?:grid_)?latitude$|^projection_y/u.test(standard ?? '') || kind === 'Y'))
  const east =
    angle === 'e' ||
    (!angle && (/^(?:grid_)?longitude$|^projection_x/u.test(standard ?? '') || kind === 'X'))
  const spatial = north || east || kind === 'X' || kind === 'Y' || kind === 'Z'
  return {
    ...axis,
    name,
    kind: temporal ? 'time' : spatial ? 'space' : 'other',
    ...(!temporal && (north || east) ? { direction: north ? 'north' : 'east' } : {}),
    ...(unit ? { unit } : {}),
    coordinates: regular ? { type: 'linear', origin, step } : { type: 'lookup', values },
    calibration: { kind: 'embedded', resourceId, locator: path },
  }
}

export const netcdf4VariableLayouts = async (
  file: Hdf5File,
  resourceId: string,
  maximum: number,
  options: AbortOptions,
  /** Keep indices or stored values where coordinates or attributes cannot be used. */
  tolerant = false,
) => {
  const usable = async <T>(read: () => T | Promise<T>) => {
    try {
      return await read()
    } catch (error) {
      if (!tolerant || !(error instanceof ImageError)) throw error
      return undefined
    }
  }
  const entries = await hdf5NumericArrays(file, 'netcdf4', options)
  const dimensions = new Map<number, ScientificAxisDescriptor>()
  const scales = new Map<bigint, ScientificAxisDescriptor>()
  const variables = []
  let lookupValues = 0
  let remaining = maximum
  for (const { id, dataset: array } of entries) {
    const attrs = await attributeMap(
      file,
      id,
      [
        'CLASS',
        'NAME',
        'DIMENSION_LIST',
        '_Netcdf4Coordinates',
        '_Netcdf4Dimid',
        'axis',
        'standard_name',
        'units',
        '_Unsigned',
        'scale_factor',
        'add_offset',
        '_FillValue',
        'missing_value',
        'valid_range',
        'valid_min',
        'valid_max',
      ],
      options,
    )
    const stored = array.descriptor.sampleType
    const type = declaredSampleType(stored, await usable(() => text(attrs, '_Unsigned')))
    const dataset = type === stored ? array : array.withSampleType(type)
    const packing = await usable(() => packingFor(attrs, type, stored))
    let ids = await usable(() =>
      numbers(attrs, '_Netcdf4Coordinates', dataset.descriptor.axes.length)?.map(dimension),
    )
    let refs = ids ? undefined : attrs.get('DIMENSION_LIST')?.dimensionScales
    const readScale = async () => {
      const dim = scalar(attrs, '_Netcdf4Dimid')
      const key = dim === undefined ? undefined : dimension(dim)
      // Writers without dimension IDs still name the vector after its scale.
      if (key === undefined && (ids || text(attrs, 'NAME') !== id.slice(id.lastIndexOf('/') + 1)))
        return
      const object = await file.get(id, options)
      if (
        object?.kind !== 'dataset' ||
        scales.has(object.address) ||
        (key !== undefined && (dimensions.has(key) || (ids && ids[0] !== key)))
      )
        throw invalidInput('Conflicting NetCDF-4 dimension scales')
      remaining -= dataset.descriptor.axes[0]?.length ?? 0
      if (remaining < 0) throw limitExceeded('NetCDF-4 coordinate data exceeds maxCoordinateValues')
      const axis = await netcdf4CoordinateAxis(dataset, id, resourceId, attrs, packing, options)
      scales.set(object.address, axis)
      if (key === undefined) refs = [object.address]
      else {
        dimensions.set(key, axis)
        ids = [key]
      }
    }
    if (text(attrs, 'CLASS') === 'DIMENSION_SCALE') await usable(readScale)
    variables.push({
      id,
      dataset,
      unit: text(attrs, 'units'),
      packing,
      packed: packing
        ? packing.scale !== 1 || packing.offset !== 0
        : attrs.has('scale_factor') || attrs.has('add_offset'),
      ids,
      refs,
    })
  }
  // Never guess a coordinate by comparing lengths. Latitude and longitude often have equal sizes.
  const layouts = variables.map(({ dataset, ids, refs, ...variable }) => {
    const linked = refs?.length === dataset.descriptor.axes.length ? refs : undefined
    const axes = dataset.descriptor.axes.map((axis, index) => {
      const key = ids?.[index]
      const ref = linked?.[index]
      const scale =
        key !== undefined ? dimensions.get(key) : ref === undefined ? undefined : scales.get(ref)
      if (!scale) return axis
      if (scale.length !== axis.length) {
        if (tolerant) return axis
        throw invalidInput(`NetCDF-4 dimension length mismatch for ${variable.id}`)
      }
      // Descriptor normalization copies each lookup. Bound repeated references as
      // well as the number of distinct coordinates read from the file.
      if (scale.coordinates.type === 'lookup') {
        lookupValues += axis.length
        if (lookupValues > 1_048_576) {
          if (tolerant) return axis
          throw limitExceeded('NetCDF-4 axis lookups exceed 1,048,576 stored values')
        }
      }
      return { ...scale, id: axis.id }
    })
    return { ...variable, dataset, axes, hasDimensionIds: ids !== undefined }
  })
  return { variables: layouts, remaining }
}

export const netcdf4CFVariables = async (
  file: Hdf5File,
  resourceId: string,
  maximum: number,
  options: AbortOptions,
) => {
  const { variables } = await netcdf4VariableLayouts(file, resourceId, maximum, options)
  return variables.map(({ id, dataset, axes, unit, packing }) => ({
    id,
    name: id,
    dataset: cfDataset(dataset, axes, unit, packing),
  }))
}

export { numbers as netcdf4AttributeNumbers }
