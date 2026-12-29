import { throwIfAborted } from '../abort.ts'
import type { ImageCodec } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { ImageError } from '../errors.ts'
import { observeVariant } from '../execution-plan-contract.ts'
import type { ImageExecutionPlanDescription } from '../explain.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageSource } from '../source.ts'
import type { VariantOptions } from '../variants.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import { type Budget, refuse, reserveHeaders, unknownMemory } from './budget.ts'
import {
  type Encoding,
  encode,
  encodingFor,
  type Picture,
  pictureBytes,
  Renderer,
  type Written,
  writeWithinLimit,
} from './encode.ts'
import {
  facts,
  held,
  openPicture,
  type PhotoFile,
  type PhotoJob,
  type Plan,
  planPhoto,
  writePhoto,
} from './photo.ts'
import { type ConvertRecipe, headerBytes } from './recipe.ts'
import { SeenRows, watched } from './rows.ts'
import type { ManagedMemory } from './types.ts'

// The outer read cache can survive the codec's own cache. Charge its four slots and
// a replacement, the signature, FLIR probes, two overlapping marker windows, XMP,
// a metadata payload, its reader and the RGB sample saved to report blank images.
export const jpegHeaders = 5 * 262144 + headerBytes + 2 + 8 * 12 + 4 * 65536 + 4096 + 3

interface PhotoBuffers {
  readonly buffers: readonly WorkingMemoryBuffer[]
  readonly explained?: ImageExecutionPlanDescription
  readonly jpeg?: Picture
  readonly codec?: ImageCodec
  readonly reason?: string
}

export type PhotoPlanner = (
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
) => Promise<PhotoBuffers | string>

/** Choose once, before a codec can allocate metadata. Only convert enforces the limit. */
export async function preparePhotoMemory(
  codec: ImageCodec,
  source: ImageSource,
  budget?: Budget,
): Promise<PhotoPlanner> {
  if (codec.format === 'png') {
    const { pngWorkingMemory } = await import('../png-working-memory.ts')
    if (budget) {
      const { reason, missing } = await pngWorkingMemory({ codec, source }, (bytes) =>
        reserveHeaders(budget, bytes),
      )
      if (reason) refuse(unknownMemory(budget, reason), missing ? { missing } : undefined)
    }
    return async ({ file, recipe }, _job, { destination }) => {
      const result = await pngWorkingMemory(file, recipe, destination)
      return result.buffers ? result : (result.reason ?? 'No PNG bound is available.')
    }
  }
  if (codec.format === 'jpeg' && referenceJpegCodecs.get(codec)?.metadata === codec.metadata) {
    if (budget) reserveHeaders(budget, jpegHeaders)
    return jpegBuffers
  }
  const reason = 'Choose the built-in JPEG or PNG codec for a managed resize.'
  if (budget) refuse(unknownMemory(budget, reason))
  return async () => reason
}

/** Each format plans from the open file and recipe. Return a reason when a buffer is unknown. */
async function photoBuffers(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<PhotoBuffers | string> {
  const { file, recipe, limit } = plan
  const trials = limit < Infinity
  if (trials && (recipe.fit ?? 'inside') === 'inside')
    return 'With fit "inside", maxBytes or maxBase64Bytes can try smaller sizes with different resize buffers.'
  if (recipe.accept) return 'Set one output format to avoid trial encodes.'
  if (recipe.region) return 'There is no managed memory bound for a crop.'
  if (!file.planner) return 'There is no managed memory bound for this reader.'
  if (recipe.format !== file.codec.format)
    return 'Choose the same input and output format for a managed resize.'
  return file.planner(plan, job, budget, enforce)
}

const jpegBuffers: PhotoPlanner = async (plan, job, budget, enforce) => {
  const { recipe, size, limit, signal } = plan
  const trials = limit < Infinity
  if (!size.resize) return 'Choose a smaller size to use the JPEG resize bound.'
  if (plan.frames !== 1 || plan.animated) return 'The JPEG bound requires one picture.'
  const { decoderBytes } = await import('../working-memory.ts')
  if (enforce) reserveHeaders(budget, jpegHeaders + decoderBytes)
  const { explainImage } = await import('../explain.ts')
  const image = await openPicture(plan, ['jpeg'], job)
  const jpeg = encode(image.resize(size.resize), encodingFor('jpeg', recipe), plan)
  let explained: ImageExecutionPlanDescription
  try {
    // Planning must return the requirement even when the requested limit is tiny.
    explained = await explainImage(jpeg, {
      ...signal,
      destination: trials ? 'collect' : budget.destination,
      maxWorkingBytes: Number.MAX_SAFE_INTEGER,
    })
  } catch (error) {
    throwIfAborted(signal.signal)
    if (error instanceof ImageError && error.code === 'UNSUPPORTED_OPERATION') return error.message
    throw error
  }
  const pass = explained.workingMemory
  if (!pass) return 'The JPEG decoder did not provide a memory bound.'
  const outputs = ['output']
  const buffers: WorkingMemoryBuffer[] = [{ kind: 'headers', bytes: jpegHeaders, outputs }]
  for (const buffer of pass.buffers) {
    // Only the conversion plan lists the profile separately from the JPEG decoder.
    if (buffer.kind === 'decoder' && buffer.bytes > decoderBytes) {
      buffers.push({ ...buffer, bytes: decoderBytes })
      buffers.push({ kind: 'icc', bytes: buffer.bytes - decoderBytes, outputs })
    } else if (!trials || buffer.kind !== 'collection') buffers.push(buffer)
    else {
      // findQuality holds the best file and the current trial. After the
      // search the result replaces the trial. Quality never exceeds the first,
      // so its file and scratch bounds cover every pass.
      buffers.push({ kind: 'trials', bytes: 101 + Math.min(2 * limit, buffer.bytes), outputs })
    }
  }
  return { jpeg, explained, buffers }
}

export async function managedPhoto(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<{
  memory: ManagedMemory
  explained?: ImageExecutionPlanDescription
  jpeg?: Picture
  codec?: ImageCodec
}> {
  const result = await photoBuffers(plan, job, budget, enforce)
  throwIfAborted(job.signal)
  if (typeof result === 'string') return { memory: unknownMemory(budget, result) }
  const { buffers, reason, ...execution } = result
  const requiredBytes = buffers.reduce((sum, buffer) => sum + buffer.bytes, 0)
  if (!Number.isSafeInteger(requiredBytes))
    return { memory: unknownMemory(budget, 'The bound exceeds the safe integer range.') }
  const fits = requiredBytes <= budget.maxBytes
  return {
    ...execution,
    memory: {
      ...budget,
      buffers,
      requiredBytes,
      status: fits ? 'fits' : 'over',
      reason: fits
        ? (reason ?? 'The resize fits maxManagedBytes.')
        : `The resize needs ${requiredBytes} bytes, above maxManagedBytes (${budget.maxBytes}).${reason ? ` ${reason}` : ''}`,
    },
  }
}

async function writeManagedJpeg(
  plan: Plan,
  job: PhotoJob,
  jpeg: Picture,
  maxBytes: number,
): Promise<Written> {
  const { encodeWithBudget } = await import('../variants.ts')
  const { sink } = job
  let length = 0
  let seen: SeenRows | undefined
  const options: VariantOptions & { maxWorkingBytes: number; sink?: ImageSink } = {
    ...plan.signal,
    maxWorkingBytes: maxBytes - jpegHeaders,
    [observeVariant](_name, encoder, request) {
      seen = new SeenRows(request, false)
      return watched(encoder, seen)
    },
    ...(sink
      ? {
          sink: {
            ...sink,
            close: () => sink.close(),
            abort: (reason: unknown) => sink.abort(reason),
            write(chunk: Uint8Array) {
              length += chunk.length
              return sink.write(chunk)
            },
          },
        }
      : {}),
  }
  const bytes = await encodeWithBudget(jpeg, options).catch((error: unknown) => {
    // A progressive scan can reveal a profile that the headers did not include.
    if (
      !length &&
      !seen &&
      job.budget &&
      error instanceof ImageError &&
      error.code === 'UNSUPPORTED_OPERATION'
    )
      refuse(unknownMemory(job.budget, error.message))
    throw error
  })
  if (seen) seen.damage = jpeg.damage?.message
  return {
    encoding: encodingFor('jpeg', plan.recipe),
    size: plan.size,
    seen,
    length: bytes?.length ?? length,
    ...(bytes ? { bytes: pictureBytes(bytes) } : {}),
  }
}

// Use the ordinary quality search. Run each trial through the guarded
// decoder instead of retaining the rendered frame between attempts.
async function managedTrials(plan: Plan, job: PhotoJob, maxBytes: number) {
  class TrialRenderer extends Renderer {
    override async write(encoding: Encoding, sink: ImageSink) {
      const jpeg = encode(this.image, encoding, plan)
      const written = await writeManagedJpeg(plan, { ...job, sink }, jpeg, maxBytes)
      this.seen = written.seen
    }
  }
  return writeWithinLimit({
    ...plan,
    ...(job.sink && { sink: job.sink }),
    async render(format, target) {
      return new TrialRenderer(plan, await openPicture(plan, [format], job), target)
    },
  })
}

// Only a complete plan can give a required byte count or suggest another destination.
function refusePhoto(memory: ManagedMemory): never {
  const { requiredBytes, maxBytes, buffers } = memory
  if (requiredBytes === undefined) refuse(memory)
  const collection = buffers.find((buffer) => buffer.kind === 'collection')
  const sink = requiredBytes - (collection?.bytes ?? 0)
  if (sink > maxBytes)
    refuse(
      {
        ...memory,
        reason: `No path fits maxManagedBytes (${maxBytes}). A sink needs ${sink} bytes.`,
      },
      { required: sink },
    )
  refuse(memory, {
    required: requiredBytes,
    alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: sink }],
  })
}

export async function convertManagedPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
  budget: Budget,
) {
  const plan = await planPhoto(file, recipe, job)
  const { memory, jpeg, codec } = await managedPhoto(plan, job, budget, true)
  if (memory.status !== 'fits') refusePhoto(memory)
  const metadata = await held(plan)
  const trials = memory.buffers.find((buffer) => buffer.kind === 'trials')
  const written = trials
    ? await managedTrials(plan, job, memory.maxBytes - trials.bytes)
    : jpeg
      ? await writeManagedJpeg(plan, job, jpeg, memory.maxBytes)
      : await writePhoto(codec ? { ...plan, file: { ...plan.file, codec } } : plan, job)
  const result = facts(plan, written, metadata)
  const output = written.bytes ? { ...result, bytes: written.bytes } : result
  return plan.upload ? plan.upload.finish(output, written) : output
}
