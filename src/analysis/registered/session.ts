import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { recordValue } from '../../scientific/dataset.ts'
import type {
  ScientificDatasetIdentity,
  ScientificDocument,
  ScientificReader,
  ScientificResource,
} from '../../scientific/reader.ts'
import { bcfReader } from '../../scientific/readers/bcf.ts'
import { createEdaxReader } from '../../scientific/readers/edax.ts'
import type { ImageSource } from '../../source.ts'
import { isEarlier } from '../measurements/graph.ts'
import { identifyResources } from '../measurements/identify.ts'
import { requireEqual } from '../measurements/replay.ts'
import { maxSubsetBytes, measurementJson } from '../measurements/request.ts'
import {
  type MeasurementLimits,
  ReadMeter,
  resolveMeasurementLimits,
} from '../measurements/source.ts'
import { coordinateFrame } from './frame.ts'
import { microscopeReaders, prepareRegistered, registrationPairId } from './plan.ts'
import { registeredProject } from './project.ts'
import { parseRegisteredRequest } from './request.ts'
import { executeRegisteredArrays } from './result.ts'

export interface RegisteredInput {
  readonly kind: 'edax' | 'bcf'
  readonly source: ImageSource
  /** If absent, select an internal BCF image. The image reader must expose a numeric XY plane. */
  readonly image?: { readonly source: ImageSource; readonly reader: ScientificReader }
  readonly spectrum?: ImageSource
  readonly imageParameters?: {
    readonly name: string
    readonly source: ImageSource
    readonly sha256?: string
  }
}
interface WithIdentityProgress extends AbortOptions {
  /** Cumulative bytes across this complete pass. Opening and saving each make one pass. */
  readonly onIdentityProgress?: (read: number, total: number) => void
}
export interface RegisteredOptions extends WithIdentityProgress {
  readonly limits?: MeasurementLimits
}
export interface RegisteredRunOptions extends WithIdentityProgress {
  readonly embedSubset?: boolean
  /** Repeat a saved result with the calculation that made it. Absent, the current one is used. */
  readonly implementation?: unknown
}

function imageInvalid(document: ScientificDocument, id: string) {
  const bcf = document.datasets.find((d) => d.id === id)?.descriptor.metadata?.bcf
  return !!bcf && typeof bcf === 'object' && 'valid' in bcf && bcf.valid === false
}
function summaries(doc: ScientificDocument) {
  return doc.datasets.map(({ id, descriptor }) => ({
    id,
    valid: !imageInvalid(doc, id),
    sampleType: descriptor.sampleType,
    components: descriptor.components.map((c) => c.kind),
    axes: descriptor.axes.map(({ id, length, coordinates, unit }) => ({
      id,
      length,
      unit: unit ?? null,
      coordinates: coordinates.type === 'linear' ? coordinates : { type: coordinates.type },
    })),
    levels: descriptor.levels.length,
  }))
}

/** Inspect and hash the exact selected inputs. No automatic sidecar or alignment inference. */
export async function openRegisteredMeasurement(
  input: RegisteredInput,
  openOptions: RegisteredOptions = {},
) {
  // Open the same handles that we hash even if the caller reuses its input object.
  const { kind, source, spectrum, image: imageInput, imageParameters: parameters } = input
  const image = imageInput && { ...imageInput }
  const imageParameters = parameters && { ...parameters }
  const options = { ...openOptions }
  if (kind !== 'edax' && kind !== 'bcf') throw invalidInput('Choose EDAX or BCF')
  if (kind === 'bcf' && (spectrum || imageParameters))
    throw invalidInput('Only EDAX accepts SPC and IPR companions')
  if (image && !microscopeReaders.includes(image.reader.descriptor.id))
    throw unsupportedOperation('Select a BMP, GSF, TIFF or Aperio SVS microscope image')
  const limits = resolveMeasurementLimits(options.limits)
  const resources: ScientificResource[] = [{ id: 'detector', source }]
  if (spectrum) resources.push({ id: 'spectrum', source: spectrum })
  if (imageParameters) resources.push({ id: 'parameters', source: imageParameters.source })
  if (image) resources.push({ id: 'image', source: image.source })
  const initial = await identifyResources(resources, limits, options)
  const meter = new ReadMeter(limits)
  const abort = options.signal ? { signal: options.signal } : {}
  const reader =
    kind === 'bcf'
      ? bcfReader
      : createEdaxReader({
          ...(spectrum ? { spectrum: { name: 'calibration.spc' } } : {}),
          ...(imageParameters
            ? {
                imageParameters: {
                  name: imageParameters.name,
                  ...(imageParameters.sha256 === undefined
                    ? {}
                    : { sha256: imageParameters.sha256 }),
                },
              }
            : {}),
        })
  const detector = await reader.open({
    ...abort,
    primary: { id: 'detector', source: meter.measure(source) },
    companions: {
      async resolve(r) {
        if (r.kind !== 'role') return
        if (r.role === 'spectrum' && spectrum)
          return { id: 'spectrum', source: meter.measure(spectrum) }
        if (r.role === 'image-parameters' && imageParameters)
          return { id: 'parameters', source: meter.measure(imageParameters.source) }
      },
    },
  })
  const microscope = image
    ? await image.reader
        .open({ ...abort, primary: { id: 'image', source: meter.measure(image.source) } })
        .catch(async (error) => {
          await detector.close?.()
          throw error
        })
    : kind === 'bcf'
      ? detector
      : null
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    try {
      if (microscope !== detector) await microscope?.close?.()
    } finally {
      await detector.close?.()
    }
  }
  try {
    const metadata = meter.snapshot()
    meter.beginExecution()
    const maps = detector.datasets.filter((d) => d.id === 'map' || d.id === 'map/0')
    const images =
      microscope?.datasets.filter((d) =>
        image
          ? d.descriptor.axes.length === 2 &&
            d.descriptor.axes.every((a) => a.id === 'x' || a.id === 'y')
          : d.id.startsWith('image/'),
      ) ?? []
    const resourceList = initial.identities
      .filter((r) => r.id !== 'image')
      .sort((a, b) => (a.id < b.id ? -1 : 1))
    function identity(doc: ScientificDocument, datasetId: string): ScientificDatasetIdentity {
      return Object.freeze({
        kind: 'scientific-dataset',
        reader: doc.reader,
        datasetId,
        resources: Object.freeze(
          doc === detector ? resourceList : initial.identities.filter((r) => r.id === 'image'),
        ),
      })
    }
    const pairs: {
      readonly pairId: string
      readonly imageDataset: string
      readonly detectorDataset: string
    }[] = []
    if (microscope)
      for (const im of images) {
        if (imageInvalid(microscope, im.id)) continue
        for (const map of maps) {
          const pairId = await registrationPairId(
            identity(microscope, im.id),
            identity(detector, map.id),
          )
          pairs.push(Object.freeze({ pairId, imageDataset: im.id, detectorDataset: map.id }))
        }
      }
    const bcf = detector.metadata.bcf
    const energy = maps[0]?.descriptor.axes.find((a) => a.id === 'energy')
    const inspection = Object.freeze({
      schemaVersion: 1,
      kind,
      resources: initial.identities,
      images: microscope
        ? summaries(microscope).filter((d) => images.some((i) => i.id === d.id))
        : [],
      detectors: summaries(detector).filter((d) => !d.id.startsWith('image/')),
      companions: { spectrum: !!spectrum, imageParameters: !!imageParameters },
      skippedMap: bcf && typeof bcf === 'object' && 'skippedMap' in bcf ? bcf.skippedMap : null,
      pairs: Object.freeze(pairs),
      status: !maps.length
        ? 'MISSING_SPATIAL_COUNTS'
        : !images.length
          ? 'MISSING_IMAGE'
          : !pairs.length
            ? 'INVALID_IMAGE'
            : 'MISSING_ALIGNMENT',
      requires: !maps.length
        ? 'Complete spatial counts'
        : !pairs.length
          ? 'A valid microscope plane'
          : 'Choose one pair and supply its own alignment',
      operations: {
        rawCounts: !!maps.length,
        energyWindows: !!energy?.unit,
        storedSpectrum: detector.datasets.some((d) => d.descriptor.axes.length === 1),
        registered: false,
      },
      costs: { metadata, identity: initial.observed },
      limits,
    })
    function usable() {
      if (closed) throw invalidInput('Closed registered measurement')
      throwIfAborted(options.signal)
    }
    async function select(
      imageDataset: string,
      detectorDataset: string,
      request: AbortOptions = {},
    ) {
      usable()
      throwIfAborted(request.signal)
      if (
        !microscope ||
        !pairs.some((p) => p.imageDataset === imageDataset && p.detectorDataset === detectorDataset)
      )
        throw unsupportedOperation(
          inspection.status === 'MISSING_ALIGNMENT'
            ? 'UNKNOWN_PAIR: select a valid image and spatial counts'
            : `${inspection.status}: ${inspection.requires}`,
        )
      const a = {
        dataset: await microscope.openDataset(imageDataset, request),
        identity: identity(microscope, imageDataset),
      }
      const b = {
        dataset: await detector.openDataset(detectorDataset, request),
        identity: identity(detector, detectorDataset),
      }
      const pairId = await registrationPairId(a.identity, b.identity)
      const base = {
        sourceId: pairId,
        datasetId: imageDataset,
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      } as const
      const binding = {
        ...base,
        sourceId: `${pairId}-detector`,
        datasetId: detectorDataset,
        seriesAxis: 'energy',
      }
      return {
        image: a,
        detector: b,
        from: coordinateFrame(a.dataset.descriptor, base),
        to: coordinateFrame(b.dataset.descriptor, binding),
        binding,
      }
    }
    async function prepare(value: unknown, request: AbortOptions, implementation?: unknown) {
      const parsed = parseRegisteredRequest(value)
      const selected = await select(parsed.imageDataset, parsed.detectorDataset, request)
      const earlier = implementation !== undefined && isEarlier(implementation)
      return prepareRegistered(selected.image, selected.detector, parsed, limits, earlier)
    }
    let busy = false
    /** Interactive numeric result only. Save via run() to recheck source identities and bind the project. */
    async function preview(value: unknown, request: RegisteredRunOptions = {}) {
      usable()
      if (busy) throw invalidInput('A registered run is already active')
      const { signal, embedSubset } = request
      const abort = signal ? { signal } : {}
      const embed = embedSubset === true
      busy = true
      try {
        const prepared = await prepare(value, abort)
        const { job } = prepared
        if (embed && job.costs.subsetBytes > maxSubsetBytes)
          throw limitExceeded('Combined numeric subset exceeds 16 MiB')
        meter.beginExecution()
        const { arrays, work } = await executeRegisteredArrays(prepared, embed, abort)
        usable()
        return { verified: false as const, job, arrays, work, execution: meter.snapshot() }
      } finally {
        busy = false
      }
    }
    async function run(value: unknown, runOptions: RegisteredRunOptions = {}) {
      usable()
      if (busy) throw invalidInput('A registered run is already active')
      const request = { ...runOptions }
      const abort = request.signal ? { signal: request.signal } : {}
      const embed = request.embedSubset === true
      busy = true
      try {
        const saved = recordValue(JSON.parse(measurementJson(value)), 'saved plan')
        const prepared = await prepare(saved.request, abort, request.implementation)
        const { job, counts } = prepared
        requireEqual(saved.image, job.image, 'Image identity, plane or calibration differs')
        requireEqual(
          saved.detector,
          job.detector,
          'Detector identity, companion or calibration differs',
        )
        requireEqual(
          saved.alignment,
          job.alignment,
          'Directed alignment or landmark diagnostics differ',
        )
        requireEqual(saved.patches, job.patches, 'Patch IDs or geometry differ from the plan')
        requireEqual(saved, job, 'Registered job differs from the selected acquisition or limits')
        if (embed && job.costs.subsetBytes > maxSubsetBytes)
          throw limitExceeded('Combined numeric subset exceeds 16 MiB')
        const project = await registeredProject(
          job.image.identity,
          job.detector.identity,
          prepared.image.descriptor,
          counts.region.roi,
          job,
        )
        meter.beginExecution()
        const { arrays, work } = await executeRegisteredArrays(prepared, embed, abort)
        const execution = meter.snapshot()
        const last = await identifyResources(resources, limits, request)
        requireEqual(
          initial.identities,
          last.identities,
          'Changed source or companion during measurement',
        )
        usable()
        return {
          job,
          project,
          arrays,
          observed: {
            metadata,
            execution,
            work,
            identity: initial.observed,
            secondIdentity: last.observed,
          },
        }
      } finally {
        busy = false
      }
    }
    return Object.freeze({
      inspection,
      select,
      detector,
      microscope,
      async plan(value: unknown, request: AbortOptions = {}) {
        return (await prepare(value, request)).job
      },
      preview,
      run,
      close,
    })
  } catch (error) {
    await close()
    throw error
  }
}
export type RegisteredSession = Awaited<ReturnType<typeof openRegisteredMeasurement>>
export type RegisteredResult = Awaited<ReturnType<RegisteredSession['run']>>
