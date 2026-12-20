import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { type PatchData, readPatches } from './patch-read.ts'
import type { PreparedRegistration, RegisteredPlan } from './plan.ts'
import { collectPredictions } from './stitch.ts'

export interface RegisteredArrays {
  readonly spectrum: Float64Array
  readonly mask: Uint8Array
  /** Consecutive planes of output and weight, in row-major order. */
  readonly stitch?: Float64Array
  /** Only selected pixels, in detector scan order. */
  readonly samples?: Uint32Array
  /** Each normalized single-channel input followed by its validity mask. */
  readonly patches?: Float64Array
}

export function patchShape(job: RegisteredPlan) {
  const p = job.request.patches
  if (!p || !job.patches) throw invalidInput('No patch plan')
  return [job.patches.count, 2, p.size[1], p.size[0]]
}

async function predict(
  prepared: PreparedRegistration,
  options: AbortOptions,
  recording?: Float64Array,
  replay?: Float64Array,
) {
  const { plan, job, image } = prepared
  const settings = job.request.patches
  if (!plan || !settings) return
  const { threshold, policy } = settings
  const n = plan.request.size[0] * plan.request.size[1]
  function prediction(index: number, data: PatchData, valid: Uint8Array) {
    const { id } = planGeometry(index)
    if (recording) {
      recording.set(data, 2 * n * index)
      recording.set(valid, 2 * n * index + n)
    }
    if (threshold === undefined) return { index, id, data, valid }
    const labels = new Uint8Array(n)
    for (let i = 0; i < n; i++) if ((data[i] ?? Number.NaN) >= threshold) labels[i] = 1
    return { index, id, data: labels, valid }
  }
  const planGeometry = plan.geometry
  const count = plan.count
  const work = { tiles: 0, samples: 0, bytes: 0 }
  async function* results() {
    if (replay) {
      for (let i = 0; i < count; i++) {
        throwIfAborted(options.signal)
        const offset = 2 * n * i
        const data = replay.subarray(offset, offset + n)
        const valid = new Uint8Array(n)
        for (let j = 0; j < n; j++) {
          const v = replay[offset + n + j]
          if (v !== 0 && v !== 1) throw invalidInput('Invalid saved patch validity')
          // Thresholding would otherwise turn a nonfinite input into a finite label.
          if (v && !Number.isFinite(data[j]))
            throw invalidInput('Expected a finite valid patch sample')
          valid[j] = v
        }
        yield prediction(i, data, valid)
      }
    } else if (plan) {
      for await (const patch of readPatches(image, plan, options)) {
        work.tiles += patch.reads.tiles
        work.samples += patch.reads.samples
        work.bytes += patch.reads.bytes
        yield prediction(patch.index, patch.data, patch.valid)
      }
    }
  }
  const output = await collectPredictions(plan, results(), {
    ...options,
    kind: threshold === undefined ? 'scores' : 'labels',
    policy,
    maxWorkingBytes: job.limits.maxWorkingBytes - plan.workingBytes,
  })
  const stitch = new Float64Array(2 * output.data.length)
  stitch.set(output.data)
  stitch.set(output.weights, output.data.length)
  return { stitch, work: { ...work, stitchWorkingBytes: output.workingBytes } }
}

export async function executeRegisteredArrays(
  prepared: PreparedRegistration,
  embed: boolean,
  options: AbortOptions,
) {
  const { job, counts, mask } = prepared
  const samples = embed ? new Uint32Array(job.region.selected * job.channels) : undefined
  let offset = 0
  const measured = await counts.run({
    ...options,
    ...(samples
      ? {
          onSamples(block) {
            samples.set(block.counts, offset)
            offset += block.counts.length
          },
        }
      : {}),
  })
  if (
    measured.observed.calls !== job.costs.detectorCalls ||
    measured.included !== job.region.selected ||
    measured.invalid ||
    measured.missingCoverage ||
    (samples && offset !== samples.length)
  )
    throw invalidInput('This profile requires complete unsigned spectra at every selected position')
  const patches =
    embed && job.patches ? new Float64Array(patchShape(job).reduce((a, b) => a * b, 1)) : undefined
  const prediction = await predict(prepared, options, patches)
  const arrays: RegisteredArrays = {
    spectrum: measured.spectrum,
    mask,
    ...(samples ? { samples } : {}),
    ...(patches ? { patches } : {}),
    ...(prediction ? { stitch: prediction.stitch } : {}),
  }
  const detector = {
    ...measured.observed,
    transferBytes: measured.observed.transferBytes ?? measured.observed.logicalBytes,
  }
  return { arrays, work: { detector, patches: prediction?.work ?? null } }
}

export async function replayRegisteredArrays(
  prepared: PreparedRegistration,
  arrays: RegisteredArrays,
  options: AbortOptions,
) {
  const { job, mask } = prepared
  const { samples, patches } = arrays
  if (!samples) throw invalidInput('Missing detector subset')
  const spectrum = new Float64Array(job.channels)
  const ceiling =
    job.detector.descriptor.sampleType === 'uint8'
      ? 255
      : job.detector.descriptor.sampleType === 'uint16'
        ? 65535
        : 4294967295
  for (let i = 0; i < samples.length; i += job.channels) {
    throwIfAborted(options.signal)
    for (let k = 0; k < job.channels; k++) {
      const value = samples[i + k] ?? 0
      if (value > ceiling) throw invalidInput('Sample exceeds native detector range')
      spectrum[k] = (spectrum[k] ?? 0) + value
    }
  }
  if (prepared.plan && !patches) throw invalidInput('Missing patch subset')
  const predicted = await predict(prepared, options, undefined, patches)
  return { spectrum, mask, ...(predicted ? { stitch: predicted.stitch } : {}) }
}

export function registeredSummary(job: RegisteredPlan, arrays: RegisteredArrays) {
  const { spectrum, mask, stitch } = arrays
  const { region, channels } = job
  const included = region.selected
  const outsideOverlap = region.outsideOverlap ?? 0
  let total = 0
  for (const count of spectrum) {
    if (!Number.isSafeInteger(count) || count < 0)
      throw invalidInput('Expected exact nonnegative spectrum values')
    total += count
    if (!Number.isSafeInteger(total))
      throw limitExceeded('Total spectrum exceeds safe integer range')
  }
  const windows = job.windows.map((w) => {
    let counts = 0
    for (const i of w.indices) counts += spectrum[i] ?? 0
    return { name: w.name, counts }
  })
  let covered = 0,
    positive = 0
  if (stitch && job.patches) {
    const n = stitch.length / 2
    const categorical = job.request.patches?.threshold !== undefined
    const maximum = job.request.patches?.policy === 'core' ? 1 : job.patches.count
    for (let i = 0; i < n; i++) {
      const weight = stitch[i + n] ?? -1
      const value = stitch[i] ?? Number.NaN
      if (
        !Number.isInteger(weight) ||
        weight < 0 ||
        weight > maximum ||
        !Number.isFinite(value) ||
        (!weight && value !== 0) ||
        (categorical && value !== 0 && value !== 1)
      )
        throw invalidInput('Invalid stitched value or denominator')
      if (weight) covered++
      if (value > 0) positive++
    }
  }
  return {
    schemaVersion: 1,
    operation: job.operation,
    status: region.clipped ? 'partial' : 'complete',
    unit: 'counts',
    channels,
    total,
    windows,
    included,
    invalid: 0,
    missingCoverage: 0,
    outsideRoi: mask.length - included - outsideOverlap,
    ...(outsideOverlap ? { outsideOverlap } : {}),
    bounds: region.bounds,
    physicalAlignment: job.alignment.physicalAlignment,
    patches: job.patches
      ? {
          count: job.patches.count,
          width: job.patches.width,
          height: job.patches.height,
          covered,
          positive,
        }
      : null,
    subset: !!arrays.samples,
  }
}
