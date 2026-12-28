import { type AbortOptions, combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { decoderFor, hostClass, throwMissing } from '../../host-globals.ts'
import { readExactly } from '../../source.ts'
import {
  createZarrStore,
  normalizeZarrObjectPath,
  parseZarrNodeJson,
  readZarrJsonBytes,
  type ZarrArrayMetadata,
  type ZarrStoreLimits,
} from '../../zarr/core.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificDatasetDescriptor,
} from '../dataset.ts'
import { jsonPrefix } from '../formats/directory-array.ts'
import { createZarrPlaces } from '../formats/zarr-coordinates.ts'
import { listZarrArrays } from '../formats/zarr-group.ts'
import { createZarrRasterDataset } from '../formats/zarr-raster.ts'
import { zarrSampleType } from '../formats/zarr-values.ts'
import {
  imageReader,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'
import { arrayDocument, leftOutNote } from './shared.ts'

export const zarrReaderDescriptor = Object.freeze({
  id: 'purejsimage/zarr',
  version: '1.1.0',
  format: 'Zarr',
  extensions: Object.freeze(['zarr']),
  mediaTypes: Object.freeze(['application/x-zarr']),
  capabilities: Object.freeze({
    resources: 'directory-like',
    datasets: 'multiple',
    axes: 'ranked',
    zarr: '2-3',
  }),
})

export interface ZarrReaderOptions {
  /**
   * Select these arrays relative to a group. The default opens an array's own metadata. With
   * `listed` the reader also opens a group, and finds its arrays in the consolidated metadata or in
   * the folders of the store. It leaves out arrays that it cannot find or read, and counts them in
   * the document metadata.
   */
  readonly arrayPaths?: readonly string[] | 'listed'
  /**
   * Add the coordinates, units, fill marker and map position that xarray, CF and GeoZarr attributes
   * declare. The samples stay as stored. An axis whose coordinates cannot be used keeps its indices.
   */
  readonly coordinates?: boolean
}

const limits = Object.freeze({
  maxMetadataBytes: 1_048_576,
  maxDimensions: 16,
  maxChunkBytes: 67_108_864,
  maxDecodedChunkBytes: 67_108_864,
  maxOpenSources: 256,
  maxCachedChunkBytes: 16_777_216,
  maxStoreResolutions: 2048,
  maxRegionBytes: 8_388_608,
  rowsPerBlock: 32,
} satisfies ZarrStoreLimits & { maxRegionBytes: number; rowsPerBlock: number })

const describeArray = async (
  image: ZarrArrayMetadata,
  format: 2 | 3,
  place: ReturnType<typeof createZarrPlaces> | undefined,
) => {
  if (image.shape.includes(0))
    throw unsupportedOperation('Empty Zarr arrays have no readable samples')
  if (!image.shape.length)
    throw unsupportedOperation('A Zarr array without dimensions holds a single value')
  const used = new Set(image.dimensionNames)
  const axes = image.shape.map((length, i) => {
    // An array's storage order alone carries no axis semantics. Keep native
    // names and give anonymous dimensions collision-free index labels.
    let id = image.dimensionNames?.[i]
    if (id == null) {
      id = `dim${i}`
      while (used.has(id)) id = `_${id}`
      used.add(id)
    }
    return indexAxis(id, length)
  })
  const placed = await place?.(image, axes)
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: placed?.axes ?? axes,
    sampleType: placed ? zarrSampleType(image) : image.dataType,
    components: [placed?.component ?? { id: 'value', kind: 'scalar' }],
    ...(placed?.noDataValue === undefined ? {} : { noDataValue: placed.noDataValue }),
    ...(placed?.otherNoDataValues && { otherNoDataValues: placed.otherNoDataValues }),
    ...(placed?.validRange && { validRange: placed.validRange }),
    ...(placed?.spatialReference ? { spatialReference: placed.spatialReference } : {}),
    metadata: {
      zarrFormat: format,
      path: image.path,
      chunkShape: image.chunkShape,
      dimensionNames: image.dimensionNames ?? axes.map(() => null),
      attributes: image.attributes,
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: axes.length === 1 ? 'none' : 'any-axis-pair' },
      seriesReads: { kind: 'any-axis' },
    },
  })
}

const arrayFile = { 2: '.zarray', 3: 'zarr.json' } as const

const metadataRoot = async (context: ScientificOpenContext) => {
  const { name, source } = context.primary
  if (source.size > limits.maxMetadataBytes) throw limitExceeded('Zarr metadata exceeds 1 MiB')
  const node = parseZarrNodeJson(
    readZarrJsonBytes(await readExactly(source, 0, source.size, context)),
  )
  if (!node) throw invalidInput('Expected a Zarr v2 or v3 metadata object')
  const leaf = node.format === 3 ? 'zarr.json' : node.nodeType === 'array' ? '.zarray' : '.zgroup'
  // Even if the metadata was renamed, all objects belong to its parent
  // directory. Falling back to the store root could read an unrelated array.
  const supplied = name ? normalizeZarrObjectPath(name) : leaf
  const start = supplied.lastIndexOf('/') + 1
  const filename = supplied.slice(start)
  if (['.zarray', '.zgroup', 'zarr.json'].includes(filename) && filename !== leaf)
    throw invalidInput('Zarr metadata filename disagrees with its format')
  const prefix = supplied.endsWith('.zarr') ? `${supplied}/` : supplied.slice(0, start)
  const key = prefix + leaf
  return { ...node, key, leaf }
}

const openZarr = async (
  context: ScientificOpenContext,
  descriptor: ScientificReaderDescriptor,
  selected: readonly string[] | 'listed',
  coordinates: boolean,
) => {
  const { primary, companions, signal } = context
  throwIfAborted(signal)
  if (!companions) throw invalidInput('Zarr requires a directory of companion objects')
  const { key, leaf, format, nodeType } = await metadataRoot(context)
  const listed = selected === 'listed'
  if (nodeType === 'group' && !selected.length)
    throw unsupportedOperation(
      'Open a Zarr array directly or supply arrayPaths when opening a group',
    )
  if (nodeType === 'array' && !listed && selected.length)
    throw invalidInput('Zarr arrayPaths require a group root')
  const store = createZarrStore(
    {
      storeContent: async () => (await companions.storeContent?.()) ?? 'data',
      async resolve(relative, readSignal) {
        throwIfAborted(readSignal)
        if (relative === key) return primary
        const object = await companions.resolve(
          { kind: 'relative-name', name: relative },
          readSignal ? { signal: readSignal } : {},
        )
        throwIfAborted(readSignal)
        return object
      },
    },
    key,
    limits,
    format,
  )
  try {
    const lifetime = new (hostClass('AbortController'))()
    const active = combineAbortSignals(lifetime.signal, signal)
    if (nodeType === 'group') await store.openGroup('', active)
    const listing =
      listed && nodeType === 'group' ? await listZarrArrays(store, companions, active) : undefined
    const paths = listing?.paths ?? (listed || !selected.length ? [''] : selected)
    const place = coordinates
      ? createZarrPlaces(store, primary.id, listing?.attributes ?? new Map(), active)
      : undefined
    const entries = []
    const omitted: string[] = []
    let missingArrays = 0
    let omittedArrays = 0
    for (const path of paths) {
      throwIfAborted(active)
      if (listing && !(await store.resolve(`${path}/${arrayFile[format]}`, active))) {
        omitted.push(`${path} (missing)`)
        missingArrays++
        continue
      }
      let image: ZarrArrayMetadata
      let described: NormalizedScientificDatasetDescriptor
      try {
        image = await store.openArray(path, active)
        described = await describeArray(image, format, place)
      } catch (error) {
        throwIfAborted(active)
        throwMissing(error)
        if (!listing || !(error instanceof ImageError) || error.code !== 'UNSUPPORTED_OPERATION')
          throw error
        omitted.push(`${path} (${error.message})`)
        omittedArrays++
        continue
      }
      const label = image.attributes.long_name
      const ids = format === 3 ? [leaf] : [leaf, '.zattrs']
      if (path) {
        if (format === 3) ids.push(`${path}/zarr.json`)
        else ids.push(`${path}/.zarray`, `${path}/.zattrs`)
      }
      entries.push({
        id: path || 'array',
        name: typeof label === 'string' && label.trim() ? label : path || 'Array',
        dataset: createZarrRasterDataset(store, image, described, active, limits),
        resources: await store.identityResources(ids, active),
      })
    }
    if (!entries.length) {
      if (missingArrays) throw invalidInput(`Zarr metadata ${paths[0]} is missing`)
      throw unsupportedOperation(
        'This Zarr group holds only text, true or false, empty or single values',
      )
    }
    const doc = await arrayDocument(context, descriptor, entries, {
      zarrFormat: format,
      nodeType,
      ...(missingArrays ? { missingArrays } : {}),
      ...(omittedArrays ? { omittedArrays } : {}),
    })
    throwIfAborted(active)
    const notes = [
      ...(missingArrays
        ? [`Arrays that the group lists but that were not found: ${missingArrays}.`]
        : []),
      ...(omittedArrays
        ? [
            `Arrays left out because they hold text, true or false, single values or nothing: ${omittedArrays}.`,
          ]
        : []),
    ]
    if (omitted.length) notes.push(leftOutNote(omitted))
    return Object.freeze({
      ...doc,
      ...(notes.length ? { note: notes.join(' ') } : {}),
      async openDataset(id: string, options?: Readonly<AbortOptions>) {
        throwIfAborted(active)
        return doc.openDataset(id, options)
      },
      close() {
        lifetime.abort(invalidInput('Zarr document is closed'))
        return store.close()
      },
    })
  } catch (error) {
    await store.close()
    throw error
  }
}

export const createZarrReader = (options: Readonly<ZarrReaderOptions> = {}): ScientificReader => {
  const { arrayPaths: paths = [], coordinates = false } = options
  const listed = paths === 'listed'
  if (!listed && !Array.isArray(paths)) throw invalidInput('Expected Zarr arrayPaths')
  if (typeof coordinates !== 'boolean') throw invalidInput('Zarr coordinates must be a boolean')
  if (!listed && paths.length > 64) throw limitExceeded('Select at most 64 Zarr arrays')
  const selected = listed ? paths : paths.map(normalizeZarrObjectPath)
  if (!listed && new Set(selected).size !== selected.length)
    throw invalidInput('Duplicate Zarr array path')
  // Caches key by the reader version, and coordinates change the axes and the missing values.
  const descriptor: ScientificReaderDescriptor = coordinates
    ? Object.freeze({
        ...zarrReaderDescriptor,
        version: `${zarrReaderDescriptor.version}+coordinates`,
        capabilities: Object.freeze({ ...zarrReaderDescriptor.capabilities, coordinates }),
      })
    : zarrReaderDescriptor
  const opensArrays = listed || !selected.length
  return Object.freeze({
    descriptor,
    matchesHeader: jsonPrefix,
    guide: { names: true },
    async probe(context: Readonly<ScientificOpenContext>) {
      const { source, name } = context.primary
      const length = Math.min(
        source.size,
        name?.endsWith('zarr.json') || name?.endsWith('.zarray') ? 16384 : 1024,
      )
      const bytes = await readExactly(source, 0, length, context)
      if (!jsonPrefix(bytes)) return { confidence: 0 }
      if (length < source.size) {
        const text = decoderFor().decode(bytes)
        if (/"node_type"\s*:\s*"group"/u.test(text) || /"consolidated_metadata"\s*:/u.test(text))
          return { confidence: listed ? 0.1 : 0 }
        const array =
          /"node_type"\s*:\s*"array"/u.test(text) ||
          (/"dtype"\s*:/u.test(text) && /"chunks"\s*:/u.test(text))
        return { confidence: array && opensArrays ? 0.65 : 0 }
      }
      const node = parseZarrNodeJson(readZarrJsonBytes(bytes))
      // Group metadata alone cannot distinguish OME, astronomy and generic
      // stores. Only a configured reader knows which child arrays to open.
      if (node?.nodeType === 'group')
        return { confidence: listed ? 0.1 : selected.length ? 0.5 : 0 }
      return { confidence: node?.nodeType === 'array' && opensArrays ? 0.9 : 0 }
    },
    open(context: Readonly<ScientificOpenContext>) {
      return openZarr(context, descriptor, selected, coordinates)
    },
  })
}

export const zarrReader: ScientificReader = Object.freeze({
  ...createZarrReader(),
  [imageReader]: () => createZarrReader({ arrayPaths: 'listed', coordinates: true }),
})
