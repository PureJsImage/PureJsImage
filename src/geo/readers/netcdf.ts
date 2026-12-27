import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedFormat } from '../../errors.ts'
import {
  cfGridMappings as cfMappings,
  cfPixelToModel,
  cfProjection,
  storedUnit,
} from '../../netcdf/cf.ts'
import {
  type NetCdfAttribute,
  type NetCdfClassicFile,
  type NetCdfVariable,
  type NetCdfVariableSectionRequest,
  netCdfAttributeNumbers,
  netCdfAttributeString,
  openNetCdfClassic,
  readNetCdfVariableSection,
  readNetCdfVariableValues,
} from '../../netcdf/classic.ts'
import { defaultFill, fitsStoredSample, unsignedNumber } from '../../netcdf/samples.ts'
import type { RasterBlock, RasterSampleType } from '../../raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
  ScientificPlaneReadCapability,
  ScientificPlaneReadRequest,
  ScientificSeriesBlock,
  ScientificSeriesReadRequest,
  ScientificStorage,
} from '../../scientific/dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
} from '../../scientific/dataset.ts'
import { storageCounter } from '../../scientific/plane-storage.ts'
import type { ScientificOpenContext, ScientificReaderDescriptor } from '../../scientific/reader.ts'
import {
  arrayDocument,
  createScientificDatasetIdentity,
  identifyScientificDataset,
} from '../../scientific/reader.ts'
import { scalarNoData, storedMissing, usableScalar } from '../../scientific/scalar-no-data.ts'
import { normalizeScientificSeriesReadRequest } from '../../scientific/series.ts'
import { wktAuthority } from '../../wkt.ts'
import type {
  GeoAffineTransform,
  GeoAxisKind,
  GeoBandDescriptor,
  GeoDiagnostic,
  GeoMetadataObject,
  GeoNoDataValue,
  GeoRasterDataset,
  GeoSpatialReference,
} from '../contracts.ts'
import { geoRasterSchemaVersion, normalizeGeoSpatialReference } from '../contracts.ts'
import { geoCoordinateSystemTypeFromWkt } from '../crs.ts'
import type { GeoRasterDocument, GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

export interface GeoNetCdfReaderLimits {
  readonly maxHeaderBytes?: number
  readonly headerReadChunkBytes?: number
  readonly maxDimensions?: number
  readonly maxVariables?: number
  readonly maxAttributes?: number
  readonly maxNameBytes?: number
  readonly maxAttributeValues?: number
  readonly maxAttributeBytes?: number
  readonly maxRecordCount?: number
  readonly maxVariableElements?: number
  readonly maxCoordinateValues?: number
  readonly maxCoordinateBytes?: number
  readonly maxRegionBytes?: number
  readonly maxRegionValues?: number
  readonly maxReadOperations?: number
  readonly coordinateRelativeTolerance?: number
  readonly coordinateAbsoluteTolerance?: number
}

export interface CfGridMappingDefinition {
  readonly name: string
  readonly coordinateSystemType: GeoSpatialReference['coordinateSystemType']
  readonly requiresCoordinateTransformer: boolean
}

export const cfGridMappings: readonly CfGridMappingDefinition[] = cfMappings

export const geoNetCdfReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/geo/netcdf',
  version: '1.1.0',
  format: 'Classic NetCDF with CF rectilinear grids',
  extensions: Object.freeze(['nc', 'cdf', 'netcdf']),
  mediaTypes: Object.freeze(['application/x-netcdf']),
  capabilities: Object.freeze({
    containers: ['CDF-1', 'CDF-2', 'CDF-5'],
    datasets: 'one-per-regular-CF-raster-variable',
    regionReads: true,
    remoteRangeReads: true,
    curvilinear: 'pixel-space-coordinate-planes',
    netcdf4: false,
  }),
})

interface ResolvedReaderLimits {
  readonly maxCoordinateValues: number
  readonly maxCoordinateBytes: number
  readonly maxRegionBytes: number
  readonly maxRegionValues: number
  readonly maxReadOperations: number
  readonly coordinateRelativeTolerance: number
  readonly coordinateAbsoluteTolerance: number
}

interface RegularAxis {
  readonly origin: number
  readonly step: number
  readonly values: readonly number[]
}

interface CandidateRecord {
  readonly variable: string
  readonly status: 'dataset' | 'not-raster' | 'unsupported-grid'
  readonly reason: string
  readonly diagnostics: readonly GeoDiagnostic[]
}

const positive = (value: number | undefined, fallback: number, label: string): number => {
  const result = value ?? fallback
  if (!Number.isSafeInteger(result) || result < 1) throw invalidInput(`${label} must be positive`)
  return result
}

const nonNegativeFinite = (value: number | undefined, fallback: number, label: string): number => {
  const result = value ?? fallback
  if (!Number.isFinite(result) || result < 0) {
    throw invalidInput(`${label} must be a non-negative finite number`)
  }
  return result
}

const resolveReaderLimits = (options: Readonly<GeoNetCdfReaderLimits>): ResolvedReaderLimits =>
  Object.freeze({
    maxCoordinateValues: positive(options.maxCoordinateValues, 65_536, 'maxCoordinateValues'),
    maxCoordinateBytes: positive(
      options.maxCoordinateBytes,
      16 * 1024 * 1024,
      'maxCoordinateBytes',
    ),
    maxRegionBytes: positive(options.maxRegionBytes, 64 * 1024 * 1024, 'maxRegionBytes'),
    maxRegionValues: positive(options.maxRegionValues, 16_777_216, 'maxRegionValues'),
    maxReadOperations: positive(options.maxReadOperations, 1_048_576, 'maxReadOperations'),
    coordinateRelativeTolerance: nonNegativeFinite(
      options.coordinateRelativeTolerance,
      1e-9,
      'coordinateRelativeTolerance',
    ),
    coordinateAbsoluteTolerance: nonNegativeFinite(
      options.coordinateAbsoluteTolerance,
      1e-12,
      'coordinateAbsoluteTolerance',
    ),
  })

const attributeMetadata = (attributes: readonly NetCdfAttribute[]): GeoMetadataObject =>
  normalizeScientificMetadataObject(
    Object.fromEntries(
      attributes.map((attribute) => [
        attribute.name,
        typeof attribute.values === 'string'
          ? attribute.values
          : attribute.values.map((value) =>
              Number.isNaN(value)
                ? 'NaN'
                : value === Number.POSITIVE_INFINITY
                  ? 'Infinity'
                  : value === Number.NEGATIVE_INFINITY
                    ? '-Infinity'
                    : value,
            ),
      ]),
    ),
  )

const finiteScalar = (values: readonly number[] | undefined): number | undefined =>
  values?.length === 1 && Number.isFinite(values[0]) ? values[0] : undefined

const scalarAttribute = (
  attributes: readonly NetCdfAttribute[],
  name: string,
): number | undefined => finiteScalar(netCdfAttributeNumbers(attributes, name))

// Markers and range limits use the stored type, also when `_Unsigned` changes the type of the samples.
const reinterpreted = ({ type, sampleType }: NetCdfVariable) =>
  sampleType?.startsWith('uint') && !type.startsWith('u') ? sampleType : undefined

const sampleNumbers = (variable: NetCdfVariable, name: string): readonly number[] | undefined => {
  const values = netCdfAttributeNumbers(variable.attributes, name)
  const unsigned = reinterpreted(variable)
  const samples = unsigned ? values?.map((value) => unsignedNumber(value, unsigned)) : values
  const type = variable.sampleType
  return type && samples?.some((v) => !fitsStoredSample(v, type)) ? undefined : samples
}

const validRange = (variable: NetCdfVariable): readonly [number, number] | undefined => {
  const declared = sampleNumbers(variable, 'valid_range')
  if (declared?.length === 2 && declared.every(Number.isFinite)) {
    return Object.freeze([declared[0] ?? 0, declared[1] ?? 0])
  }
  const minimum = finiteScalar(sampleNumbers(variable, 'valid_min'))
  const maximum = finiteScalar(sampleNumbers(variable, 'valid_max'))
  return storedMissing(undefined, undefined, minimum, maximum).validRange
}

const noDataValue = (variable: NetCdfVariable): GeoNoDataValue | undefined => {
  const fill = sampleNumbers(variable, '_FillValue')
  const missing = sampleNumbers(variable, 'missing_value')
  const { sampleType } = variable
  if (!fill && !reinterpreted(variable)) {
    if (sampleType === 'int64') return '-9223372036854775806'
    if (sampleType === 'uint64') return '18446744073709551614'
  }
  const implicit = sampleType && !reinterpreted(variable) ? defaultFill[sampleType] : undefined
  const value = fill?.length === 1 ? fill[0] : (implicit ?? missing?.find(Number.isFinite))
  if (value === undefined) return undefined
  if (Number.isNaN(value)) return 'NaN'
  return Number.isFinite(value) ? value : undefined
}

const missingFor = (variable: NetCdfVariable) => {
  const range = validRange(variable)
  const noData = noDataValue(variable)
  const exact = typeof noData === 'string' && noData !== 'NaN'
  return {
    ...storedMissing(
      noData === undefined || exact ? undefined : Number(noData),
      sampleNumbers(variable, 'missing_value'),
      range?.[0],
      range?.[1],
    ),
    // Only the spatial marker can hold the exact decimal text of a 64-bit integer.
    ...(exact && {
      spatialReference: {
        crs: { kind: 'unknown' },
        pixelInterpretation: 'unspecified',
        noData: { kind: 'scalar', value: noData },
      } as const,
    }),
  }
}

const coordinateTokens = (variable: NetCdfVariable): readonly string[] =>
  Object.freeze(
    (netCdfAttributeString(variable.attributes, 'coordinates') ?? '')
      .trim()
      .split(/\s+/u)
      .filter((value) => value.length > 0),
  )

type CoordinateRole = 'x' | 'y' | 'time' | 'vertical' | 'band' | 'ensemble' | 'other'

const coordinateRole = (variable: NetCdfVariable): CoordinateRole => {
  const standard = netCdfAttributeString(variable.attributes, 'standard_name')?.toLowerCase() ?? ''
  const axis = netCdfAttributeString(variable.attributes, 'axis')?.toUpperCase()
  const units = netCdfAttributeString(variable.attributes, 'units')?.toLowerCase() ?? ''
  const name = variable.name.toLowerCase()
  if (
    axis === 'X' ||
    standard === 'longitude' ||
    standard === 'projection_x_coordinate' ||
    /degrees?_east/u.test(units) ||
    /^(?:lon|longitude|x)$/u.test(name)
  ) {
    return 'x'
  }
  if (
    axis === 'Y' ||
    standard === 'latitude' ||
    standard === 'projection_y_coordinate' ||
    /degrees?_north/u.test(units) ||
    /^(?:lat|latitude|y)$/u.test(name)
  ) {
    return 'y'
  }
  if (axis === 'T' || standard === 'time' || /\bsince\b/u.test(units) || name === 'time') {
    return 'time'
  }
  if (
    axis === 'Z' ||
    netCdfAttributeString(variable.attributes, 'positive') !== undefined ||
    /height|depth|altitude|pressure/u.test(standard) ||
    /^(?:z|level|lev|depth|height)$/u.test(name)
  ) {
    return 'vertical'
  }
  if (/band|channel|wavelength/u.test(`${standard} ${name}`)) return 'band'
  if (/ensemble|realization|member/u.test(`${standard} ${name}`)) return 'ensemble'
  return 'other'
}

const mappingByName = (name: string | undefined): CfGridMappingDefinition | undefined =>
  name === undefined ? undefined : cfGridMappings.find((entry) => entry.name === name)

const regularAxis = (
  values: readonly number[],
  limits: ResolvedReaderLimits,
): RegularAxis | undefined => {
  if (values.length < 2 || values.some((value) => !Number.isFinite(value))) return undefined
  const origin = values[0]
  const last = values.at(-1)
  if (origin === undefined || last === undefined) return undefined
  const step = (last - origin) / (values.length - 1)
  if (!Number.isFinite(step) || step === 0) return undefined
  for (let index = 0; index < values.length; index += 1) {
    const expected = origin + index * step
    const actual = values[index]
    if (actual === undefined) return undefined
    const tolerance = Math.max(
      limits.coordinateAbsoluteTolerance,
      limits.coordinateRelativeTolerance * Math.max(1, Math.abs(step), Math.abs(expected)),
    )
    if (Math.abs(actual - expected) > tolerance) return undefined
  }
  return Object.freeze({ origin, step, values })
}

const wktType = (wkt: string): GeoSpatialReference['coordinateSystemType'] | undefined => {
  const type = geoCoordinateSystemTypeFromWkt(wkt)
  return type === 'unknown' ? undefined : type
}

const spatialReference = (
  xCoordinate: NetCdfVariable,
  yCoordinate: NetCdfVariable,
  mappingVariable: NetCdfVariable | undefined,
  x: { readonly origin: number; readonly step: number },
  y: { readonly origin: number; readonly step: number },
): {
  readonly reference: GeoSpatialReference
  readonly diagnostics: readonly GeoDiagnostic[]
  readonly pixelToWorld: GeoAffineTransform
} => {
  const mappingName =
    mappingVariable === undefined
      ? undefined
      : netCdfAttributeString(mappingVariable.attributes, 'grid_mapping_name')
  const definition = mappingByName(mappingName)
  const wkt =
    mappingVariable === undefined
      ? undefined
      : (netCdfAttributeString(mappingVariable.attributes, 'crs_wkt') ??
        netCdfAttributeString(mappingVariable.attributes, 'spatial_ref') ??
        netCdfAttributeString(mappingVariable.attributes, 'proj4') ??
        netCdfAttributeString(mappingVariable.attributes, 'proj4text'))
  const coordinateType =
    wkt === undefined
      ? (definition?.coordinateSystemType ??
        (coordinateRole(xCoordinate) === 'x' &&
        /degrees?_east/u.test(netCdfAttributeString(xCoordinate.attributes, 'units') ?? '')
          ? 'geographic'
          : 'unknown'))
      : (wktType(wkt) ?? definition?.coordinateSystemType ?? 'unknown')
  const authority = wkt === undefined ? undefined : wktAuthority(wkt)
  const unsupportedMapping = mappingName !== undefined && definition === undefined
  const diagnostics: GeoDiagnostic[] = unsupportedMapping
    ? [
        Object.freeze({
          severity: 'warning',
          code: 'netcdf-unsupported-grid-mapping',
          message: `CF grid mapping ${mappingName} is preserved but is not recognized.`,
          path: `variables.${mappingVariable?.name ?? ''}.grid_mapping_name`,
        }),
      ]
    : []
  const grid = cfPixelToModel(
    [{ type: 'linear', ...x }, netCdfAttributeString(xCoordinate.attributes, 'units')],
    [{ type: 'linear', ...y }, netCdfAttributeString(yCoordinate.attributes, 'units')],
    cfProjection(
      (name) => mappingVariable?.attributes.find((attribute) => attribute.name === name)?.values,
    ),
    { kind: coordinateType === 'projected' ? coordinateType : 'unknown' },
    wkt,
  )
  const evidenceMetadata = normalizeScientificMetadataObject({
    xCoordinate: xCoordinate.name,
    yCoordinate: yCoordinate.name,
    ...(mappingName === undefined ? {} : { gridMappingName: mappingName }),
    ...(mappingVariable === undefined
      ? {}
      : { attributes: attributeMetadata(mappingVariable.attributes) }),
    ...(wkt === undefined ? {} : { originalWkt: wkt }),
  })
  const reference = normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: coordinateType,
    ...(authority?.[0] === undefined ? {} : { authority: authority[0] }),
    ...(authority?.[1] === undefined ? {} : { code: authority[1] }),
    ...(mappingName === undefined ? {} : { name: mappingName }),
    ...(wkt !== undefined && /^\s*(?:PROJCRS|GEOGCRS|GEODCRS|COMPOUNDCRS|VERTCRS)\s*\[/iu.test(wkt)
      ? { wkt2: wkt }
      : {}),
    ...(coordinateType === 'projected' && grid.unit ? { horizontalUnit: { name: grid.unit } } : {}),
    formalAxes: [],
    applicationAxes: {
      x: { name: netCdfAttributeString(xCoordinate.attributes, 'long_name') ?? xCoordinate.name },
      y: { name: netCdfAttributeString(yCoordinate.attributes, 'long_name') ?? yCoordinate.name },
    },
    evidence: [
      {
        kind: 'embedded',
        sourceId: 'primary',
        locator: mappingVariable?.name ?? `${xCoordinate.name},${yCoordinate.name}`,
        citation: 'CF coordinate and grid-mapping attributes',
        metadata: evidenceMetadata,
      },
    ],
    state: coordinateType === 'unknown' || unsupportedMapping ? 'unknown' : 'incomplete',
    confidence: coordinateType === 'unknown' ? 0.35 : wkt === undefined ? 0.7 : 0.9,
    diagnostics: [
      ...(coordinateType === 'unknown'
        ? [
            {
              severity: 'warning' as const,
              code: 'unknown-crs' as const,
              message:
                'CF coordinates define a grid but the coordinate reference system is incomplete.',
              path: 'spatialReference',
            },
          ]
        : []),
      ...diagnostics,
    ],
  })
  return Object.freeze({
    reference,
    diagnostics: Object.freeze(diagnostics),
    pixelToWorld: grid.pixelToModel,
  })
}

const calendarDiagnostic = (coordinate: NetCdfVariable): GeoDiagnostic | undefined => {
  const calendar = netCdfAttributeString(coordinate.attributes, 'calendar')?.toLowerCase()
  if (calendar === undefined) return undefined
  const supported = new Set([
    'standard',
    'gregorian',
    'proleptic_gregorian',
    'julian',
    'noleap',
    '365_day',
    'all_leap',
    '366_day',
    '360_day',
  ])
  return supported.has(calendar)
    ? undefined
    : Object.freeze({
        severity: 'warning',
        code: 'netcdf-unsupported-calendar',
        message: `CF calendar ${calendar} is preserved but is not interpreted.`,
        path: `variables.${coordinate.name}.calendar`,
      })
}

class NetCdfScientificDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #file: NetCdfClassicFile
  readonly #variable: NetCdfVariable
  readonly #limits: ResolvedReaderLimits
  readonly #counts = storageCounter()
  readonly storage: ScientificStorage = {
    counts: this.#counts,
    // Samples of a row touch each other only when the last dimension runs across.
    plane: async ({ displayAxes: [across] }) => {
      const last = this.descriptor.axes.at(-1)
      return last?.id === across ? { tile: [last.length, 1], forward: false } : undefined
    },
  }

  constructor(options: {
    readonly descriptor: NormalizedScientificDatasetDescriptor
    readonly file: NetCdfClassicFile
    readonly variable: NetCdfVariable
    readonly limits: ResolvedReaderLimits
  }) {
    this.descriptor = options.descriptor
    this.#file = options.file
    this.#variable = options.variable
    this.#limits = options.limits
  }

  /** The dimension of each axis stands at the same place in the variable. */
  #dimension(axisId: string) {
    const dimension =
      this.#variable.dimensions[this.descriptor.axes.findIndex((a) => a.id === axisId)]
    if (dimension === undefined) throw invalidInput(`Unknown NetCDF dimension ${axisId}`)
    return dimension.id
  }

  #read(
    xDimensionId: number,
    yDimensionId: number,
    window: Pick<NetCdfVariableSectionRequest, 'x' | 'y' | 'width' | 'height'>,
    selected: Pick<ScientificPlaneReadRequest, 'fixedIndices' | 'signal'>,
  ) {
    return readNetCdfVariableSection(this.#file, this.#variable, {
      xDimensionId,
      yDimensionId,
      fixedIndices: new Map(
        selected.fixedIndices.map(({ axisId, index }) => [this.#dimension(axisId), index] as const),
      ),
      ...window,
      limits: {
        maxBytes: this.#limits.maxRegionBytes,
        maxValues: this.#limits.maxRegionValues,
        maxReadOperations: this.#limits.maxReadOperations,
      },
      ...(selected.signal === undefined ? {} : { signal: selected.signal }),
    })
  }

  get #format() {
    return Object.freeze({
      sampleType: this.descriptor.sampleType,
      channels: 1,
      planar: false,
    })
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    const selected = normalizeScientificPlaneReadRequest(this.descriptor, request)
    const { x, y, width, height, displayAxes } = selected
    const data = await this.#read(
      this.#dimension(displayAxes[0]),
      this.#dimension(displayAxes[1]),
      { x, y, width, height },
      selected,
    )
    this.#counts.tiles += height
    yield Object.freeze({
      x,
      y,
      width,
      height,
      stride: width * this.#variable.elementBytes,
      format: this.#format,
      data,
    })
  }

  async *readSeries(
    request: Readonly<ScientificSeriesReadRequest>,
  ): AsyncIterable<ScientificSeriesBlock> {
    const selected = normalizeScientificSeriesReadRequest(this.descriptor, request)
    const { start, length, fixedIndices } = selected
    const along = this.#dimension(selected.axisId)
    // One row of the plane with another dimension. A single dimension has a second one of length 1.
    const other = this.#variable.dimensions.find(({ id }) => id !== along)
    if (!other) throw invalidInput('NetCDF series has no second dimension')
    const y = fixedIndices.find(({ axisId }) => this.#dimension(axisId) === other.id)?.index ?? 0
    const data = await this.#read(
      along,
      other.id,
      { x: start, y, width: length, height: 1 },
      selected,
    )
    this.#counts.tiles++
    yield Object.freeze({ start, length, format: this.#format, data })
  }
}

const axisKind = (
  role: CoordinateRole,
  coordinate: NetCdfVariable | undefined,
): ScientificAxisDescriptor['kind'] => {
  if (role === 'x' || role === 'y') return 'space'
  if (role === 'time') return 'time'
  if (role === 'vertical') return 'space'
  if (role === 'band') return 'channel'
  if (role === 'ensemble') return 'other'
  return coordinate === undefined ? 'index' : 'other'
}

const geoAxisKind = (role: CoordinateRole): GeoAxisKind => {
  if (role === 'time') return 'time'
  if (role === 'vertical') return 'vertical'
  if (role === 'band') return 'band'
  if (role === 'ensemble') return 'ensemble'
  return 'other'
}

const variableMetadata = (variable: NetCdfVariable): ScientificMetadataObject =>
  normalizeScientificMetadataObject({
    name: variable.name,
    dimensions: variable.dimensions.map(({ name }) => name),
    type: variable.type,
    record: variable.record,
    declaredSize: variable.declaredSize,
    dataOffset: variable.dataOffset,
    attributes: attributeMetadata(variable.attributes),
  })

const createReaderDocument = async (
  context: Readonly<ScientificOpenContext>,
  options: Readonly<GeoNetCdfReaderLimits>,
): Promise<GeoRasterDocument> => {
  const readerLimits = resolveReaderLimits(options)
  const file = await openNetCdfClassic(context.primary.source, {
    ...options,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  const byName = new Map(file.variables.map((variable) => [variable.name, variable]))
  const coordinateVariables = file.variables.filter(
    (variable) =>
      variable.sampleType !== undefined &&
      variable.dimensionIds.length === 1 &&
      variable.dimensionIds[0] !== undefined &&
      variable.name === file.dimensions[variable.dimensionIds[0]]?.name,
  )
  const coordinateCache = new Map<string, Promise<readonly number[] | undefined>>()
  const valuesFor = (variable: NetCdfVariable): Promise<readonly number[] | undefined> => {
    const cached = coordinateCache.get(variable.name)
    if (cached !== undefined) return cached
    const values = readNetCdfVariableValues(
      file,
      variable,
      {
        maxBytes: readerLimits.maxCoordinateBytes,
        maxValues: readerLimits.maxCoordinateValues,
        maxReadOperations: readerLimits.maxReadOperations,
      },
      context.signal,
    ).then((stored) => {
      // CF packs coordinate vectors with the same two attributes as data.
      const scale = scalarAttribute(variable.attributes, 'scale_factor') ?? 1
      const offset = scalarAttribute(variable.attributes, 'add_offset') ?? 0
      if (!variable.sampleType) return undefined
      const missing = scalarNoData({ sampleType: variable.sampleType, ...missingFor(variable) })
      if (!stored.every((value) => usableScalar(value, missing))) return undefined
      const values =
        scale === 1 && offset === 0 ? stored : stored.map((value) => value * scale + offset)
      return values.every(Number.isFinite) ? values : undefined
    })
    coordinateCache.set(variable.name, values)
    return values
  }
  const referencedCoordinates = new Set(
    file.variables
      .flatMap((variable) => [
        ...coordinateTokens(variable),
        netCdfAttributeString(variable.attributes, 'grid_mapping') ?? '',
      ])
      .filter(Boolean),
  )
  // Only link explicit latitude and longitude planes on the same named y,x
  // dimensions. Coordinate order in the CF attribute is not significant.
  const grids = new Map<string, { longitude: string; latitude: string }>()
  const planes = new Set<string>()
  for (const variable of file.variables) {
    if (
      !variable.sampleType ||
      referencedCoordinates.has(variable.name) ||
      new Set(variable.dimensionIds).size !== variable.dimensions.length
    )
      continue
    const coordinates = coordinateTokens(variable).map((name) => byName.get(name))
    const pair = coordinates.filter((v): v is NetCdfVariable => v?.dimensions.length === 2)
    if (
      pair.length !== 2 ||
      coordinates.includes(undefined) ||
      !pair.every(
        (v) =>
          v.sampleType &&
          v.dimensions[0]?.name === 'y' &&
          v.dimensions[1]?.name === 'x' &&
          v.dimensions.every((d) => d.length > 0 && variable.dimensionIds.includes(d.id)),
      )
    )
      continue
    const longitude = pair.find(
      (v) =>
        coordinateRole(v) === 'x' &&
        /^degrees?_east$/iu.test(netCdfAttributeString(v.attributes, 'units') ?? ''),
    )
    const latitude = pair.find(
      (v) =>
        coordinateRole(v) === 'y' &&
        /^degrees?_north$/iu.test(netCdfAttributeString(v.attributes, 'units') ?? ''),
    )
    if (!longitude || !latitude) continue
    grids.set(variable.name, { longitude: longitude.name, latitude: latitude.name })
    planes.add(longitude.name)
    planes.add(latitude.name)
  }
  const pixelArrays: { id: string; name: string; dataset: ScientificDataset }[] = []
  /** Coordinate values within the limits. A longer vector gives no axis. */
  const boundedValues = async (variable: NetCdfVariable) => {
    try {
      return await valuesFor(variable)
    } catch (error: unknown) {
      if (!(error instanceof Error) || !/max(?:Values|Bytes)/u.test(error.message)) throw error
      return undefined
    }
  }
  const axisCoordinates = new Set<NetCdfVariable>()
  const axisOf = (
    dimension: { readonly id: string; readonly length: number },
    role: CoordinateRole,
    coordinate: NetCdfVariable | undefined,
    coordinates: ScientificAxisDescriptor['coordinates'],
  ): ScientificAxisDescriptor => {
    if (coordinate && coordinates.type !== 'index') axisCoordinates.add(coordinate)
    const unit =
      coordinates.type === 'index'
        ? undefined
        : coordinate && netCdfAttributeString(coordinate.attributes, 'units')
    return Object.freeze({
      id: dimension.id,
      name:
        coordinate === undefined
          ? dimension.id
          : (netCdfAttributeString(coordinate.attributes, 'long_name') ?? coordinate.name),
      kind: axisKind(role, coordinate),
      length: dimension.length,
      ...(coordinate !== undefined && (role === 'x' || role === 'y')
        ? { direction: role === 'x' ? ('east' as const) : ('north' as const) }
        : {}),
      ...(unit === undefined ? {} : { unit }),
      coordinates,
    })
  }
  const datasetOf = (
    variable: NetCdfVariable,
    sampleType: RasterSampleType,
    axes: readonly ScientificAxisDescriptor[],
    planeReads: ScientificPlaneReadCapability,
    metadata: ScientificMetadataObject = {},
  ) => {
    const { attributes, name } = variable
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType,
      components: [
        {
          id: name,
          name:
            netCdfAttributeString(attributes, 'long_name') ??
            netCdfAttributeString(attributes, 'standard_name') ??
            name,
          kind: 'scalar',
          ...storedUnit(
            netCdfAttributeString(attributes, 'units'),
            scalarAttribute(attributes, 'scale_factor'),
            scalarAttribute(attributes, 'add_offset'),
          ),
        },
      ],
      ...missingFor(variable),
      metadata: normalizeScientificMetadataObject({
        'purejsimage:netcdf': variableMetadata(variable),
        ...metadata,
      }),
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads,
        seriesReads: { kind: 'any-axis' },
      },
    })
    return new NetCdfScientificDataset({ descriptor, file, variable, limits: readerLimits })
  }
  /** Any two dimensions of an array make a plane when the file does not say what is x and y. */
  const readByIndex = async (variable: NetCdfVariable) => {
    const { name, sampleType, dimensions } = variable
    if (!sampleType) return
    const axes: ScientificAxisDescriptor[] = []
    for (const [index, { id, name, length }] of dimensions.entries()) {
      const coordinate = coordinateVariables.find(({ dimensionIds }) => dimensionIds[0] === id)
      const values = coordinate && (await boundedValues(coordinate))
      // A covariance matrix has the same dimension twice. Each axis needs its own id.
      let axisId = name
      if (dimensions.some((other, place) => other.id === id && place !== index)) {
        axisId = `${name}#${index}`
        while (dimensions.some((d) => d.name === axisId) || axes.some((a) => a.id === axisId))
          axisId = `_${axisId}`
      }
      axes.push(
        axisOf(
          { id: axisId, length },
          coordinateRole(coordinate ?? { ...variable, attributes: [], name }),
          coordinate,
          values ? { type: 'lookup', values } : { type: 'index' },
        ),
      )
    }
    const last = { id: dimensions.length, name: '', length: 1, unlimited: false }
    const numbered = [
      ...dimensions.map((dimension, id) => ({ ...dimension, id })),
      ...(dimensions.length > 1 ? [] : [last]),
    ]
    pixelArrays.push({
      id: name,
      name,
      dataset: datasetOf(
        { ...variable, dimensions: numbered, dimensionIds: numbered.map(({ id }) => id) },
        sampleType,
        axes,
        { kind: dimensions.length > 1 ? 'any-axis-pair' : 'none' },
      ),
    })
  }
  const records: CandidateRecord[] = []
  const entries: { readonly id: string; readonly dataset: GeoRasterDataset }[] = []
  for (const variable of file.variables) {
    throwIfAborted(context.signal)
    const grid = grids.get(variable.name)
    const plane = planes.has(variable.name)
    const cellGrid = grid !== undefined || plane
    if (
      variable.sampleType === undefined ||
      variable.dimensions.length < 2 ||
      coordinateVariables.includes(variable) ||
      (referencedCoordinates.has(variable.name) && !plane)
    ) {
      records.push(
        Object.freeze({
          variable: variable.name,
          status: 'not-raster',
          reason: 'metadata or coordinate variable',
          diagnostics: [],
        }),
      )
      if (variable.dimensions.length > 1 && variable.elementCount > 0) await readByIndex(variable)
      continue
    }
    if (variable.dimensions.some(({ length }) => length < 1)) {
      records.push(
        Object.freeze({
          variable: variable.name,
          status: 'unsupported-grid',
          reason: 'zero-length dimension',
          diagnostics: [],
        }),
      )
      continue
    }
    const explicitCoordinates = coordinateTokens(variable)
      .map((name) => byName.get(name))
      .filter((entry): entry is NetCdfVariable => entry !== undefined)
    const availableCoordinates = [...explicitCoordinates, ...coordinateVariables]
    const curvilinear = availableCoordinates.filter(
      (coordinate) =>
        coordinate.dimensionIds.length === 2 &&
        (coordinateRole(coordinate) === 'x' || coordinateRole(coordinate) === 'y') &&
        coordinate.dimensionIds.every((id) => variable.dimensionIds.includes(id)),
    )
    if (
      curvilinear.some((coordinate) => coordinateRole(coordinate) === 'x') &&
      curvilinear.some((coordinate) => coordinateRole(coordinate) === 'y')
    ) {
      const diagnostic: GeoDiagnostic = Object.freeze({
        severity: 'warning',
        code: 'netcdf-curvilinear-grid',
        message:
          'Two-dimensional longitude/latitude coordinates are curvilinear and are not exposed as an affine Geo raster.',
        path: `variables.${variable.name}.coordinates`,
        metadata: normalizeScientificMetadataObject({
          coordinates: curvilinear.map(({ name }) => name),
        }),
      })
      records.push(
        Object.freeze({
          variable: variable.name,
          status: 'unsupported-grid',
          reason: 'curvilinear coordinates',
          diagnostics: [diagnostic],
        }),
      )
      if (!grid) {
        await readByIndex(variable)
        continue
      }
    }
    const oneDimensional = availableCoordinates.filter(
      (coordinate) =>
        coordinate.dimensionIds.length === 1 &&
        variable.dimensionIds.includes(coordinate.dimensionIds[0] ?? -1),
    )
    const xCoordinate = oneDimensional.find((coordinate) => coordinateRole(coordinate) === 'x')
    const yCoordinate = oneDimensional.find((coordinate) => coordinateRole(coordinate) === 'y')
    // Names alone identify a pixel plane, never a coordinate system. Do not
    // substitute indices for a partial, malformed or declared coordinate pair.
    const indexed =
      !xCoordinate &&
      !yCoordinate &&
      !byName.has('x') &&
      !byName.has('y') &&
      coordinateTokens(variable).length === 0 &&
      new Set(variable.dimensionIds).size === variable.dimensionIds.length
    const xDimension =
      indexed || cellGrid
        ? variable.dimensions.find((d) => d.name === 'x')
        : file.dimensions[xCoordinate?.dimensionIds[0] ?? -1]
    const yDimension =
      indexed || cellGrid
        ? variable.dimensions.find((d) => d.name === 'y')
        : file.dimensions[yCoordinate?.dimensionIds[0] ?? -1]
    if (
      !xDimension ||
      !yDimension ||
      xDimension.id === yDimension.id ||
      new Set(variable.dimensionIds).size !== variable.dimensionIds.length
    ) {
      records.push(
        Object.freeze({
          variable: variable.name,
          status: 'not-raster',
          reason: 'distinct CF X/Y coordinate variables are unavailable',
          diagnostics: [],
        }),
      )
      await readByIndex(variable)
      continue
    }
    const [xValues, yValues] =
      !cellGrid && xCoordinate && yCoordinate
        ? await Promise.all([boundedValues(xCoordinate), boundedValues(yCoordinate)])
        : []
    const xAxis = xValues && regularAxis(xValues, readerLimits)
    const yAxis = yValues && regularAxis(yValues, readerLimits)
    if (plane) {
      records.push({
        variable: variable.name,
        status: 'not-raster',
        reason: 'auxiliary coordinate plane',
        diagnostics: [],
      })
    } else if (indexed) {
      records.push({
        variable: variable.name,
        status: 'unsupported-grid',
        reason: 'index dimensions without X/Y coordinates',
        diagnostics: [
          {
            severity: 'warning',
            code: 'netcdf-index-dimensions',
            message:
              'Read the named x and y dimensions by pixel index. No coordinate vectors locate this plane.',
            path: `variables.${variable.name}.dimensions`,
          },
        ],
      })
    } else if (!grid && (xAxis === undefined || yAxis === undefined)) {
      const diagnostic: GeoDiagnostic = Object.freeze({
        severity: 'warning',
        code: 'netcdf-irregular-rectilinear-grid',
        message:
          'One-dimensional CF coordinates require lookup and are not exposed through the affine-only Geo grid contract.',
        path: `variables.${variable.name}.coordinates`,
        metadata: normalizeScientificMetadataObject({ x: xCoordinate?.name, y: yCoordinate?.name }),
      })
      records.push(
        Object.freeze({
          variable: variable.name,
          status: 'unsupported-grid',
          reason: 'irregular rectilinear coordinates',
          diagnostics: [diagnostic],
        }),
      )
      // Only bounded, complete and finite coordinate vectors place the samples.
      if (!xValues || !yValues) {
        await readByIndex(variable)
        continue
      }
    }
    const coordinateByDimension = new Map<number, NetCdfVariable>()
    for (const coordinate of oneDimensional) {
      const dimensionId = coordinate.dimensionIds[0]
      if (dimensionId !== undefined && !coordinateByDimension.has(dimensionId)) {
        coordinateByDimension.set(dimensionId, coordinate)
      }
    }
    const scientificAxes: ScientificAxisDescriptor[] = []
    const axisKinds: Record<string, GeoAxisKind> = {}
    const axisMetadata: Record<string, GeoMetadataObject> = {}
    const diagnostics: GeoDiagnostic[] = []
    for (const dimension of variable.dimensions) {
      const coordinate = coordinateByDimension.get(dimension.id)
      const role =
        dimension.id === xDimension.id
          ? 'x'
          : dimension.id === yDimension.id
            ? 'y'
            : coordinate === undefined
              ? coordinateRole({ ...variable, attributes: [], name: dimension.name })
              : coordinateRole(coordinate)
      const coordinateValues =
        dimension.id === xDimension.id
          ? xValues
          : dimension.id === yDimension.id
            ? yValues
            : coordinate && (await boundedValues(coordinate))
      const coordinates: ScientificAxisDescriptor['coordinates'] =
        xAxis && yAxis && dimension.id === xDimension.id
          ? Object.freeze({ type: 'linear', origin: xAxis.origin, step: xAxis.step })
          : xAxis && yAxis && dimension.id === yDimension.id
            ? Object.freeze({ type: 'linear', origin: yAxis.origin, step: yAxis.step })
            : coordinateValues === undefined
              ? Object.freeze({ type: 'index' })
              : Object.freeze({ type: 'lookup', values: coordinateValues })
      scientificAxes.push(
        axisOf({ id: dimension.name, length: dimension.length }, role, coordinate, coordinates),
      )
      if (role !== 'x' && role !== 'y') axisKinds[dimension.name] = geoAxisKind(role)
      if (coordinate !== undefined) {
        axisMetadata[dimension.name] = normalizeScientificMetadataObject({
          coordinateVariable: coordinate.name,
          attributes: attributeMetadata(coordinate.attributes),
        })
        const calendar = calendarDiagnostic(coordinate)
        if (calendar !== undefined) diagnostics.push(calendar)
      }
    }
    const range = validRange(variable)
    const noData = noDataValue(variable)
    const unit = netCdfAttributeString(variable.attributes, 'units')
    const scale = scalarAttribute(variable.attributes, 'scale_factor')
    const offset = scalarAttribute(variable.attributes, 'add_offset')
    const scientific = datasetOf(
      variable,
      variable.sampleType,
      scientificAxes,
      { kind: 'ordered-axis-pairs', pairs: [[xDimension.name, yDimension.name]] },
      grid && { 'purejsimage:curvilinear': grid },
    )
    if (!xAxis || !yAxis || !xCoordinate || !yCoordinate) {
      pixelArrays.push({ id: variable.name, name: variable.name, dataset: scientific })
      continue
    }
    const mappingName = netCdfAttributeString(variable.attributes, 'grid_mapping')
    const mappingVariable = mappingName === undefined ? undefined : byName.get(mappingName)
    const reference = spatialReference(xCoordinate, yCoordinate, mappingVariable, xAxis, yAxis)
    diagnostics.unshift(...reference.diagnostics)
    identifyScientificDataset(
      scientific,
      await createScientificDatasetIdentity({
        reader: geoNetCdfReaderDescriptor,
        datasetId: variable.name,
        resources: [context.primary],
      }),
    )
    const standardName = netCdfAttributeString(variable.attributes, 'standard_name')
    const band: GeoBandDescriptor = Object.freeze({
      sourceComponentIndex: 0,
      name:
        netCdfAttributeString(variable.attributes, 'long_name') ??
        netCdfAttributeString(variable.attributes, 'standard_name') ??
        variable.name,
      ...(standardName === undefined ? {} : { commonName: standardName }),
      ...(unit === undefined ? {} : { unit }),
      ...(scale === undefined ? {} : { scale }),
      ...(offset === undefined ? {} : { offset }),
      ...(noData === undefined ? {} : { noData }),
      ...(range === undefined ? {} : { validRange: range }),
      colorInterpretation: /height|elevation|altitude/u.test(variable.name.toLowerCase())
        ? 'elevation'
        : 'undefined',
      dataType: variable.sampleType,
      categorical: false,
    })
    const dataset = createGeoDatasetFromScientific(scientific, {
      id: variable.name,
      title: netCdfAttributeString(variable.attributes, 'long_name') ?? variable.name,
      xAxisId: xDimension.name,
      yAxisId: yDimension.name,
      pixelToWorld: reference.pixelToWorld,
      pixelRegistration: 'pixel-is-point',
      spatialReference: reference.reference,
      ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
      bands: [band],
      axisKinds,
      axisMetadata,
      sourceFormat: {
        id: 'netcdf-classic-cf',
        name: `NetCDF CDF-${file.version} with CF metadata`,
      },
      formatEvidence: normalizeScientificMetadataObject({
        variable: variableMetadata(variable),
        xCoordinate: variableMetadata(xCoordinate),
        yCoordinate: variableMetadata(yCoordinate),
        ...(mappingVariable === undefined
          ? {}
          : { gridMapping: variableMetadata(mappingVariable) }),
        coordinateTolerance: {
          relative: readerLimits.coordinateRelativeTolerance,
          absolute: readerLimits.coordinateAbsoluteTolerance,
        },
      }),
      diagnostics,
      storage: {
        organization: variable.record ? 'stripped' : 'contiguous',
        byteOrder: 'big-endian',
        metadata: {
          record: variable.record,
          dataOffset: variable.dataOffset,
          declaredSize: variable.declaredSize,
        },
      },
    })
    entries.push(Object.freeze({ id: variable.name, dataset }))
    records.push(
      Object.freeze({
        variable: variable.name,
        status: 'dataset',
        reason: 'regular one-dimensional CF X/Y coordinates',
        diagnostics: dataset.descriptor.diagnostics,
      }),
    )
  }
  // Last the vectors that no axis carries. Data comes first, because it can use a coordinate vector.
  const vectors = file.variables.filter((v) => v.dimensions.length === 1 && v.elementCount > 0)
  for (const variable of vectors)
    if (!coordinateVariables.includes(variable) && !axisCoordinates.has(variable))
      await readByIndex(variable)
  for (const variable of coordinateVariables)
    if (variable.elementCount > 0 && !axisCoordinates.has(variable)) await readByIndex(variable)
  const metadata = normalizeScientificMetadataObject({
    container: `CDF-${file.version}`,
    numRecords: file.numRecords,
    headerByteLength: file.headerByteLength,
    metadataBytesRead: file.metadataBytesRead,
    dimensions: file.dimensions.map(({ id, name, length, unlimited }) => ({
      id,
      name,
      length,
      unlimited,
    })),
    globalAttributes: attributeMetadata(file.globalAttributes),
    variables: file.variables.map(variableMetadata),
    candidates: records,
    exclusions: {
      netcdf4Hdf5: 'unsupported',
      irregularRectilinear: 'coordinate-lookup-required',
      curvilinear: 'no-affine-grid',
    },
  })
  if (
    !entries.length &&
    !pixelArrays.length &&
    records.every(({ status }) => status === 'not-raster')
  ) {
    throw unsupportedFormat('NetCDF holds no numeric array')
  }
  return Object.freeze({
    reader: Object.freeze({
      id: geoNetCdfReaderDescriptor.id,
      version: geoNetCdfReaderDescriptor.version,
    }),
    format: geoNetCdfReaderDescriptor.format,
    metadata,
    ...(pixelArrays.length
      ? { pixelSpace: await arrayDocument(context, geoNetCdfReaderDescriptor, pixelArrays) }
      : {}),
    datasets: Object.freeze(
      entries.map(({ id, dataset }) =>
        Object.freeze({
          id,
          ...(dataset.descriptor.title === undefined ? {} : { name: dataset.descriptor.title }),
          descriptor: dataset.descriptor,
          diagnostics: dataset.descriptor.diagnostics,
        }),
      ),
    ),
    async openDataset(id: string, openOptions?: Readonly<AbortOptions>) {
      throwIfAborted(openOptions?.signal ?? context.signal)
      const entry = entries.find((candidate) => candidate.id === id)
      if (entry === undefined) throw invalidInput(`Unknown NetCDF Geo dataset ${id}`)
      return entry.dataset
    },
  })
}

export const createGeoNetCdfReader = (
  options: Readonly<GeoNetCdfReaderLimits> = {},
): GeoRasterReader =>
  Object.freeze({
    descriptor: geoNetCdfReaderDescriptor,
    guide: { names: true },
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const magic = await context.primary.source.read(0, Math.min(4, context.primary.source.size), {
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      })
      if (magic[0] !== 0x43 || magic[1] !== 0x44 || magic[2] !== 0x46) {
        return Object.freeze({ confidence: 0, reason: 'NetCDF CDF magic is absent' })
      }
      return magic[3] === 1 || magic[3] === 2 || magic[3] === 5
        ? Object.freeze({ confidence: 1, reason: `NetCDF CDF-${magic[3]} classic container` })
        : Object.freeze({ confidence: 0, reason: 'NetCDF classic version is unsupported' })
    },
    open(context: Readonly<ScientificOpenContext>) {
      return createReaderDocument(context, options)
    },
  })

export const geoNetCdfReader: GeoRasterReader = createGeoNetCdfReader()
