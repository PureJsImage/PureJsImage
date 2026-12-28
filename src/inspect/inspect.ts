import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkHost, decoderFor } from '../host-globals.ts'
import type { ScientificOpenContext } from '../scientific/reader.ts'
import {
  bindImageSourceSignal,
  type ImageInput,
  type ImageSource,
  withSourceSession,
} from '../source.ts'
import type { Discovery, Opened } from './discover.ts'
import { InspectionError } from './error.ts'
import type { Discover } from './formats.ts'
import { pageMessage } from './geometry.ts'
import { inspectionLimits } from './limits.ts'
import { describePictures, pictureAt, pictureIssue } from './pictures.ts'
import {
  companionSet,
  discoverySource,
  type LocalCompanions,
  mainFileHint,
  meteredCompanions,
  relativeName,
  SessionMeter,
  sourceFor,
} from './source.ts'
import type { InspectedDataset, Inspection, InspectionOptions } from './types.ts'

export { InspectionError }

const pageSize = 8

/** A bad page choice says nothing about the condition of the file. */
class PageError extends ImageError {}

async function describe(opened: Opened, options: InspectionOptions, limits: Inspection['limits']) {
  const pdf = opened.kind === 'native' ? opened.pdf : undefined
  const selected = options.page !== undefined ? pdf?.report.pages[options.page - 1] : undefined
  const start = selected?.firstDataset ?? options.dataset ?? 0
  if (opened.kind === 'image') return describePictures(opened, start, pageSize, limits)
  const count = opened.document.datasets.length
  const end = selected ? start + selected.count : count
  if (!selected && start >= count && count > 0)
    throw invalidInput('Dataset index is outside the document')
  const { document } = opened
  const { describeDataset, orientedDescriptor } = await import('./describe-dataset.ts')
  const { oneLine } = await import('./failure.ts')
  const datasets: InspectedDataset[] = []
  for (let index = start; index < Math.min(end, start + pageSize); index++) {
    throwIfAborted(options.signal)
    const item = document.datasets[index]
    if (!item) throw invalidInput('Dataset is missing')
    const name = opened.guide?.names && item.name?.replace(/^\//u, '').slice(0, 120)
    const named = name ? { index, name: oneLine(name) } : undefined
    if ('diagnostics' in item) {
      const geo = await document.openDataset(item.id, options)
      if (!('scientificDataset' in geo)) throw invalidInput('Expected a geo dataset')
      datasets.push({
        ...named,
        ...(await describeDataset(geo.scientificDataset.descriptor, index, item.descriptor)),
      })
    } else {
      const opaque =
        document.reader.id === 'purejsimage/velox-emd' && /^[0-9a-f]{32}$/iu.test(item.id)
      const cameraRole =
        document.reader.id === 'purejsimage/flir' &&
        ['thermal', 'preview', 'visible'].includes(item.id)
      const orientation = opened.orientations?.get(item.id)
      datasets.push({
        ...named,
        ...(await describeDataset(
          orientation ? orientedDescriptor(item.descriptor, orientation) : item.descriptor,
          index,
        )),
        ...(opened.samplesArePicture ? { operations: ['preview', 'extract'] as const } : {}),
        ...(opened.pdf ? { pdf: opened.pdf.pictures[index] } : {}),
        ...(orientation ? { orientation } : {}),
        ...('role' in item && item.role ? { role: item.role } : {}),
        ...(opaque || cameraRole ? { id: item.id } : {}),
      })
    }
  }
  return {
    datasetCount: count,
    ...(opened.dng ? { dng: opened.dng } : {}),
    ...(opened.pdf
      ? {
          pdf: {
            ...opened.pdf.report,
            ...(selected ? { pages: [selected] } : {}),
            omittedDatasets: count - datasets.length,
          },
        }
      : {}),
    datasets,
    ...(start + pageSize < end ? { nextDataset: start + pageSize } : {}),
  }
}

export interface Session {
  source: ImageSource
  picture?: import('./discover.ts').Photo
  opened: Opened
  inspection: Inspection
  meter: SessionMeter
  /** The only dataset that holds an image, when the reader does not say so. Found on demand. */
  main?: number
}

async function prepare(
  input: ImageInput,
  raw: ImageSource,
  options: InspectionOptions,
  discover: Discover,
  advise: boolean,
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
  const blob = typeof Blob === 'function' && input instanceof Blob
  const inferred =
    blob && 'name' in input && typeof input.name === 'string'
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
  if (blob && !options.limits) state.blob = input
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
      const prefix = decoderFor().decode(header.subarray(0, 32))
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
      const { page } = options
      if (page !== undefined) {
        if (dataset !== undefined)
          throw new PageError('INVALID_INPUT', 'Choose either "page" or "dataset".')
        if (opened.kind !== 'native' || !opened.pdf)
          throw new PageError('INVALID_INPUT', pageMessage)
        const { pageCount } = opened.pdf.report
        if (!Number.isSafeInteger(page) || page < 1 || page > pageCount)
          throw new PageError(
            'INVALID_INPUT',
            `Set "page" to a number from 1 through ${pageCount}.`,
          )
      }
      const count =
        opened.kind === 'image'
          ? (opened.metadata.pictures?.count ?? 1)
          : opened.document.datasets.length
      if (
        (dataset ?? 0) >= count &&
        !(count === 0 && dataset === undefined && opened.kind === 'native' && opened.pdf)
      ) {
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
      const constraint =
        opened.kind === 'image' ? pictureIssue(pictureAt(opened, dataset), limits) : undefined
      const issue = constraint instanceof ImageError ? constraint.message : constraint
      const reports = await describe(opened, options, limits)
      const skipped = opened.kind === 'native' && opened.document.metadata.skippedSpectrumStreams
      const id = state.selected?.id ?? ''
      const content =
        storeReader.test(id) && /^\s*\{/u.test(prefix)
          ? await context.companions?.storeContent?.()
          : 'data'
      // An unwritten Zarr chunk has the declared fill value. N5 and Neuroglancer declare none.
      const unwritten = content === 'metadata-only' && id.endsWith('zarr')
      const incomplete = content !== 'data' && !unwritten
      // A program reads the only picture of a file without advice, so it need not load that code.
      const single =
        opened.kind === 'image' && !opened.metadata.pictures && (opened.metadata.frames ?? 1) === 1
      const advice =
        incomplete || (single && !advise)
          ? undefined
          : await state.suggest?.(
              opened,
              name === undefined ? options : { ...options, name },
              { ...reports, limits },
              issue,
            )
      const first = opened.kind === 'native' ? opened.document.datasets[0] : undefined
      const spectral =
        first && !('diagnostics' in first)
          ? (await import('../scientific/spectral-notes.ts')).spectralNote(first.descriptor)
          : undefined
      const message = [
        state.note,
        spectral,
        unwritten ? 'This store holds no chunks. Every sample has the fill value.' : undefined,
        advice?.message ?? issue,
        opened.kind === 'image' && dataset === undefined ? opened.metadata.note : undefined,
      ]
        .filter(Boolean)
        .join(' ')
      inspection = {
        ...common(),
        ...reports,
        ...(constraint instanceof ImageError && { details: constraint.details }),
        status: 'open',
        code: 'METADATA_OPEN',
        verified: 'metadata',
        reads: meter.snapshot(),
        ...(advice?.next ? { next: advice.next } : {}),
        ...(message ? { message } : {}),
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
      if (error instanceof InspectionError || error instanceof PageError) throw error
      // An image that opens does not need these texts.
      const { failure } = await import('./failure.ts')
      let issue = failure(error, state)
      let partialNote: string | undefined
      let partial: InspectedDataset | undefined
      if (
        context &&
        enviHeader &&
        state.headerOnly &&
        (issue.code === 'MISSING_COMPANION' || issue.code === 'MULTIPLE_COMPANIONS')
      ) {
        try {
          const known = await state.headerOnly(context)
          partial = known.dataset
          partialNote = known.note
          state.selected = known.reader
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
      const companions = options.companions
      let hint: string | undefined
      if (
        !reader &&
        companions &&
        'resolve' in companions &&
        (issue.code === 'UNKNOWN_FORMAT' || (partial && issue.code === 'MISSING_COMPANION'))
      ) {
        const local: LocalCompanions = companions
        hint = await local[mainFileHint]?.(!!partial)
        throwIfAborted(signal)
      }
      if (partial)
        hint = [
          hint ??
            'Supply exactly one same-folder payload with the header stem and no suffix, .bin, .raw, .img, .dat, .bsq, .bil or .bip.',
          partialNote,
        ]
          .filter(Boolean)
          .join(' ')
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
              required: ['same stem', 'same stem + .bin, .raw, .img, .dat, .bsq, .bil or .bip'],
            }
          : {}),
        ...(hint ? { message: hint } : {}),
      })
    }
    throwIfAborted(signal)
    return { opened, inspection, meter, source: context.primary.source }
  } catch (error) {
    if (opened?.kind === 'native') await opened.document.close?.()
    throw error
  }
}

// Arrays whose samples are in other files than their JSON metadata.
const storeReader = /^purejsimage\/(?:n5|neuroglancer|zspy|(?:geo\/geo|ome-|astro-)?zarr)$/u

export async function acquire(input: ImageInput, options: InspectionOptions, discover: Discover) {
  throwIfAborted(options.signal)
  const raw = await sourceFor(input, options.signal)
  const session = await withSourceSession(raw, () => prepare(input, raw, options, discover, true))
  return { ...session, raw }
}

export interface SessionInput {
  openSession(options: InspectionOptions): Promise<Session>
}

export async function withInput<T>(
  input: ImageInput | SessionInput,
  options: InspectionOptions,
  execute: (session: Session) => Promise<T>,
  discover: Discover,
  advise = false,
): Promise<T> {
  throwIfAborted(options.signal)
  async function run(session: Session) {
    try {
      session.meter.beginExecution()
      const value = await execute(session)
      throwIfAborted(options.signal)
      session.meter.snapshot()
      return value
    } catch (error) {
      checkHost(error)
      throw error
    } finally {
      if (session.opened.kind === 'native') await session.opened.document.close?.()
    }
  }
  if (input && typeof input === 'object' && 'openSession' in input)
    return run(await input.openSession(options))
  const raw = await sourceFor(input, options.signal)
  return withSourceSession(raw, async () =>
    run(await prepare(input, raw, options, discover, advise)),
  )
}
