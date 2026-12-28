import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { throwMissing } from '../../host-globals.ts'
import { defaultFill } from '../../netcdf/samples.ts'
import { storedUnit } from '../../netcdf/stored-unit.ts'
import type { RasterSampleType } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificMetadataObject,
  type ScientificMetadataValue,
} from '../dataset.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
  ScientificResource,
} from '../reader.ts'
import { arrayDocument, leftOutNote, resourceHasHint } from '../readers/shared.ts'
import { readRasterBigIntSample, readRasterSample } from '../samples.ts'
import { storedMissing } from '../scalar-no-data.ts'
import { probeHdf5Signature } from './hdf5.ts'
import { hdf5StringAttributeValue } from './hdf5-attributes.ts'
import { integerMarkers, packingFor, scalar, text } from './hdf5-cf.ts'
import { openHdf5FileWithCache } from './hdf5-chunk-cache.ts'
import type { Hdf5DatasetObject, Hdf5File } from './hdf5-file.ts'
import {
  Hdf5ScientificDataset,
  hdf5SampleType,
  packedHdf5Samples,
  storedNumber,
} from './hdf5-raster.ts'

// The library notes in the HDF5 creation properties that it filled the array before the first write.
function unwrittenMarker({ metadata }: Hdf5DatasetObject, sampleType: RasterSampleType) {
  const { fillValue, datatype } = metadata
  const marker =
    sampleType === 'int64'
      ? -9223372036854775806n
      : sampleType === 'uint64'
        ? 18446744073709551614n
        : defaultFill[sampleType]
  if (
    marker === undefined ||
    !fillValue.value ||
    fillValue.status !== 'defined' ||
    fillValue.writeTime === 'never' ||
    (datatype.kind !== 'integer' && datatype.kind !== 'float') ||
    hdf5SampleType(datatype) !== sampleType
  )
    return
  const bytes = fillValue.value.slice()
  if (datatype.byteOrder === 'little-endian') bytes.reverse()
  const view = new DataView(bytes.buffer)
  const value =
    sampleType === 'int64' || sampleType === 'uint64'
      ? readRasterBigIntSample(view, 0, sampleType)
      : readRasterSample(bytes, view, 0, sampleType)
  return value === marker ? marker : undefined
}

type Container = 'hdf5' | 'ims' | 'nexus' | 'netcdf4'

export interface Level {
  readonly object: Hdf5DatasetObject
  readonly shape: readonly number[]
}

export const imageDataset = (
  file: Hdf5File,
  id: string,
  levels: readonly Level[],
  metadata: ScientificMetadataObject = {},
  volume = false,
  meaning: ReturnType<typeof storedUnit> = {},
  missing: ReturnType<typeof storedMissing> | ReturnType<typeof integerMarkers> = {},
  place?: (length: number, index: number) => Partial<ScientificAxisDescriptor> | undefined,
) => {
  const base = levels[0]
  if (!base) throw invalidInput('Missing HDF5 base level')
  const datatype = base.object.metadata.datatype
  const packed = packedHdf5Samples(datatype)
  const primitive = packed?.first ?? storedNumber(datatype)
  const type = hdf5SampleType(primitive)
  const axes = base.shape.map((length, index) => ({
    id: volume ? (['z', 'y', 'x'][index] ?? '') : `axis${index}`,
    kind: volume ? ('space' as const) : ('index' as const),
    length,
    coordinates: { type: 'index' as const },
    ...place?.(length, index),
  }))
  const paths = levels.map(({ object }) => object.path)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: type,
    ...missing,
    components: packed?.components ?? [{ id: 'value', kind: 'scalar', ...meaning }],
    metadata: { hdf5: { paths, shape: base.shape, ...metadata } },
    levels: levels.map(({ object, shape }, level) => {
      const dt = object.metadata.datatype
      const dtPrimitive = packedHdf5Samples(dt)?.first ?? storedNumber(dt)
      if (
        hdf5SampleType(dtPrimitive) !== type ||
        !('byteOrder' in dtPrimitive) ||
        !('byteOrder' in primitive) ||
        primitive.byteOrder !== dtPrimitive.byteOrder ||
        dt.byteLength !== datatype.byteLength ||
        shape.length !== axes.length ||
        (level > 0 && shape.some((n, i) => n > (levels[level - 1]?.shape[i] ?? 0)))
      )
        throw invalidInput('Inconsistent HDF5 pyramid levels')
      return {
        level,
        axisLengths: axes.map(({ id }, i) => ({ axisId: id, length: shape[i] ?? 0 })),
      }
    }),
    capabilities: {
      regionReads: axes.length >= 2,
      resolutionLevels: levels.length > 1,
      planeReads: axes.length >= 2 ? { kind: 'any-axis-pair' } : { kind: 'none' },
      seriesReads: { kind: 'axes', axes: axes.map((a) => a.id) },
    },
  })
  return {
    id,
    name: id,
    dataset: new Hdf5ScientificDataset(file, paths, datatype, descriptor, 268435456),
  }
}

const childPath = (parent: string, child: string) =>
  parent === '/' ? `/${child}` : `${parent}/${child}`
export const attributeMap = async (
  file: Hdf5File,
  path: string,
  names: string[],
  options: AbortOptions,
) => new Map((await file.attributes(path, names, options))?.map((a) => [a.name, a]))

export const hdf5NumericArrays = async (
  file: Hdf5File,
  kind: Container,
  options: AbortOptions,
  describe = true,
  /** Takes the path of each array that cannot be read, with the reason, in place of an error. */
  leftOut?: string[],
) => {
  const entries: ReturnType<typeof imageDataset>[] = []
  const seen = new Set<bigint>()
  const stack = ['/']
  let visited = 0
  const visit = async (path: string) => {
    const object = await file.get(path, options)
    if (!object) throw invalidInput(`Missing HDF5 object ${path}`)
    if (object.kind === 'group') {
      if (seen.has(object.address)) return
      seen.add(object.address)
      if (kind === 'nexus') {
        const attrs = await attributeMap(file, path, ['NX_class', 'signal', 'axes'], options)
        const cls = attrs.get('NX_class')
        const axes = attrs.get('axes')
        if (!cls && !attrs.has('signal') && axes) {
          // Older producers stored a data array with comma-separated axes
          // and no NX_class. Only admit a complete, unambiguous axis list.
          const labels = hdf5StringAttributeValue(axes)
            .split(',')
            .map((s) => s.trim())
          const data = await file.get(childPath(path, 'data'), options)
          if (
            data?.kind === 'dataset' &&
            labels.length === data.metadata.dataspace.rank &&
            labels.some((s) => s !== '.') &&
            labels.every((s) => s === '.' || /^[a-zA-Z_][\w-]*$/u.test(s))
          ) {
            const shape = data.metadata.dataspace.dimensions
            for (const [i, label] of labels.entries()) {
              if (label === '.') continue
              const coord = await file.get(childPath(path, label), options)
              if (
                coord?.kind !== 'dataset' ||
                coord.metadata.dataspace.rank !== 1 ||
                coord.metadata.dataspace.dimensions[0] !== shape[i]
              )
                throw invalidInput('Invalid legacy NeXus axis')
            }
            entries.push(
              imageDataset(file, path, [{ object: data, shape }], { signal: 'data', axes: labels }),
            )
            return
          }
        }
        if (cls && hdf5StringAttributeValue(cls) === 'NXdata') {
          const signal = attrs.get('signal')
          if (!signal) throw unsupportedOperation('NXdata requires a named signal')
          const name = hdf5StringAttributeValue(signal)
          if (!name || name.includes('/') || name === '.' || name === '..')
            throw invalidInput('Invalid NXdata signal name')
          const data = await file.get(childPath(path, name), options)
          if (data?.kind !== 'dataset') throw invalidInput('Missing NXdata signal array')
          entries.push(
            imageDataset(
              file,
              path,
              [{ object: data, shape: data.metadata.dataspace.dimensions }],
              { signal: name },
            ),
          )
          return
        }
      }
      const children = await file.list(path, options)
      visited += children.length
      if (visited > 16384) throw limitExceeded('HDF5 enumeration exceeds 16384 links')
      for (const child of children) {
        const next = childPath(path, child.name)
        if (child.kind === 'external') leftOut?.push(`${next} (in the file ${child.filename})`)
        if (child.kind !== 'hard') continue
        if (next.length > 4096) throw limitExceeded('HDF5 path exceeds 4096 characters')
        stack.push(next)
      }
      return
    }
    if (object.kind !== 'dataset' || kind === 'nexus') return
    const { datatype: stored, dataspace } = object.metadata
    const datatype = storedNumber(stored)
    if (
      (datatype.kind === 'float' ||
        datatype.kind === 'integer' ||
        (kind === 'hdf5' && packedHdf5Samples(datatype) !== undefined)) &&
      dataspace.rank > 0 &&
      dataspace.elementCount > 0
    ) {
      const metadata: Record<string, ScientificMetadataValue> = {}
      if (stored.kind === 'enum' && stored.members.length <= 256)
        metadata.names = Object.fromEntries(
          stored.members.map(({ name, value }) => [`${value}`, name]),
        )
      let fill: number | undefined
      let wide: ReturnType<typeof integerMarkers> | undefined
      if (kind === 'netcdf4') {
        const attrs = await attributeMap(
          file,
          path,
          ['NAME', 'units', 'long_name', '_FillValue', 'missing_value', '_Unsigned'],
          options,
        )
        const type = hdf5SampleType(datatype)
        const implicit =
          !attrs.has('_FillValue') && text(attrs, '_Unsigned')?.toLowerCase() !== 'true'
            ? unwrittenMarker(object, type)
            : undefined
        if (type === 'int64' || type === 'uint64')
          wide = integerMarkers(attrs, type, typeof implicit === 'bigint' ? implicit : undefined)
        else if (typeof implicit === 'number') fill = implicit
        const name = attrs.get('NAME')
        if (
          name &&
          hdf5StringAttributeValue(name).startsWith(
            'This is a netCDF dimension but not a netCDF variable',
          )
        )
          return
        for (const key of ['units', 'long_name']) {
          const attr = attrs.get(key)
          if (attr) metadata[key] = hdf5StringAttributeValue(attr)
        }
      }
      let meaning = {}
      let missing = storedMissing(fill)
      if (
        describe &&
        (kind === 'hdf5' || kind === 'netcdf4') &&
        (datatype.kind === 'integer' || datatype.kind === 'float')
      ) {
        try {
          const attrs = await attributeMap(
            file,
            path,
            [
              'units',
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
          const type = hdf5SampleType(datatype)
          if (type === 'int64' || type === 'uint64') {
            wide ??= integerMarkers(attrs, type, undefined)
            meaning = storedUnit(
              text(attrs, 'units'),
              scalar(attrs, 'scale_factor'),
              scalar(attrs, 'add_offset'),
            )
          } else {
            const packing = packingFor(attrs, type, type)
            missing = storedMissing(
              fill ?? packing?.marker,
              packing?.mask,
              packing?.lower,
              packing?.upper,
            )
            meaning = storedUnit(text(attrs, 'units'), packing?.scale, packing?.offset)
          }
        } catch (error) {
          throwMissing(error)
          // Generic HDF5 arrays can use these names for unrelated attributes.
          if (
            !(error instanceof ImageError) ||
            !['INVALID_INPUT', 'UNSUPPORTED_OPERATION'].includes(error.code)
          )
            throw error
        }
      }
      entries.push(
        imageDataset(
          file,
          path,
          [{ object, shape: dataspace.dimensions }],
          metadata,
          false,
          meaning,
          wide ?? missing,
        ),
      )
    } else if (dataspace.rank && dataspace.elementCount) leftOut?.push(`${path} (${datatype.kind})`)
  }
  while (stack.length > 0) {
    throwIfAborted(options.signal)
    const path = stack.pop()
    if (!path) break
    try {
      await visit(path)
    } catch (error) {
      throwMissing(error)
      const known = error instanceof ImageError && error.code === 'UNSUPPORTED_OPERATION'
      if (!known || path === '/' || !leftOut) throw error
      leftOut.push(`${path} (${error.message})`)
    }
  }
  return entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export async function probeHdf5Container(
  context: Readonly<ScientificOpenContext>,
  kind: Container,
  { extensions, mediaTypes }: ScientificReaderDescriptor,
) {
  const hinted = resourceHasHint(context.primary, extensions, mediaTypes)
  if (kind !== 'hdf5' && !hinted) return { confidence: 0 }
  const signature = await probeHdf5Signature(context.primary.source, {
    maxOffsets: hinted ? 8 : 1,
    ...(context.signal ? { signal: context.signal } : {}),
  })
  return { confidence: signature === undefined ? 0 : kind === 'hdf5' ? 0.65 : 0.9 }
}

export const createHdf5ContainerReader = (
  kind: Container,
  format: string,
  extensions: string[],
  mediaTypes: string[],
  version = '1.0.0',
  enumerate: Parameters<typeof openHdf5Document>[2] = (file, options, leftOut) =>
    hdf5NumericArrays(file, kind, options, true, leftOut),
): ScientificReader => {
  const descriptor = Object.freeze({
    id: `purejsimage/${kind}`,
    version,
    format,
    extensions: Object.freeze(extensions),
    mediaTypes: Object.freeze(mediaTypes),
    capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
  })
  return Object.freeze({
    descriptor,
    guide: { names: true },
    probe(context: Readonly<ScientificOpenContext>) {
      return probeHdf5Container(context, kind, descriptor)
    },
    async open(context: Readonly<ScientificOpenContext>) {
      return openHdf5Document(context, descriptor, enumerate)
    },
  })
}

export const openHdf5Document = async (
  context: Readonly<ScientificOpenContext>,
  descriptor: ScientificReaderDescriptor,
  enumerate: (
    file: Hdf5File,
    options: AbortOptions,
    leftOut: string[],
  ) => Promise<readonly { id: string; name: string; dataset: ScientificDataset }[]>,
  resource: ScientificResource = context.primary,
): Promise<ScientificDocument> => {
  const leftOut: string[] = []
  const options = context.signal ? { signal: context.signal } : {}
  const file = await openHdf5FileWithCache(resource.source, {
    ...options,
    allowExternalLinkMetadata: true,
    ...(context.hdf5ChunkCacheBytes === undefined
      ? {}
      : { decodedChunkCacheBytes: context.hdf5ChunkCacheBytes }),
    ...(context.evidence ? { evidence: context.evidence } : {}),
  })
  try {
    const arrays = await enumerate(file, options, leftOut)
    const note = leftOutNote(leftOut)
    if (!arrays.length)
      throw unsupportedOperation(
        `No supported ${descriptor.format} numeric datasets${note && `. ${note}`}`,
      )
    const datasets =
      resource === context.primary
        ? arrays
        : arrays.map((array) => ({ ...array, resources: [context.primary, resource] }))
    const document = await arrayDocument(context, descriptor, datasets, { container: 'HDF5' }, () =>
      file.close(),
    )
    return note ? Object.freeze({ ...document, note }) : document
  } catch (error) {
    file.close()
    throw error
  }
}
