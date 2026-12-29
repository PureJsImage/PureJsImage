import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { ImageCodec } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { observeVariant } from '../execution-plan-contract.ts'
import type { ImageExecutionPlanDescription } from '../explain.ts'
import type { SinkOptions } from '../programs/types.ts'
import { type ImageSink, sinkSignal } from '../sink.ts'
import type { ImageSource } from '../source.ts'
import type { StreamSource } from '../stream-source.ts'
import type { VariantOptions } from '../variants.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import {
  type Budget,
  checkBudget,
  type MemoryBudget,
  refuse,
  reservations,
  reserveHeaders,
  resources,
  unknownMemory,
} from './budget.ts'
import {
  type Encoding,
  encode,
  encodingFor,
  outputCodec,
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
import type { ConvertOptions, ManagedMemory } from './types.ts'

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
      await budget[resources]?.grow(6 * Math.min(source.size, 262144 + 12) + 65536)
      let headers = 0
      const { reason, missing } = await pngWorkingMemory({ codec, source }, (bytes) => {
        headers = bytes
        reserveHeaders(budget, bytes)
      })
      await budget[resources]?.grow(headers)
      if (reason) refuse(unknownMemory(budget, reason), missing ? { missing } : undefined)
    }
    return async (plan, job, { destination }) => {
      const { file, recipe, limit } = plan
      const writer =
        recipe.format === 'jpeg' ? await outputCodec('jpeg', job.codecs, job.platform) : undefined
      if (writer && limit < Infinity) return pngTrials(plan, writer)
      const result = writer
        ? await pngWorkingMemory(file, recipe, destination, writer)
        : await pngWorkingMemory(file, recipe, destination)
      return result.buffers ? result : (result.reason ?? 'No PNG bound is available.')
    }
  }
  if (codec.format === 'jpeg' && referenceJpegCodecs.get(codec)?.metadata === codec.metadata) {
    if (budget) {
      reserveHeaders(budget, jpegHeaders)
      await budget[resources]?.grow(jpegHeaders)
    }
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
  const { file, recipe } = plan
  if (plan.upload)
    return 'Extra upload work has no memory bound. Use the default color and metadata without describe or verify.'
  if (recipe.accept) return 'Set one output format to avoid trial encodes.'
  if (recipe.region) return 'There is no managed memory bound for a crop.'
  if (!file.planner) return 'There is no managed memory bound for this reader.'
  if (
    recipe.format !== file.codec.format &&
    !(file.codec.format === 'png' && recipe.format === 'jpeg')
  )
    return 'Choose the same input and output format for a managed resize.'
  return file.planner(plan, job, budget, enforce)
}

const jpegBuffers: PhotoPlanner = async (plan, job, budget, enforce) => {
  const { recipe, size, limit, signal } = plan
  const trials = limit < Infinity
  const inside = trials && (recipe.fit ?? 'inside') === 'inside'
  if (!size.resize && !inside) return 'Choose a smaller size to use the JPEG resize bound.'
  if (plan.frames !== 1 || plan.animated) return 'The JPEG bound requires one picture.'
  const { decoderBytes } = await import('../working-memory.ts')
  if (enforce) {
    reserveHeaders(budget, jpegHeaders + decoderBytes)
    await budget[resources]?.grow(jpegHeaders + decoderBytes)
  }
  const { explainImage, explainJpegTrials } = await import('../explain.ts')
  const image = await openPicture(plan, ['jpeg'], job)
  const jpeg = encode(
    image.resize(size.resize ?? { width: size.width, height: size.height, fit: 'fill' }),
    encodingFor('jpeg', recipe),
    plan,
  )
  let explained: ImageExecutionPlanDescription
  try {
    if (inside) {
      const { jpegConversionMemory } = await import('../working-memory.ts')
      const trial = await explainJpegTrials(jpeg, limit, signal.signal)
      return {
        explained: trial.explained,
        ...jpegConversionMemory(trial.largest.pass, jpegHeaders, trial.trialBytes),
      }
    }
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
  const { reason, buffers: pass, ...execution } = result
  const extra = budget[resources]?.streamBytes ?? 0
  const buffers: readonly WorkingMemoryBuffer[] = extra
    ? [{ kind: 'headers', bytes: extra, outputs: ['output'] }, ...pass]
    : pass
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
      if (plan.file.codec.format === 'png') return super.write(encoding, sink, false)
      const { width, height, resize } = this.size
      const image = resize ? this.image : this.image.resize({ width, height, fit: 'fill' })
      const jpeg = encode(image, encoding, plan)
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
        reason: `No path fits maxManagedBytes (${maxBytes}). A sink needs ${sink} bytes. Try a smaller width or raise the limit.`,
      },
      { required: sink },
    )
  refuse(
    { ...memory, reason: `${memory.reason} Write to a sink.` },
    {
      required: requiredBytes,
      alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: sink }],
    },
  )
}

export async function convertManagedPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
  budget: Budget,
) {
  const plan = await planPhoto(file, recipe, job)
  const { memory, jpeg, codec } = await managedPhoto(plan, job, budget, true)
  if (memory.status !== 'fits' || !memory.requiredBytes) refusePhoto(memory)
  const working = memory.requiredBytes - (budget[resources]?.streamBytes ?? 0)
  await budget[resources]?.grow(working, true)
  const metadata = await held(plan)
  const trials = memory.buffers.find((buffer) => buffer.kind === 'trials')
  const written = trials
    ? await managedTrials(
        codec ? { ...plan, file: { ...plan.file, codec } } : plan,
        job,
        working - trials.bytes,
      )
    : jpeg
      ? await writeManagedJpeg(plan, job, jpeg, working)
      : await writePhoto(codec ? { ...plan, file: { ...plan.file, codec } } : plan, job)
  const result = facts(plan, written, metadata)
  const output = written.bytes ? { ...result, bytes: written.bytes } : result
  return plan.upload ? plan.upload.finish(output, written) : output
}

// PNG trials reuse the checked reader. The ordinary renderer can discard
// rows after each encode. Its process cache holds at most 16 earlier axes.
async function pngTrials(plan: Plan, writer: ImageCodec): Promise<PhotoBuffers | string> {
  const { file, recipe, size, limit } = plan
  const { width: w, height: h } = size
  const inside = (recipe.fit ?? 'inside') === 'inside'
  if (inside && w + h > 8192)
    return 'For size trials choose a width and height totaling at most 8192 pixels.'
  const { pngWorkingMemory, pngResize } = await import('../png-working-memory.ts')
  const { encoderStorage } = await import('../working-memory.ts')
  const { trialReservation } = await import('../encode-trials.ts')
  const { passBytes } = await import('../pass-memory.ts')
  const { maxBytes, maxBase64Bytes, ...fixed } = recipe
  // Obtain the pinned reader from the resize path. An original-size
  // first attempt has no transform. Only the input charges carry over.
  const checked = await pngWorkingMemory(
    file,
    size.resize ? fixed : { format: 'jpeg', width: 1, height: 1, fit: 'fill' },
    'sink',
    writer,
  )
  if (!checked.buffers) return checked.reason ?? 'Choose a smaller PNG resize.'
  const input = checked.buffers.filter(
    (b) => b.kind === 'headers' || b.kind === 'decoder' || b.kind === 'decode-bands',
  )
  const { width, height, hasAlpha } = file.metadata
  const channels = hasAlpha ? 4 : (await file.source.read(25, 1))[0] === 0 ? 1 : 3
  const options = { quality: recipe.quality ?? 80 }
  const outputs = ['output']
  let peak = 0
  let axes = 0
  let largest: WorkingMemoryBuffer[] = []
  function measure(x: number, y: number) {
    const buffers: WorkingMemoryBuffer[] = []
    if (x !== width || y !== height)
      pngResize(width, height, x, y, channels, (kind, bytes) => {
        if (kind === 'filters') axes = Math.max(axes, bytes - (channels === 1 ? 0 : 512 * 1024))
        buffers.push({ kind, bytes, outputs })
      })
    const { scratch } = encoderStorage({ width: x, height: y, options })
    buffers.push({ kind: 'encoder', bytes: scratch, outputs })
    const cost = passBytes(buffers)
    if (cost > peak) {
      peak = cost
      largest = buffers
    }
  }
  measure(w, h)
  const shrink = inside && Math.max(w, h) > 32
  if (shrink) {
    for (let x = 1; x < w; x++) measure(x, Math.max(1, Math.round((x * h) / w)))
    for (let y = 1; y < h; y++) measure(Math.max(1, Math.round((y * w) / h)), y)
  }
  const { file: maximum } = encoderStorage({ width: w, height: h, options })
  const buffers = [...input, ...largest]
  if (shrink && axes) buffers.push({ kind: 'previous-filters', bytes: 16 * axes, outputs: [] })
  buffers.push({ kind: 'trials', bytes: trialReservation(limit, maximum), outputs })
  return { buffers, codec: checked.codec, reason: checked.reason }
}

// Only the first waiter may grow a partial reservation. Once its complete
// plan fits, the next waiter can inspect a header alongside the running job.
interface Queue {
  tail: Promise<void>
  released: PromiseWithResolvers<void>
}
const queues = new WeakMap<MemoryBudget, Queue>()

function enqueue(pool: MemoryBudget, signal?: AbortSignal) {
  const queue = queues.get(pool) ?? {
    tail: Promise.resolve(),
    released: Promise.withResolvers<void>(),
  }
  queues.set(pool, queue)
  const before = queue.tail
  const ready = Promise.withResolvers<void>()
  queue.tail = before.then(() => ready.promise)
  let held = 0
  return {
    async grow(bytes: number, complete: boolean) {
      await waitForPromise(before, signal)
      if (bytes > held) {
        const delta = bytes - held
        while (delta > pool.maxBytes - pool.usedBytes)
          await waitForPromise(queue.released.promise, signal)
        throwIfAborted(signal)
        reservations.set(pool, pool.usedBytes + delta)
        held = bytes
      }
      if (complete) ready.resolve()
    },
    release() {
      ready.resolve()
      if (!held) return
      reservations.set(pool, pool.usedBytes - held)
      held = 0
      queue.released.resolve()
      queue.released = Promise.withResolvers<void>()
    },
  }
}

function finishSink(sink: ImageSink, source: StreamSource): ImageSink {
  return {
    write: (chunk) => sink.write(chunk),
    abort: (reason) => sink.abort(reason),
    async close() {
      await source.finish()
      await sink.close()
    },
    ...(sink.patch && { patch: sink.patch.bind(sink) }),
    ...(sink[sinkSignal] && { [sinkSignal]: sink[sinkSignal].bind(sink) }),
  }
}

/** Own the reservation and stream until the ordinary sink and source cleanup has finished. */
export async function withResources<T, R>(
  input: T,
  recipes: readonly ConvertRecipe[],
  options: ConvertOptions & Partial<SinkOptions>,
  explain: boolean,
  use: (input: T | ImageSource, options: ConvertOptions & Partial<SinkOptions>) => Promise<R>,
): Promise<R> {
  const { memoryBudget, inputBytes, sink, signal, ...rest } = options
  const stream =
    typeof ReadableStream === 'function' && input instanceof ReadableStream ? input : undefined
  let ticket: ReturnType<typeof enqueue> | undefined
  let source: StreamSource | undefined
  let started = false
  try {
    throwIfAborted(signal)
    const budget = checkBudget(
      stream ? { ...rest, ...(memoryBudget !== undefined && { memoryBudget }) } : options,
      sink ? 'sink' : 'collect',
    )
    if (
      budget &&
      (options.describe ||
        options.verify ||
        recipes.some(
          (r) =>
            r?.metadata ||
            r?.color ||
            r?.accept ||
            r?.region ||
            (r?.format !== 'jpeg' && r?.format !== 'png'),
        ))
    )
      refuse(
        unknownMemory(
          budget,
          'This job has no bound. Choose a JPEG or PNG resize with the default color and metadata.',
        ),
      )
    if (memoryBudget && !explain) ticket = enqueue(memoryBudget, signal)
    const adapter = stream && (await import('../stream-source.ts'))
    if (stream && inputBytes === undefined) throw invalidInput('Set "inputBytes" for a stream.')
    if (
      stream &&
      (recipes.length !== 1 ||
        recipes[0]?.accept ||
        recipes[0]?.maxBytes !== undefined ||
        recipes[0]?.maxBase64Bytes !== undefined ||
        options.reader ||
        options.describe ||
        options.verify ||
        recipes[0]?.color ||
        recipes[0]?.metadata)
    )
      throw unsupportedOperation(
        'A stream supports one pass. Pass the bytes, a file, or a source that can be read again.',
      )
    const streamBytes = adapter ? adapter.streamBytes(inputBytes ?? 0) : 0
    const lease = {
      streamBytes,
      async grow(bytes: number, ready = false) {
        if (!budget || explain) return
        reserveHeaders(budget, bytes + streamBytes)
        await ticket?.grow(bytes + streamBytes, ready)
      },
    }
    await lease.grow(262144)
    throwIfAborted(signal)
    if (stream && adapter && inputBytes !== undefined)
      source = adapter.streamSource(stream, inputBytes, signal ? { signal } : {})
    const settings = {
      ...rest,
      ...(signal && { signal }),
      ...(budget && { maxManagedBytes: budget.maxBytes }),
      ...(sink && { sink: source && 'write' in sink ? finishSink(sink, source) : sink }),
      [resources]: lease,
    }
    started = true
    const result = await use(source ?? input, settings)
    if (!explain && !sink) await source?.finish()
    return result
  } catch (error) {
    if (!source && stream && !stream.locked) void stream.cancel(error).catch(() => {})
    if (!started && sink)
      await Promise.resolve()
        .then(() => sink.abort(error))
        .catch(() => {})
    throw error
  } finally {
    source?.cancel()
    ticket?.release()
  }
}
