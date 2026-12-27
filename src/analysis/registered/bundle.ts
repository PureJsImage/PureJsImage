import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { positiveInteger, recordValue, requiredString } from '../../scientific/dataset.ts'
import {
  jsonFile,
  type MeasurementFiles,
  openMeasurementEnvelope,
  readJson,
  requireFile,
  sameBytes,
  sealMeasurement,
} from '../measurements/bundle.ts'
import { isEarlier, measurementBuild, measurementPolicy } from '../measurements/graph.ts'
import { decodeArray, encodeArray, numericPreview } from '../measurements/payload.ts'
import { checkReads } from '../measurements/recorded-cost.ts'
import { recordedImplementation, requireEqual } from '../measurements/replay.ts'
import { maxSubsetBytes, measurementJson, measurementKeys } from '../measurements/request.ts'
import { identityChunkBytes, savedLimits } from '../measurements/source.ts'
import {
  type PreparedRegistration,
  prepareRegistered,
  type RegisteredPlan,
  recordedPlane,
} from './plan.ts'
import { registeredProject } from './project.ts'
import {
  patchShape,
  type RegisteredArrays,
  registeredSummary,
  replayRegisteredArrays,
} from './result.ts'
import type { RegisteredResult, RegisteredSession } from './session.ts'
import { stitchWorkingBytes } from './stitch.ts'

/** Dispatch only. Always verify before displaying saved fields or applying a job. */
export function isRegisteredMeasurement(files: MeasurementFiles) {
  const manifest = readJson(files, 'measurement.json')
  return recordValue(manifest.job, 'measurement job').operation === 'registered-spectrum'
}

function preview(job: RegisteredPlan, mask: Uint8Array, options: AbortOptions) {
  const { width, height } = job.region.bounds
  return numericPreview(width, height, mask, mask, { minimum: 0, maximum: 1 }, options)
}

export async function createRegisteredBundle(result: RegisteredResult, options: AbortOptions = {}) {
  throwIfAborted(options.signal)
  const { job, project, arrays, observed } = result
  requireEqual(
    project.createdWith,
    measurementBuild,
    'Registered result came from a different build',
  )
  requireEqual(project.providerPolicy, measurementPolicy, 'Unexpected measurement provider')
  const summary = registeredSummary(job, arrays)
  const { width, height } = job.region.bounds
  const files = new Map<string, Uint8Array>()
  files.set('project.json', jsonFile(project))
  files.set('summary.json', jsonFile(summary))
  files.set('values.npy', encodeArray(arrays.spectrum, [job.channels]))
  files.set('mask.npy', encodeArray(arrays.mask, [height, width]))
  if (arrays.samples)
    files.set('samples.npy', encodeArray(arrays.samples, [job.region.selected, job.channels]))
  if (arrays.patches) files.set('patches.npy', encodeArray(arrays.patches, patchShape(job)))
  if (arrays.stitch && job.patches)
    files.set('stitch.npy', encodeArray(arrays.stitch, [2, job.patches.height, job.patches.width]))
  const receipt = recordValue(JSON.parse(measurementJson({ job, observed })), 'receipt')
  files.set('preview.bmp', await preview(job, arrays.mask, options))
  await sealMeasurement(files, receipt.job, receipt.observed, options)
  return { files, summary }
}

function readArrays(job: RegisteredPlan, files: MeasurementFiles): RegisteredArrays {
  const { width, height } = job.region.bounds
  if (
    files.has('classes.npy') ||
    files.has('stitch.npy') !== !!job.patches ||
    files.has('patches.npy') !== (!!job.patches && files.has('samples.npy'))
  )
    throw invalidInput('Missing or unexpected registered payload')
  if (files.has('samples.npy') && job.costs.subsetBytes > maxSubsetBytes)
    throw limitExceeded('Combined numeric subset exceeds 16 MiB')
  const mask = decodeArray(requireFile(files, 'mask.npy'), 'uint8', [height, width])
  const spectrum = decodeArray(requireFile(files, 'values.npy'), 'float64', [job.channels])
  const samples = files.has('samples.npy')
    ? decodeArray(requireFile(files, 'samples.npy'), 'uint32', [job.region.selected, job.channels])
    : null
  const stitch = job.patches
    ? decodeArray(requireFile(files, 'stitch.npy'), 'float64', [
        2,
        job.patches.height,
        job.patches.width,
      ])
    : null
  const patches = files.has('patches.npy')
    ? decodeArray(requireFile(files, 'patches.npy'), 'float64', patchShape(job))
    : null
  if (
    !(mask instanceof Uint8Array) ||
    !(spectrum instanceof Float64Array) ||
    (samples && !(samples instanceof Uint32Array)) ||
    (stitch && !(stitch instanceof Float64Array)) ||
    (patches && !(patches instanceof Float64Array))
  )
    throw invalidInput('Invalid registered payload type')
  return {
    mask,
    spectrum,
    ...(samples ? { samples } : {}),
    ...(patches ? { patches } : {}),
    ...(stitch ? { stitch } : {}),
  }
}

function checkCosts({ job, plan }: PreparedRegistration, observed: unknown, embedded: boolean) {
  const v = recordValue(observed, 'registered costs'),
    l = job.limits
  measurementKeys(
    v,
    ['metadata', 'execution', 'identity', 'secondIdentity', 'work'],
    'registered costs',
  )
  checkReads(v.metadata, l.maxMetadataReads, l.maxMetadataBytes)
  const execution = checkReads(v.execution, l.maxExecutionReads, l.maxExecutionBytes)
  // Packed BCF events can be read during inspection. EDAX must read the selected
  // spectra during execution, and a separate image can add reads in either case.
  if (
    job.costs.transferBytes &&
    (execution.reads < job.costs.detectorCalls ||
      execution.bytes < job.costs.transferBytes ||
      execution.largestRead * job.costs.detectorCalls < job.costs.transferBytes)
  )
    throw invalidInput('Recorded reads omit required detector transfers')
  const resources = new Map<string, number>()
  for (const { id, identity } of [
    ...job.image.identity.resources,
    ...job.detector.identity.resources,
  ]) {
    if (resources.has(id) && resources.get(id) !== identity.size)
      throw invalidInput('Inconsistent source sizes')
    resources.set(id, positiveInteger(identity.size, 'resource size'))
  }
  let reads = 0,
    bytes = 0,
    largestRead = 0
  for (const size of resources.values()) {
    reads += Math.ceil(size / identityChunkBytes)
    bytes += size
    largestRead = Math.max(largestRead, Math.min(size, identityChunkBytes))
  }
  if (bytes > l.maxIdentityBytes) throw limitExceeded('Source exceeds identity limit')
  requireEqual(v.identity, { reads, bytes, largestRead }, 'Identity scan costs differ')
  requireEqual(v.secondIdentity, v.identity, 'Second identity scan costs differ')
  const work = recordValue(v.work, 'numeric work')
  measurementKeys(work, ['detector', 'patches'], 'numeric work')
  const detector = recordValue(work.detector, 'detector work')
  const decodedSamples = job.region.selected * job.channels
  const calls = job.costs.detectorCalls
  requireEqual(
    detector,
    {
      calls,
      decodedSamples,
      logicalBytes: decodedSamples * rasterSampleBytes(job.detector.descriptor.sampleType),
      peakOwnedBytes: embedded ? job.costs.ownedArrayBytes : job.costs.directArrayBytes,
      transferBytes: job.costs.transferBytes,
    },
    'Detector work differs',
  )
  if (plan && job.request.patches) {
    const patch = recordValue(work.patches, 'patch work')
    measurementKeys(patch, ['tiles', 'samples', 'bytes', 'stitchWorkingBytes'], 'patch work')
    const tiles = positiveInteger(patch.tiles, 'tiles')
    const samples = positiveInteger(patch.samples, 'samples')
    const bytes = positiveInteger(patch.bytes, 'bytes')
    const { sampleType, components } = plan.request
    const sampleBytes = rasterSampleBytes(sampleType === 'float16' ? 'float32' : sampleType)
    const stitchBytes =
      plan.width * plan.height * 12 + stitchWorkingBytes(plan, job.request.patches.policy, 0)
    if (
      tiles < plan.count ||
      samples < tiles * components.length ||
      samples % components.length !== 0 ||
      bytes !== samples * sampleBytes ||
      bytes > plan.count * plan.sourceBytes ||
      patch.stitchWorkingBytes !== stitchBytes
    )
      throw invalidInput('Recorded patch work disagrees with the patch plan')
    if (stitchBytes + plan.workingBytes > l.maxWorkingBytes)
      throw invalidInput('Patch work exceeds budget')
  } else if (work.patches !== null) throw invalidInput('Unexpected patch costs')
}

export async function openRegisteredBundle(input: MeasurementFiles, options: AbortOptions = {}) {
  const {
    files,
    job: raw,
    observed,
    implementation,
  } = await openMeasurementEnvelope(input, options)
  const saved = recordValue(raw, 'registered job')
  const image = recordedPlane(saved.image),
    detector = recordedPlane(saved.detector)
  const prepared = await prepareRegistered(
    image,
    detector,
    saved.request,
    savedLimits(raw),
    isEarlier(implementation),
  )
  const { job, counts, mask } = prepared
  requireEqual(saved.alignment, job.alignment, 'Registration coefficients or residuals differ')
  requireEqual(saved.region, job.region, 'Detector region or selected centers differ')
  requireEqual(saved.patches, job.patches, 'Patch IDs or geometry differ')
  requireEqual(saved, job, 'Registered job differs from replay plan')
  checkCosts(prepared, observed, files.has('samples.npy'))
  const original = readJson(files, 'project.json')
  const created = recordValue(original.createdWith, 'measurement build')
  const project = await registeredProject(
    image.identity,
    detector.identity,
    image.dataset.descriptor,
    counts.region.roi,
    job,
    {
      packageVersion: requiredString(created.packageVersion, 'packageVersion'),
      buildFingerprint: requiredString(created.buildFingerprint, 'buildFingerprint'),
    },
  )
  requireEqual(original, project, 'Project sources, parameters or hashes differ')
  const { producer, replayIssue } = recordedImplementation(implementation, project)
  const arrays = readArrays(job, files)
  if (!sameBytes(mask, arrays.mask))
    throw invalidInput('Mask differs from inverse-center membership')
  const summary = registeredSummary(job, arrays)
  requireEqual(readJson(files, 'summary.json'), summary, 'Registered summary differs from output')
  if (!sameBytes(requireFile(files, 'preview.bmp'), await preview(job, mask, options)))
    throw invalidInput('Mask preview differs')
  throwIfAborted(options.signal)
  return { files, arrays, summary, project, prepared, producer, replayIssue }
}

export type RegisteredVerificationOptions = AbortOptions &
  (
    | { readonly mode: 'integrity' | 'subset' }
    | { readonly mode: 'original'; readonly source: RegisteredSession }
  )

function sample(value: number | undefined) {
  if (value === undefined) return null
  if (Object.is(value, -0)) return '-0'
  return Number.isFinite(value) ? value : String(value)
}

function compare(saved: RegisteredArrays, actual: RegisteredArrays, mode: 'subset' | 'original') {
  for (const field of ['mask', 'spectrum', 'stitch', 'samples', 'patches'] as const) {
    if (mode === 'subset' && (field === 'samples' || field === 'patches')) continue
    const a = saved[field],
      b = actual[field]
    if (a?.constructor !== b?.constructor || a?.length !== b?.length)
      throw invalidInput('Replayed array has a different type or shape')
    if (!a || !b) continue
    for (let i = 0; i < a.length; i++)
      if (!Object.is(a[i], b[i]))
        return { field, index: i, saved: sample(a[i]), recomputed: sample(b[i]) }
  }
  return null
}

/** Subset replay verifies the supplied numbers and their placement. It cannot authenticate a physical alignment. */
export async function verifyRegisteredMeasurement(
  files: MeasurementFiles,
  options: RegisteredVerificationOptions,
) {
  const request = { ...options }
  const { mode, signal } = request
  const abort = signal ? { signal } : {}
  if (mode !== 'integrity' && mode !== 'subset' && mode !== 'original')
    throw invalidInput('Unknown registered verification mode')
  const { arrays, prepared, summary, producer, replayIssue } = await openRegisteredBundle(
    files,
    abort,
  )
  if (mode !== 'integrity' && replayIssue) throw unsupportedOperation(replayIssue)
  let difference: ReturnType<typeof compare> | { field: 'source'; resource: string } = null
  if (mode === 'subset') {
    if (!arrays.samples)
      throw unsupportedOperation('No numeric subset was embedded. Supply both originals.')
    difference = compare(arrays, await replayRegisteredArrays(prepared, arrays, abort), mode)
  } else if (request.mode === 'original') {
    const { source } = request
    if (!source) throw invalidInput('Original verification requires an open source')
    const expected = [
      ...prepared.job.image.identity.resources,
      ...prepared.job.detector.identity.resources,
    ]
    const actual = source.inspection.resources
    const mismatch =
      expected.find(
        (r) => measurementJson(actual.find((a) => a.id === r.id) ?? null) !== measurementJson(r),
      ) ?? actual.find((r) => !expected.some((e) => e.id === r.id))
    if (mismatch) difference = { field: 'source', resource: mismatch.id }
    else {
      const result = await source.run(prepared.job, {
        ...abort,
        embedSubset: !!arrays.samples,
        implementation: producer,
      })
      difference = compare(arrays, result.arrays, request.mode)
    }
  }
  throwIfAborted(signal)
  return {
    schemaVersion: 1,
    mode,
    verified: !difference,
    producer,
    verifier: measurementBuild,
    firstDifference: difference,
    checks: {
      integrity: true,
      subsetRecomputed: mode === 'subset',
      originalContentMatched: mode === 'original' && difference?.field !== 'source',
      numericValuesAndMaskMatched: mode === 'integrity' ? null : !difference,
      physicalAlignment: 'unverified',
    },
    replay: {
      subset: replayIssue ? 'incompatible' : arrays.samples ? 'available' : 'missing-samples',
      original: replayIssue ? 'incompatible' : 'requires-source',
      reason: replayIssue,
    },
    summary,
  }
}
