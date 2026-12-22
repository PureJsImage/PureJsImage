import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  recordValue,
  type ScientificDataset,
  type ScientificSpatialReference,
} from '../../scientific/dataset.ts'
import type { ScientificDatasetIdentity } from '../../scientific/reader.ts'
import { jsonNoDataValue } from '../../scientific/scalar-no-data.ts'
import { hashCanonicalJson } from '../canonical-json.ts'
import { maxChannels, maxPixels, maxSubsetBytes, measurementJson } from '../measurements/request.ts'
import type { MeasurementLimits } from '../measurements/source.ts'
import { parseSemanticIdentity } from '../project.ts'
import { planRegisteredSpectrum } from './counts.ts'
import { fitRegistration } from './fit.ts'
import { coordinateFrame, registerFrames } from './frame.ts'
import { planPatches } from './patch-plan.ts'
import { parseRegisteredRequest } from './request.ts'
import { stitchWorkingBytes } from './stitch.ts'

export const microscopeReaders = [
  'purejsimage/bmp',
  'purejsimage/gsf',
  'purejsimage/tiff',
  'purejsimage/aperio-svs',
]

export interface BoundPlane {
  readonly dataset: ScientificDataset
  readonly identity: ScientificDatasetIdentity
}

export async function registrationPairId(
  image: ScientificDatasetIdentity,
  detector: ScientificDatasetIdentity,
) {
  return hashCanonicalJson('purejsimage.registered.pair.v1', { image, detector })
}

function spatial(reference: ScientificSpatialReference | undefined) {
  if (!reference) return {}
  const { crs, pixelInterpretation, pixelToModel, noData } = reference
  return {
    spatialReference: {
      crs,
      pixelInterpretation,
      ...(pixelToModel && { pixelToModel }),
      ...(noData && { noData }),
    },
  }
}

// Keep calibration and layout. Drop free-text microscopy metadata and channel names.
function describe(plane: BoundPlane) {
  const { axes, sampleType, components, levels, capabilities, noDataValue, spatialReference } =
    plane.dataset.descriptor
  const { otherNoDataValues, validRange } = plane.dataset.descriptor
  return {
    identity: plane.identity,
    descriptor: {
      schemaVersion: 1,
      axes: axes.map(({ name: _name, entries: _entries, ...axis }) => axis),
      sampleType,
      components: components.map(({ id, kind, unit }) => ({
        id,
        kind,
        ...(unit === undefined ? {} : { unit }),
      })),
      ...spatial(spatialReference),
      levels: levels.map(({ spatialReference: ref, ...level }) => ({ ...level, ...spatial(ref) })),
      capabilities,
      ...(noDataValue === undefined ? {} : { noDataValue: jsonNoDataValue(noDataValue) }),
      ...(otherNoDataValues ? { otherNoDataValues } : {}),
      ...(validRange ? { validRange } : {}),
    },
  }
}

export function recordedPlane(value: unknown): BoundPlane {
  const v = recordValue(value, 'recorded plane')
  const identity = parseSemanticIdentity(v.identity, '/identity')
  if (
    identity.kind !== 'scientific-dataset' ||
    identity.resources.some((r) => r.identity.kind !== 'content')
  )
    throw invalidInput('Expected content identities for every source and companion')
  const descriptor = normalizeScientificDatasetDescriptor(v.descriptor)
  return {
    identity,
    dataset: {
      descriptor,
      readPlane() {
        throw invalidInput('A descriptor has no original samples')
      },
    },
  }
}

export async function prepareRegistered(
  image: BoundPlane,
  detector: BoundPlane,
  raw: unknown,
  limits: Required<MeasurementLimits>,
) {
  const request = parseRegisteredRequest(raw)
  const { alignment, recipe, patches } = request
  if (
    image.identity.datasetId !== request.imageDataset ||
    detector.identity.datasetId !== request.detectorDataset
  )
    throw invalidInput('Wrong image or detector dataset')
  const reader = detector.identity.reader.id
  if (reader !== 'purejsimage/bcf' && reader !== 'purejsimage/edax')
    throw unsupportedOperation('Expected EDAX or Bruker spatial counts')
  const resources = detector.identity.resources
  if (
    resources[0]?.id !== 'detector' ||
    resources
      .slice(1)
      .some(({ id }) => reader !== 'purejsimage/edax' || (id !== 'parameters' && id !== 'spectrum'))
  )
    throw invalidInput('Inconsistent detector resources')
  if (image.identity.reader.id === 'purejsimage/bcf') {
    // An internal image and the map must refer to the same original BCF.
    if (
      reader !== 'purejsimage/bcf' ||
      detector.identity.reader.version !== image.identity.reader.version ||
      measurementJson(image.identity.resources) !== measurementJson(resources)
    )
      throw invalidInput('The internal BCF image and map must share a source')
  } else if (
    !microscopeReaders.includes(image.identity.reader.id) ||
    image.identity.resources.length !== 1 ||
    image.identity.resources[0]?.id !== 'image'
  )
    throw invalidInput('Inconsistent microscope source')
  const pairId = await registrationPairId(image.identity, detector.identity)
  if (pairId !== alignment.pairId)
    throw invalidInput(
      'PAIR_MISMATCH: source, plane or companion changed. Inspect the new pair and supply its own alignment.',
    )
  const binding = {
    sourceId: pairId,
    datasetId: request.imageDataset,
    displayAxes: ['x', 'y'],
    fixedIndices: [],
  } as const
  const target = {
    dataset: detector.dataset,
    binding: {
      ...binding,
      sourceId: `${pairId}-detector`,
      datasetId: request.detectorDataset,
      seriesAxis: 'energy',
    },
  }
  const from = coordinateFrame(image.dataset.descriptor, binding)
  const to = coordinateFrame(detector.dataset.descriptor, target.binding)
  const fit = alignment.kind === 'landmarks' ? fitRegistration(from, to, alignment) : null
  const registration =
    alignment.kind === 'supplied'
      ? registerFrames(from, to, alignment.matrix, {
          kind: 'supplied',
          reference: alignment.reference,
        })
      : fit?.registration
  if (!registration) throw invalidInput('Missing alignment')
  const { maxWorkingBytes } = limits
  const counts = planRegisteredSpectrum(target, registration, recipe, {
    maxWorkingBytes,
    maxCandidates: maxPixels,
  })
  if (counts.channels > maxChannels || counts.windows.length > 8)
    throw limitExceeded('Saved results support up to 4096 bins and 8 windows')
  const { region } = counts
  // Saved files use a compact bounding rectangle. Low-level plans can still represent empty intersections.
  if (!region.candidates) throw invalidInput('EMPTY_SELECTION: region outside detector')
  const mask = new Uint8Array(region.candidates)
  const packed = reader === 'purejsimage/bcf'
  const spectrumBytes = counts.channels * rasterSampleBytes(detector.dataset.descriptor.sampleType)
  const maxSpan = packed
    ? region.tileWidth
    : Math.floor(Math.min(maxWorkingBytes - counts.channels * 12, 1048576) / spectrumBytes)
  let selected = 0,
    outsideOverlap = 0,
    detectorCalls = 0
  for (const row of region.masks()) {
    outsideOverlap += row.outsideOverlap
    mask.set(row.data, (row.y - region.bounds.y) * region.bounds.width + row.x - region.bounds.x)
    let run = 0
    for (let i = 0; i < row.data.length; i++) {
      if (!row.data[i]) {
        run = 0
        continue
      }
      if (run++ % maxSpan === 0) detectorCalls++
      selected++
    }
  }
  if (!selected) throw invalidInput('EMPTY_SELECTION: no native detector centers')
  const plan = patches
    ? await planPatches(
        image.dataset,
        {
          binding,
          size: patches.size,
          spacing: patches.spacing,
          padding: patches.padding,
          kind: 'intensity',
          layout: patches.layout,
          sampling: patches.sampling,
          channels: [patches.channel],
          dtype: patches.scale || patches.sampling === 'bilinear' ? 'float32' : 'native',
          ...(patches.overlap ? { overlap: patches.overlap } : {}),
          ...(patches.halo === undefined ? {} : { halo: patches.halo }),
          ...(patches.extent ? { extent: patches.extent } : {}),
          ...(patches.scale ? { scale: [patches.scale] } : {}),
        },
        { maxPatches: 128, maxWorkingBytes },
      )
    : null
  let patchBytes = 0
  if (plan && patches) {
    const [w, h] = plan.request.size
    patchBytes = plan.count * w * h * 16
    // One predicted label per input position, plus the collected output and weights.
    const outputBytes = w * h + plan.width * plan.height * 12
    if (
      plan.width * plan.height > maxPixels ||
      !Number.isSafeInteger(patchBytes) ||
      plan.workingBytes + outputBytes + stitchWorkingBytes(plan, patches.policy, 0) >
        maxWorkingBytes
    )
      throw limitExceeded('Reduce the saved patch extent or increase maxWorkingBytes')
  }
  const subsetBytes = selected * counts.channels * 4 + patchBytes
  const { access: _access, transferBytes: _bytes, ...costs } = counts.costs
  const job = {
    schemaVersion: 1,
    operation: request.operation,
    request: { ...request, recipe: { ...recipe, roi: region.roi } },
    image: describe(image),
    detector: describe(detector),
    alignment: {
      forward: registration.forward,
      inverse: registration.inverse,
      footprint: registration.footprint,
      diagnostics: fit
        ? {
            model: fit.model,
            reflected: fit.reflected,
            minimal: fit.minimal,
            condition: fit.condition,
            training: fit.training,
            checkpoints: fit.checkpoints,
          }
        : null,
      physicalAlignment: 'unverified',
    },
    region: {
      bounds: region.bounds,
      vertices: region.vertices,
      clipped: region.clipped,
      selected,
      outsideOverlap,
    },
    channels: counts.channels,
    windows: counts.windows,
    patches: plan
      ? {
          id: plan.id,
          count: plan.count,
          width: plan.width,
          height: plan.height,
          level: plan.request.level.resolutionLevel,
          gridToBase: plan.gridToBase,
          gridToLevel: plan.gridToLevel,
          levelToBase: plan.levelToBase,
          stride: plan.request.stride,
          dtype: plan.request.outputType,
          geometry: Array.from({ length: plan.count }, (_, i) => plan.geometry(i)),
        }
      : null,
    limits: { ...limits, maxPixels, maxSelectedChannels: maxChannels, maxSubsetBytes },
    costs: {
      ...costs,
      access: reader === 'purejsimage/bcf' ? 'indexed-events' : 'contiguous-spectra',
      detectorCalls,
      transferBytes: packed ? 0 : selected * spectrumBytes,
      patchWorkingBytes: plan?.workingBytes ?? 0,
      subsetBytes,
      identityPasses: 2,
      readerWorkingBytes: null,
    },
  }
  measurementJson(job)
  return { job, registration, counts, mask, plan, image: image.dataset }
}
export type PreparedRegistration = Awaited<ReturnType<typeof prepareRegistered>>
export type RegisteredPlan = PreparedRegistration['job']
