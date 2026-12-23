import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { mainDatasetIndex } from '../scientific/names.ts'
import type { ScientificOpenContext } from '../scientific/reader.ts'
import {
  bindImageSourceSignal,
  type ImageInput,
  type ImageSource,
  withSourceSession,
} from '../source.ts'
import { nextStep } from './describe.ts'
import type { Discovery, Opened } from './discover.ts'
import { InspectionError } from './error.ts'
import { failure } from './failure.ts'
import type { Discover } from './formats.ts'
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

async function describe(opened: Opened, options: InspectionOptions, limits: Inspection['limits']) {
  const pdf = opened.kind === 'native' ? opened.pdf : undefined
  const selected = options.page !== undefined ? pdf?.report.pages[options.page - 1] : undefined
  if (options.page !== undefined) {
    if (!pdf) throw invalidInput('Use "page" only for PDF scans.')
    if (options.dataset !== undefined) throw invalidInput('Choose either "page" or "dataset".')
    if (!Number.isSafeInteger(options.page) || !selected)
      throw invalidInput(`Set "page" to a number from 1 through ${pdf.report.pageCount}.`)
  }
  const start = selected?.firstDataset ?? options.dataset ?? 0
  if (opened.kind === 'image') return describePictures(opened, start, pageSize, limits)
  const count = opened.document.datasets.length
  const end = selected ? start + selected.count : count
  if (!selected && start >= count && count > 0)
    throw invalidInput('Dataset index is outside the document')
  const { document } = opened
  const { describeDataset, orientedDescriptor } = await import('./describe-dataset.ts')
  const datasets: InspectedDataset[] = []
  for (let index = start; index < Math.min(end, start + pageSize); index++) {
    throwIfAborted(options.signal)
    const item = document.datasets[index]
    if (!item) throw invalidInput('Dataset is missing')
    if ('diagnostics' in item) {
      const geo = await document.openDataset(item.id, options)
      if (!('scientificDataset' in geo)) throw invalidInput('Expected a geo dataset')
      datasets.push(await describeDataset(geo.scientificDataset.descriptor, index, item.descriptor))
    } else {
      const opaque =
        document.reader.id === 'purejsimage/velox-emd' && /^[0-9a-f]{32}$/iu.test(item.id)
      const cameraRole =
        document.reader.id === 'purejsimage/flir' &&
        ['thermal', 'preview', 'visible'].includes(item.id)
      const orientation = opened.orientations?.get(item.id)
      datasets.push({
        ...(await describeDataset(
          orientation ? orientedDescriptor(item.descriptor, orientation) : item.descriptor,
          index,
        )),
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
      const issue =
        opened.kind === 'image' ? pictureIssue(pictureAt(opened, dataset), limits) : undefined
      const reports = await describe(opened, options, limits)
      const skipped = opened.kind === 'native' && opened.document.metadata.skippedSpectrumStreams
      const main =
        dataset !== undefined
          ? undefined
          : opened.kind === 'native'
            ? mainDatasetIndex(opened.document.datasets)
            : opened.metadata.pictures && !issue
              ? 0
              : undefined
      // Several main pictures leave the choice open. The example still skips a thumbnail.
      const first =
        reports.datasets.find(({ index, role }) =>
          main === undefined ? dataset === undefined && role === 'main' && !issue : index === main,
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
      const step: { next?: readonly string[]; message?: string } =
        first && !incomplete
          ? nextStep(first, reports.datasetCount, id, limits, reader, first.index === main)
          : {}
      if (opened.kind === 'native' && opened.pdf) {
        const { pageCount, pages } = opened.pdf.report
        const selected = options.page === undefined ? undefined : pages[options.page - 1]
        const scan = selected ?? pages.find((p) => p.scan && !p.unsupported)
        const hint = [
          `This PDF has ${pageCount} page${pageCount === 1 ? '' : 's'} and ${count} figure${count === 1 ? '' : 's'}.`,
        ]
        if (first) step.next = ['convert', 'INPUT', 'figure.png', '--dataset', String(first.index)]
        if (scan?.scan && !scan.unsupported) {
          hint.push(`For the scan on page ${scan.page}, set "page" to ${scan.page}.`)
          step.next = ['convert', 'INPUT', 'page.png', '--page', String(scan.page)]
        } else hint.push('Rendering a page needs a PDF program.')
        const broken = pages.filter(
          (p) => p.unsupported === 'damaged' || p.unsupported === 'complex',
        )
        if (broken[0])
          hint.push(
            `${broken.length === 1 ? `Page ${broken[0].page}` : `${broken.length} pages`} could not be read to the end. Figures can be missing.`,
          )
        if (first) hint.push(`For the first listed figure, set "dataset" to ${first.index}.`)
        step.message = hint.join(' ')
      }
      const notes = [
        ...(state.note ? [state.note] : []),
        ...(unwritten ? ['This store holds no chunks. Every sample has the fill value.'] : []),
        ...(step.message ? [step.message] : []),
        ...(opened.kind === 'native' && opened.document.reader.id === 'purejsimage/exr'
          ? [(await import('./exr-channels.ts')).exrChannels(opened.document.datasets)]
          : []),
        ...(opened.kind === 'image' && opened.metadata.note && dataset === undefined
          ? [opened.metadata.note]
          : []),
      ]
      inspection = {
        ...common(),
        ...reports,
        status: 'open',
        code: 'METADATA_OPEN',
        verified: 'metadata',
        reads: meter.snapshot(),
        ...(issue
          ? { message: issue, ...(step.next ? { next: step.next } : {}) }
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
        state.headerOnly &&
        (issue.code === 'MISSING_COMPANION' || issue.code === 'MULTIPLE_COMPANIONS')
      ) {
        try {
          const known = await state.headerOnly(context)
          partial = known.dataset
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
              message:
                'Supply exactly one same-folder payload with the header stem and no suffix, .bin, .raw, .img, .dat, .bsq, .bil or .bip.',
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
  const session = await withSourceSession(raw, () => prepare(input, raw, options, discover))
  return { ...session, raw }
}

export async function withInput<T>(
  input: ImageInput,
  options: InspectionOptions,
  execute: (session: Session) => Promise<T>,
  discover: Discover,
): Promise<T> {
  throwIfAborted(options.signal)
  const raw = await sourceFor(input, options.signal)
  return withSourceSession(raw, async () => {
    const session = await prepare(input, raw, options, discover)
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
  options: InspectionOptions,
  discover: Discover,
): Promise<Inspection> {
  try {
    return await withInput(input, options, async (session) => session.inspection, discover)
  } catch (error) {
    if (error instanceof InspectionError) return error.inspection
    throw error
  }
}
