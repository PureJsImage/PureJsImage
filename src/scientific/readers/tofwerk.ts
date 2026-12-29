import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { decoderFor, throwMissing } from '../../host-globals.ts'
import type { ImageSource } from '../../source.ts'
import { normalizeScientificDatasetDescriptor, type ScientificAxisDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import {
  type Hdf5Attribute,
  hdf5FloatAttributeValue,
  hdf5IntegerAttributeValue,
} from '../formats/hdf5-attributes.ts'
import { recordSpectralChunkGrid } from '../formats/hdf5-chunk-cache.ts'
import { type Hdf5File, openHdf5File, rejectMissingChunk } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset } from '../formats/hdf5-raster.ts'
import { attributeMap, openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'

export const tofwerkReaderDescriptor = Object.freeze({
  id: 'purejsimage/tofwerk',
  version: '1.1.0',
  format: 'Tofwerk fibTOF',
  extensions: Object.freeze(['h5', 'hdf5']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'single',
    axes: 'ranked',
    nativePrecision: true,
    rangeReads: true,
  }),
})

const path = '/PeakData/PeakData'
const tablePath = '/PeakData/PeakTable'
const rowBytes = 76
const maxPeaks = 1024

function matchesHeader(prefix: Uint8Array) {
  const banner = decoderFor().decode(prefix.subarray(0, 512))
  return banner.includes('Tofwerk AG') && banner.includes('HDF5 data file')
}

// A TofDAQ user block is common to other instruments. Inspect the actual links.
async function hasFibGroups(file: Hdf5File, options: AbortOptions) {
  const links = await file.list('/', options)
  return ['FIBImages', 'FIBParams', 'FullSpectra', 'PeakData'].every((name) =>
    links.some((l) => l.kind === 'hard' && l.name === name),
  )
}

async function hasUserBlock(context: Readonly<ScientificOpenContext>) {
  const { source } = context.primary
  return (
    source.size >= 520 &&
    matchesHeader(await source.read(0, 512, context)) &&
    (await probeHdf5Signature(source, { ...context, maxOffsets: 2 })) === 512
  )
}

async function probe(context: Readonly<ScientificOpenContext>) {
  const { source } = context.primary
  if (!(await hasUserBlock(context))) return { confidence: 0 }
  let remaining = 16384,
    reads = 0
  const bounded: ImageSource = {
    size: source.size,
    read(offset, length, options) {
      if (++reads > 16 || length > remaining) throw limitExceeded('fibTOF metadata probe limit')
      remaining -= length
      return source.read(offset, length, options)
    },
  }
  try {
    const file = await openHdf5File(bounded, {
      knownSignatureOffset: 512,
      metadataCache: { pageBytes: 1024 },
      ...(context.signal ? { signal: context.signal } : {}),
    })
    try {
      return { confidence: (await hasFibGroups(file, context)) ? 0.98 : 0 }
    } finally {
      file.close()
    }
  } catch (error) {
    throwIfAborted(context.signal)
    throwMissing(error)
    if (error instanceof ImageError) return { confidence: 0 }
    throw error
  }
}

// TofDAQ stores some single numbers in rank-one attributes with one element.
function numeric(attr: Hdf5Attribute | undefined, name: string, kind: 'integer' | 'float') {
  if (
    !attr ||
    attr.datatype.kind !== kind ||
    attr.dataspace.elementCount !== 1 ||
    attr.dataspace.rank > 1
  )
    throw invalidInput(`Missing or invalid fibTOF ${name}`)
  const single: Hdf5Attribute = {
    ...attr,
    dataspace: {
      kind: 'scalar',
      rank: 0,
      version: attr.dataspace.version,
      dimensions: [],
      maximumDimensions: [],
      elementCount: 1,
    },
  }
  const v =
    kind === 'integer' ? Number(hdf5IntegerAttributeValue(single)) : hdf5FloatAttributeValue(single)
  if (!Number.isFinite(v) || v <= 0 || (kind === 'integer' && !Number.isSafeInteger(v)))
    throw invalidInput(`Invalid fibTOF ${name}`)
  return v
}

async function peakTable(file: Hdf5File, count: number, options: AbortOptions) {
  const table = await file.get(tablePath, options)
  if (table?.kind !== 'dataset') throw invalidInput('Missing fibTOF peak table')
  const { dataspace, datatype } = table.metadata
  if (dataspace.rank !== 1 || dataspace.elementCount !== count)
    throw invalidInput('fibTOF peak table length differs from the stored array')
  if (
    table.metadata.layout.kind === 'chunked' &&
    table.metadata.layout.chunkBytes > rowBytes * maxPeaks
  )
    throw limitExceeded('fibTOF peak table chunk exceeds 1024 records')
  const fields = ['label', 'mass', 'lower integration limit', 'upper integration limit']
  if (
    datatype.kind !== 'compound' ||
    datatype.byteLength !== rowBytes ||
    datatype.members.length !== fields.length ||
    !datatype.members.every(
      ({ name, offset, datatype: t }, i) =>
        name === fields[i] &&
        (i === 0
          ? offset === 0 &&
            t.kind === 'fixed-string' &&
            t.byteLength === 64 &&
            t.characterSet === 'ascii'
          : offset === 60 + i * 4 &&
            t.kind === 'float' &&
            t.format === 'binary32' &&
            t.byteOrder === 'little-endian'),
    )
  )
    throw unsupportedOperation('Expected the 76-byte fibTOF peak table record')
  const labelType = datatype.members[0]?.datatype
  if (labelType?.kind !== 'fixed-string' || labelType.padding === 'space-padded')
    throw unsupportedOperation('Expected a NUL-terminated or padded fibTOF label')
  const masses: number[] = [],
    lower: number[] = [],
    upper: number[] = []
  const decoder = decoderFor()
  for await (const block of file.readDataset(tablePath, { start: [0], shape: [count] }, options)) {
    if (block.start[0] !== masses.length || block.data.length !== rowBytes * (block.shape[0] ?? 0))
      throw invalidInput('Incomplete fibTOF peak table')
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let p = 0; p < data.byteLength; p += rowBytes) {
      const label = block.data.subarray(p, p + 64)
      const end = label.indexOf(0)
      if (
        decoder.decode(end < 0 ? label : label.subarray(0, end)) !== 'nominal' ||
        (labelType.padding === 'null-padded' &&
          end >= 0 &&
          label.subarray(end).some((b) => b !== 0))
      )
        throw unsupportedOperation('Only stored nominal fibTOF peaks are supported')
      const mass = data.getFloat32(p + 64, true),
        lo = data.getFloat32(p + 68, true),
        hi = data.getFloat32(p + 72, true)
      if (
        !Number.isFinite(lo) ||
        !Number.isFinite(hi) ||
        !(lo < mass && mass < hi && mass > (masses.at(-1) ?? 0))
      )
        throw invalidInput('Expected increasing fibTOF masses within finite integration limits')
      masses.push(mass)
      lower.push(lo)
      upper.push(hi)
    }
  }
  if (masses.length !== count) throw invalidInput('Incomplete fibTOF peak table')
  return { masses, lower, upper }
}

export const tofwerkReader: ScientificReader = Object.freeze({
  descriptor: tofwerkReaderDescriptor,
  matchesHeader,
  probe,
  async open(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    if (!(await hasUserBlock(context))) throw invalidInput('Expected a Tofwerk HDF5 user block')
    return openHdf5Document(context, tofwerkReaderDescriptor, async (file, options) => {
      if (!(await hasFibGroups(file, options)))
        throw invalidInput('Missing fibTOF instrument groups')
      const data = await file.get(path, options)
      if (!data)
        throw unsupportedOperation(
          'No stored fibTOF peaks. Raw EventList reconstruction is unsupported.',
        )
      if (data.kind !== 'dataset') throw invalidInput('Expected a fibTOF peak dataset')
      const { datatype, dataspace, layout } = data.metadata
      if (
        datatype.kind !== 'float' ||
        datatype.format !== 'binary32' ||
        datatype.byteOrder !== 'little-endian' ||
        dataspace.rank !== 4 ||
        layout.kind !== 'chunked' ||
        layout.chunkDimensions[0] !== 1 ||
        layout.chunkDimensions[3] !== 1
      )
        throw unsupportedOperation(
          'Expected chunked little-endian float32 fibTOF peaks by slice, Y, X and mass',
        )
      if (layout.chunkBytes > 16 * 1024 * 1024) throw limitExceeded('fibTOF chunk exceeds 16 MiB')
      const names = ['NbrWrites', 'NbrSegments', 'NbrBufs', 'NbrPeaks']
      const attrs = await attributeMap(file, '/', ['TofDAQ Version', ...names], options)
      const version = numeric(attrs.get('TofDAQ Version'), 'TofDAQ Version', 'float')
      for (const [i, name] of names.entries()) {
        if (numeric(attrs.get(name), name, 'integer') !== dataspace.dimensions[i])
          throw invalidInput(`fibTOF ${name} differs from the stored dimensions`)
      }
      const [depth, height, width, count] = dataspace.dimensions
      if (!width || !height || !depth || !count || height !== width)
        throw unsupportedOperation('Expected square fibTOF spatial scans')
      if (count > maxPeaks) throw limitExceeded('fibTOF peak count exceeds 1024')
      const field = await attributeMap(file, '/FIBParams', ['ViewField'], options)
      const viewFieldMm = numeric(field.get('ViewField'), 'ViewField', 'float')
      const { masses, lower, upper } = await peakTable(file, count, options)
      const resourceId = primary.id
      const spatial = (id: 'x' | 'y'): ScientificAxisDescriptor => ({
        id,
        length: width,
        kind: 'space',
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step: (viewFieldMm * 1000) / width },
        calibration: {
          kind: 'derived',
          resourceId,
          locator: '/FIBParams@ViewField',
          formula: 'ViewField (mm) × 1000 / scan width',
          note: 'Relative to the first sample center.',
        },
      })
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: [
          {
            id: 'depth',
            name: 'Sputter slice',
            kind: 'index',
            length: depth,
            coordinates: { type: 'index' },
          },
          spatial('y'),
          spatial('x'),
          {
            id: 'mass',
            name: 'Nominal m/z',
            kind: 'spectral',
            length: count,
            unit: 'Da',
            coordinates: { type: 'lookup', values: masses },
            calibration: { kind: 'embedded', resourceId, locator: `${tablePath} mass` },
          },
        ],
        sampleType: 'float32',
        components: [{ id: 'intensity', name: 'Stored peak intensity', kind: 'intensity' }],
        metadata: {
          tofwerk: {
            path,
            version,
            viewFieldMm,
            peakTable: tablePath,
            label: 'nominal',
            lower,
            upper,
          },
        },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: {
            kind: 'ordered-axis-pairs',
            pairs: [
              ['x', 'y'],
              ['mass', 'depth'],
            ],
          },
          seriesReads: { kind: 'any-axis' },
        },
      })
      // A fill value cannot establish that a peak intensity was measured.
      rejectMissingChunk.set(data.metadata, (start) => {
        throw unsupportedOperation(`fibTOF ${path} has no stored chunk at [${start.join(', ')}]`)
      })
      recordSpectralChunkGrid(descriptor, data, context.hdf5ChunkCacheBytes)
      const dataset = new Hdf5ScientificDataset(
        file,
        [path],
        datatype,
        descriptor,
        64 * 1024 * 1024,
      )
      return [{ id: 'peaks', name: 'Stored nominal peaks', dataset }]
    })
  },
})
