import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { mainDatasetIndex, type ScientificOpenContext } from '../scientific/reader.ts'
import {
  bindImageSourceSignal,
  type ImageInput,
  type ImageSource,
  withSourceSession,
} from '../source.ts'
import {
  describeDataset,
  describeImage,
  nextStep,
  orientedDescriptor,
  unitField,
} from './describe.ts'
import { type Discovery, discover, failure, type Opened } from './discover.ts'
import { imageConstraint, inspectionLimits } from './limits.ts'
import {
  companionSet,
  discoverySource,
  meteredCompanions,
  relativeName,
  SessionMeter,
  sourceFor,
} from './source.ts'
import type { InspectedDataset, Inspection, InspectionOptions } from './types.ts'

export class InspectionError extends ImageError {
  readonly inspection: Inspection
  constructor(inspection: Inspection) {
    super(
      inspection.status === 'limit-exceeded'
        ? 'LIMIT_EXCEEDED'
        : inspection.status === 'unsupported'
          ? 'UNSUPPORTED_FORMAT'
          : 'INVALID_INPUT',
      inspection.message ?? 'Cannot open the selected input',
    )
    this.inspection = inspection
  }
}

const pageSize = 8

async function enviGrid(fields: unknown) {
  if (!fields || typeof fields !== 'object' || !('map info' in fields)) return
  const value = fields['map info']
  if (typeof value !== 'string') return
  const { parseMapInfo, coordinateType } = await import('../geo/envi-map.ts')
  try {
    const map = parseMapInfo(value)
    return {
      kind: coordinateType(map.projection),
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: map.pixelToWorld,
    }
  } catch (error) {
    // Keep the scientific image available even when its map cannot be interpreted.
    if (!(error instanceof ImageError)) throw error
  }
}

async function describe(opened: Opened, options: InspectionOptions, available: boolean) {
  const start = options.dataset ?? 0
  const count = opened.kind === 'native' ? opened.document.datasets.length : 1
  if (start >= count) throw invalidInput('Dataset index is outside the document')
  if (opened.kind === 'image')
    return {
      datasetCount: 1,
      ...describeImage(opened.metadata, available, opened.native?.components),
    }
  const { document } = opened
  const datasets: InspectedDataset[] = []
  for (let index = start; index < Math.min(count, start + pageSize); index++) {
    throwIfAborted(options.signal)
    const item = document.datasets[index]
    if (!item) throw invalidInput('Dataset is missing')
    if ('diagnostics' in item) {
      const geo = await document.openDataset(item.id, options)
      if (!('scientificDataset' in geo)) throw invalidInput('Expected a geo dataset')
      datasets.push(describeDataset(geo.scientificDataset.descriptor, index, item.descriptor))
    } else {
      const opaque =
        document.reader.id === 'purejsimage/velox-emd' && /^[0-9a-f]{32}$/iu.test(item.id)
      const grid =
        document.reader.id === 'purejsimage/envi'
          ? await enviGrid(document.metadata.fields)
          : undefined
      const cameraRole =
        document.reader.id === 'purejsimage/flir' &&
        ['thermal', 'preview', 'visible'].includes(item.id)
      const orientation = opened.orientations?.get(item.id)
      datasets.push({
        ...describeDataset(
          orientation ? orientedDescriptor(item.descriptor, orientation) : item.descriptor,
          index,
        ),
        ...(orientation ? { orientation } : {}),
        ...('role' in item && item.role ? { role: item.role } : {}),
        ...(grid ? { spatialReference: grid } : {}),
        ...(opaque || cameraRole ? { id: item.id } : {}),
      })
    }
  }
  return {
    datasetCount: count,
    datasets,
    ...(start + pageSize < count ? { nextDataset: start + pageSize } : {}),
  }
}

async function incompleteEnvi(context: ScientificOpenContext): Promise<InspectedDataset> {
  const { readEnviHeader, enviSampleType } = await import('../scientific/formats/envi.ts')
  const header = await readEnviHeader(context.primary.source, 4_194_304)
  const { samples, lines, bands, wavelength, wavelengthUnit } = header
  return {
    index: 0,
    width: samples,
    height: lines,
    channels: bands,
    sampleType: enviSampleType(header.dataType),
    axes: [
      { id: 'x', kind: 'space', length: samples, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: lines, coordinates: { type: 'index' } },
      {
        id: 'channel',
        kind: wavelength ? 'spectral' : 'channel',
        length: bands,
        ...unitField(wavelengthUnit),
        coordinates: wavelength
          ? { type: 'lookup', first: wavelength[0] ?? 0, last: wavelength.at(-1) ?? 0 }
          : { type: 'index' },
      },
    ],
    operations: [],
  }
}

export interface Session {
  opened: Opened
  inspection: Inspection
  meter: SessionMeter
}

async function prepare(
  input: ImageInput,
  raw: ImageSource,
  options: InspectionOptions,
): Promise<Session> {
  const limits = inspectionLimits(options.limits)
  const { signal, dataset, reader } = options
  throwIfAborted(signal)
  if (dataset !== undefined && (!Number.isSafeInteger(dataset) || dataset < 0))
    throw invalidInput('Use a zero-based index for "dataset"')
  if (
    reader !== undefined &&
    !/^(?:purejsimage\/)?(?:(?:geo|codecs)\/)?[a-z0-9-]{1,64}$/u.test(reader)
  )
    throw invalidInput('Set "reader" to a catalog reader ID')
  const inferred =
    input instanceof Blob && 'name' in input && typeof input.name === 'string'
      ? ('webkitRelativePath' in input &&
          typeof input.webkitRelativePath === 'string' &&
          input.webkitRelativePath) ||
        input.name
      : undefined
  const name = options.name ?? inferred
  const readerId = reader?.replace(/^(?:purejsimage\/)?/u, 'purejsimage/')
  const meter = new SessionMeter(limits)
  const resources = new Map([['primary', { role: 'primary', byteLength: raw.size }]])
  const state: Discovery = { candidates: [], limits }
  const common = () => {
    const selected = state.selected
    const format = selected?.format ?? state.recognized?.name
    return {
      schemaVersion: 1 as const,
      byteLength: raw.size,
      limits,
      resources: [...resources.values()].slice(0, 16),
      ...(resources.size > 16 ? { omittedResources: resources.size - 16 } : {}),
      ...(format ? { format } : {}),
      ...(selected ? { reader: { id: selected.id, version: selected.version } } : {}),
    }
  }
  let opened: Opened | undefined
  let inspection: Inspection
  let context: ScientificOpenContext | undefined
  let enviHeader = false
  try {
    try {
      const { header, shared } = await discoverySource(
        meter.measure(bindImageSourceSignal(raw, signal)),
        signal,
      )
      const prefix = new TextDecoder().decode(header.subarray(0, 32))
      enviHeader = /^\s*ENVI[\r\n]/u.test(prefix)
      const { names, resolver } = companionSet(options.companions)
      context = {
        primary: {
          id: 'primary',
          source: shared,
          ...(name !== undefined ? { name: relativeName(name) } : {}),
        },
        companions: meteredCompanions(resolver, meter, resources, signal),
        ...(readerId ? { readerId } : {}),
        ...(signal ? { signal } : {}),
        probeLimits: {
          maxReaders: 20,
          maxTotalBytes: 262144,
          maxTotalReads: 256,
          maxReadBytes: 16384,
        },
      }
      opened = await discover(context, header, names, state)
      const count = opened.kind === 'image' ? 1 : opened.document.datasets.length
      if (count === 0 || (dataset ?? 0) >= count) {
        throw new InspectionError({
          ...common(),
          status: 'partial',
          code: 'CHOOSE_DATASET',
          verified: 'metadata',
          datasetCount: count,
          datasets: [],
          reads: meter.snapshot(),
          message: count
            ? `This file has ${count} dataset${count === 1 ? '' : 's'}. Set "dataset" to an index from 0 through ${count - 1}.`
            : 'The reader opened this file and found no array of samples that it can read.',
        })
      }
      const issue =
        opened.kind === 'image'
          ? (opened.metadata.unsupportedPreview ?? imageConstraint(opened.metadata, limits))
          : undefined
      const reports = await describe(opened, options, !issue)
      const skipped = opened.kind === 'native' && opened.document.metadata.skippedSpectrumStreams
      const main =
        opened.kind === 'native' && dataset === undefined
          ? mainDatasetIndex(opened.document.datasets)
          : undefined
      // Several main pictures leave the choice open. The example still skips a thumbnail.
      const first =
        reports.datasets.find(({ index, role }) =>
          main === undefined ? dataset === undefined && role === 'main' : index === main,
        ) ??
        reports.datasets.find(({ operations }) => operations.includes('preview')) ??
        reports.datasets[0]
      const id = state.selected?.id ?? ''
      const content =
        storeReader.test(id) && /^\s*\{/u.test(prefix)
          ? await context.companions?.storeContent?.()
          : 'data'
      // An unwritten Zarr chunk has the declared fill value. N5 and Neuroglancer declare none.
      const unwritten = content === 'metadata-only' && id.endsWith('zarr')
      const incomplete = content !== 'data' && !unwritten
      const step: Pick<Inspection, 'next' | 'message'> =
        first && !incomplete
          ? nextStep(first, reports.datasetCount, id, limits, reader, first.index === main)
          : {}
      const notes = [
        ...(state.note ? [state.note] : []),
        ...(unwritten ? ['This store holds no chunks. Every sample has the fill value.'] : []),
        ...(step.message ? [step.message] : []),
      ]
      inspection = {
        ...common(),
        ...reports,
        status: 'open',
        code: 'METADATA_OPEN',
        verified: 'metadata',
        reads: meter.snapshot(),
        ...(issue
          ? { message: issue }
          : { ...step, ...(notes.length ? { message: notes.join(' ') } : {}) }),
        ...(Array.isArray(skipped) && skipped.length
          ? {
              status: 'partial',
              code: 'UNSUPPORTED_PROFILE',
              message: `The reader omitted ${skipped.length} unsupported spectrum streams.`,
            }
          : {}),
        ...(incomplete
          ? {
              status: 'partial',
              code: 'MISSING_COMPANION',
              message:
                'Only the metadata of this store was supplied. Select the folder that holds its chunks.',
            }
          : {}),
      }
    } catch (error) {
      throwIfAborted(signal)
      if (error instanceof InspectionError) throw error
      let issue = failure(error, state)
      let partial: InspectedDataset | undefined
      if (
        context &&
        enviHeader &&
        (issue.code === 'MISSING_COMPANION' || issue.code === 'MULTIPLE_COMPANIONS')
      ) {
        try {
          partial = await incompleteEnvi(context)
          state.selected = (
            await import('../scientific/readers/envi-descriptor.ts')
          ).enviReaderDescriptor
        } catch (problem) {
          throwIfAborted(signal)
          issue = failure(problem, state)
        }
      }
      let reads: Inspection['reads']
      try {
        reads = meter.snapshot()
      } catch (problem) {
        issue = failure(problem, state)
      }
      throw new InspectionError({
        ...common(),
        ...issue,
        verified: partial ? 'header' : state.recognized ? 'signature' : 'none',
        datasetCount: partial ? 1 : 0,
        datasets: partial ? [partial] : [],
        ...(reads ? { reads } : {}),
        ...(state.candidates.length ? { candidates: state.candidates.slice(0, 20) } : {}),
        ...(partial
          ? {
              required: ['same stem', 'same stem + .bin, .raw, .img or .dat'],
              message:
                'Supply exactly one same-folder payload with the header stem and no suffix, .bin, .raw, .img or .dat.',
            }
          : {}),
      })
    }
    throwIfAborted(signal)
    return { opened, inspection, meter }
  } catch (error) {
    if (opened?.kind === 'native') await opened.document.close?.()
    throw error
  }
}

// Arrays whose samples are in other files than their JSON metadata.
const storeReader = /^purejsimage\/(?:n5|neuroglancer|zspy|(?:geo\/geo|ome-|astro-)?zarr)$/u

export async function acquire(input: ImageInput, options: InspectionOptions) {
  throwIfAborted(options.signal)
  const raw = await sourceFor(input, options.signal)
  const session = await withSourceSession(raw, () => prepare(input, raw, options))
  return { ...session, raw }
}

export async function withInput<T>(
  input: ImageInput,
  options: InspectionOptions,
  execute: (session: Session) => Promise<T>,
): Promise<T> {
  throwIfAborted(options.signal)
  const raw = await sourceFor(input, options.signal)
  return withSourceSession(raw, async () => {
    const session = await prepare(input, raw, options)
    try {
      session.meter.beginExecution()
      const value = await execute(session)
      throwIfAborted(options.signal)
      session.meter.snapshot()
      return value
    } finally {
      if (session.opened.kind === 'native') await session.opened.document.close?.()
    }
  })
}

/** Inspect headers and dataset descriptions. This does not verify every pixel. */
export async function inspect(
  input: ImageInput,
  options: InspectionOptions = {},
): Promise<Inspection> {
  try {
    return await withInput(input, options, async (session) => session.inspection)
  } catch (error) {
    if (error instanceof InspectionError) return error.inspection
    throw error
  }
}
