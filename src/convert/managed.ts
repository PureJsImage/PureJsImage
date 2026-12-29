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
import type { ImageVariant, VariantOptions } from '../variants.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import {
  type Budget,
  checkBudget,
  type MemoryBudget,
  Progress,
  photoStrategy,
  readerReason,
  refuse,
  reservations,
  reserveHeaders,
  resources,
  unknownMemory,
} from './budget.ts'
import {
  type Encoding,
  encode,
  encoderChoice,
  encodingFor,
  encodings,
  outputCodec,
  type Picture,
  pictureBytes,
  Renderer,
  type Written,
  writeWithinLimit,
} from './encode.ts'
import {
  convertPhoto,
  convertPhotos,
  explainPrepared,
  explanationPlan,
  facts,
  held,
  openPicture,
  type PhotoFile,
  type PhotoJob,
  type Plan,
  planPhoto,
  writePhoto,
} from './photo.ts'
import { type ConvertRecipe, defaultQuality, headerBytes } from './recipe.ts'
import { SeenRows, watched } from './rows.ts'
import type {
  ConvertFacts,
  ConvertOptions,
  ConvertPlan,
  ConvertStrategy,
  ManagedMemory,
} from './types.ts'

// The outer read cache can survive the codec's own cache. Charge its four slots and
// a replacement, the signature, FLIR probes, two overlapping marker windows, XMP,
// a metadata payload, its reader and the RGB sample saved to report blank images.
const jpegPages = 5 * 262144
export const jpegHeaders = jpegPages + headerBytes + 2 + 8 * 12 + 4 * 65536 + 4096 + 3

export interface PhotoBuffers {
  readonly choices?: readonly ImageCodec[]
  readonly writer?: ImageCodec
  readonly buffers: readonly WorkingMemoryBuffer[]
  readonly explained?: ImageExecutionPlanDescription
  readonly jpeg?: Picture
  readonly codec?: ImageCodec
  readonly reason?: string | undefined
}

export type PhotoPlanner = ((
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
) => Promise<PhotoBuffers | string>) & { source?: ImageSource }

/** Choose once, before a codec can allocate metadata. Only convert enforces the limit. */
export async function preparePhotoMemory(
  codec: ImageCodec,
  source: ImageSource,
  limits: PhotoFile['limits'],
  budget?: Budget,
): Promise<PhotoPlanner> {
  budget?.[resources]?.source(codec.format, source.size)
  if (codec.format === 'webp')
    return (await import('./managed-webp.ts')).webpInput(codec, source, limits, budget)
  if (codec.format === 'png') {
    const { pngWorkingMemory } = await import('../png-working-memory.ts')
    if (budget) {
      const lease = budget[resources]
      const scan = 6 * Math.min(source.size, 262144 + 12) + 65536
      // Until the chunk walk finishes the only copies for byte input
      // are IHDR (33 bytes) and the four-byte chunk names, one at a time.
      await lease?.grow(scan, false, lease.probeBytes ? 65536 - 64 : 0)
      let headers = 0
      const { reason, missing } = await pngWorkingMemory({ codec, source }, (bytes) => {
        headers = bytes
        reserveHeaders(budget, bytes)
      })
      if (reason) refuse(budget, reason, missing ? { missing } : undefined)
      // The extra CRC read is a view during inspection of a byte array.
      await lease?.grow(headers, false, lease.probeBytes ? 65536 : 0)
    }
    return async (plan, job, budget) => {
      const { destination } = budget
      if (plan.recipe.format === 'webp' || (plan.recipe.format === 'png' && plan.limit < Infinity))
        return (await import('./managed-webp.ts')).pngRaster(plan, job, budget)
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
      if (budget[resources]?.inspecting) {
        // Every JPEG plan needs at least the reader, even for a single pixel.
        const { decoderBytes } = await import('../working-memory.ts')
        reserveHeaders(budget, jpegHeaders + decoderBytes)
      }
      await budget[resources]?.grow(jpegHeaders)
    }
    return jpegBuffers
  }
  const reason = readerReason(codec.format)
  if (budget) refuse(budget, reason)
  return async () => reason
}

function unsupportedWriter(recipe: ConvertRecipe) {
  const name = (recipe.accept ?? [recipe.format]).find(
    (f) => f !== 'jpeg' && f !== 'png' && f !== 'webp',
  )
  if (name) return `The ${name.toUpperCase()} writer has no bound. Choose JPEG, PNG or WebP output.`
}

function checkWriter(recipe: ConvertRecipe, budget: Budget) {
  const reason = unsupportedWriter(recipe)
  if (reason) refuse(budget, reason, { alternatives: [{ change: 'format', sameOutput: false }] })
}

// The ordinary search owns the ordering, including a lossless WebP
// attempt and the option of returning the original file. Only one writer
// runs at a time. Its trial file and cached rows can outlive the pass.
async function choiceBuffers(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<PhotoBuffers | string> {
  const { recipe, file, size, limit } = plan
  const reason = unsupportedWriter(recipe)
  if (reason) return reason
  const { passBytes } = await import('../pass-memory.ts')
  const choices: ImageCodec[] = []
  let reader: ImageCodec | undefined
  let largest: WorkingMemoryBuffer[] = []
  let trial = 0
  const collect: Budget = {
    ...budget,
    destination: 'collect',
    ...(budget[resources] && { [resources]: budget[resources] }),
  }
  for (const encoding of encodings(plan)) {
    const { format } = encoding
    const candidate = { ...plan, recipe: { ...recipe, ...encoding } }
    const pass = await photoBuffers(candidate, job, collect, enforce)
    if (typeof pass === 'string') return `${format.toUpperCase()} in accept. ${pass}`
    if (!pass.codec) return 'The choice needs a bounded reader. Choose a single format.'
    reader ??= pass.codec
    if (format === file.codec.format) reader = pass.codec
    const writer = pass.writer
    if (writer) {
      const previous = choices.find((c) => c.format === format)
      if (!previous) choices.push(writer)
      else {
        const exact = encoding.lossless ? writer : previous
        const lossy = encoding.lossless ? previous : writer
        const both = {
          ...writer,
          async createEncoder(sink, request) {
            const o = request.options
            const codec =
              o && typeof o === 'object' && 'lossless' in o && o.lossless ? exact : lossy
            if (!codec.createEncoder) throw invalidInput('Missing WebP writer')
            return codec.createEncoder(sink, request)
          },
        } satisfies ImageCodec
        choices[choices.indexOf(previous)] = both
        if (file.codec.format === format)
          reader = { ...pass.codec, createEncoder: both.createEncoder }
      }
    }
    const active: WorkingMemoryBuffer[] = []
    for (const b of pass.buffers) {
      if (b.kind === 'trials') trial = Math.max(trial, b.bytes)
      else if (b.kind === 'collection')
        trial = Math.max(trial, 101 + b.bytes * (format === 'webp' ? 2 : 1))
      else active.push(b)
    }
    if (passBytes(active) > passBytes(largest)) largest = active
  }
  if (!reader) return 'Choose a still JPEG, PNG or WebP output.'
  const outputs = ['output']
  if (
    !size.resize &&
    !recipe.region &&
    file.source.size <= limit &&
    recipe.accept?.some((f) => f === file.codec.format)
  ) {
    // readExactly, an independent result and the possible sink copy.
    trial = Math.max(trial, 101 + 2 * file.source.size)
    largest.push({ kind: 'headers', bytes: 2 * file.source.size, outputs })
  }
  largest.push({ kind: 'trials', bytes: trial, outputs })
  // Renderer may keep a measurement and the current quality candidate.
  const mixed =
    (recipe.accept?.length ?? 0) > 1 &&
    ((!recipe.lossless && recipe.accept?.includes('png')) ||
      (plan.hasAlpha && !recipe.background && recipe.accept?.includes('jpeg')))
  const caches = Number(!!mixed) + Number(limit < Infinity && !recipe.lossless)
  if (caches)
    largest.push({
      kind: 'queued-rows',
      bytes: caches * Math.min(8 * 1024 * 1024, 8 * size.width * size.height),
      outputs,
    })
  return { buffers: largest, codec: reader, choices }
}

/** Each format plans from the open file and recipe. Return a reason when a buffer is unknown. */
async function photoBuffers(
  plan: Plan,
  job: PhotoJob,
  budget: Budget,
  enforce: boolean,
): Promise<PhotoBuffers | string> {
  const { file, recipe } = plan
  if (recipe.accept && !recipe.format) return choiceBuffers(plan, job, budget, enforce)
  const reason = unsupportedWriter(recipe)
  if (reason) return reason
  if (!file.planner || !['jpeg', 'png', 'webp'].includes(file.codec.format))
    return readerReason(file.codec.format)
  let base = await file.planner(
    plan.upload ? { ...plan, upload: undefined } : plan,
    job,
    budget,
    enforce,
  )
  if (typeof base === 'string') return base
  const keep = recipe.color === 'keep'
  if (!keep && !job.describe && !job.verify && recipe.metadata !== 'basic') return base
  const { uploadBuffers, keptProfile } = await import('./managed-upload.ts')
  const profile = keep
    ? await keptProfile(plan, job, base.buffers, enforce ? budget : undefined)
    : 0
  // The thumbnail executor always converts to sRGB. The checked frame
  // reader also accepts the ordinary keepIcc operation.
  if (profile && file.codec.format === 'jpeg' && !base.codec) {
    base = await (await import('./managed-webp.ts')).jpegRegion(plan, job, budget)
    if (typeof base === 'string') return base
  }
  const buffers = await uploadBuffers(plan, job, base.buffers, profile)
  return typeof buffers === 'string' ? buffers : { ...base, buffers }
}

const jpegBuffers: PhotoPlanner = async (plan, job, budget, enforce) => {
  const { recipe, size, limit, signal } = plan
  const trials = limit < Infinity
  const inside = trials && (recipe.fit ?? 'inside') === 'inside'
  if (plan.frames !== 1 || plan.animated)
    return 'Multiple JPEG pictures have no bound. Use a single picture.'
  const { decoderBytes, jpegConversionMemory } = await import('../working-memory.ts')
  if (enforce) {
    reserveHeaders(budget, jpegHeaders + decoderBytes)
    await budget[resources]?.grow(jpegHeaders + decoderBytes, false, jpegPages)
  }
  if (
    recipe.accept ||
    recipe.region ||
    recipe.format === 'png' ||
    size.resize?.background === 'transparent'
  )
    return (await import('./managed-webp.ts')).jpegRegion(plan, job, budget)
  const { explainImage, explainJpegTrials } = await import('../explain.ts')
  const image = await openPicture(plan, ['jpeg'], job)
  const jpeg = encode(
    image.resize(size.resize ?? { width: size.width, height: size.height, fit: 'fill' }),
    encodingFor('jpeg', recipe),
    plan,
  )
  let explained: ImageExecutionPlanDescription
  try {
    if (recipe.format === 'webp')
      return (await import('./managed-webp.ts')).jpegWebp(plan, job, budget, jpeg)
    if (inside) {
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
  const { buffers } = jpegConversionMemory(pass, jpegHeaders)
  if (trials) {
    // Replace collection by the best file and the current trial.
    const { trialReservation } = await import('../encode-trials.ts')
    const index = buffers.findIndex((b) => b.kind === 'collection')
    const collection = buffers[index]
    if (!collection) return 'Choose a JPEG resize with a known collection size.'
    buffers[index] = {
      ...collection,
      kind: 'trials',
      bytes: trialReservation(limit, collection.bytes / 2),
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
  strategy: ConvertStrategy
  explained?: ImageExecutionPlanDescription
  jpeg?: Picture
  codec?: ImageCodec
  choices?: readonly ImageCodec[]
  writer?: ImageCodec
}> {
  const result = await photoBuffers(plan, job, budget, enforce)
  throwIfAborted(job.signal)
  function describe(memory: ManagedMemory, scale = 1) {
    return { memory, strategy: photoStrategy(plan, scale, memory) }
  }
  if (typeof result === 'string') return describe(unknownMemory(budget, result))
  const { reason, buffers: pass, ...execution } = result
  const extra = budget[resources]?.streamBytes ?? 0
  const buffers: readonly WorkingMemoryBuffer[] = extra
    ? [{ kind: 'headers', bytes: extra, outputs: ['output'] }, ...pass]
    : pass
  const requiredBytes = buffers.reduce((sum, buffer) => sum + buffer.bytes, 0)
  if (!Number.isSafeInteger(requiredBytes))
    return describe(unknownMemory(budget, 'The bound exceeds the safe integer range.'))
  const fits = requiredBytes <= budget.maxBytes
  return {
    ...execution,
    ...describe(
      {
        ...budget,
        buffers,
        requiredBytes,
        status: fits ? 'fits' : 'over',
        reason: fits
          ? (reason ?? 'The resize fits maxManagedBytes.')
          : `The resize needs ${requiredBytes} bytes, above maxManagedBytes (${budget.maxBytes}).${reason ? ` ${reason}` : ''}`,
      },
      execution.explained?.scaleDenominator,
    ),
  }
}

async function writeManagedJpeg(
  plan: Plan,
  job: PhotoJob,
  jpeg: Picture,
  maxBytes: number,
  writer?: ImageCodec,
  encoding = encodingFor('jpeg', plan.recipe),
): Promise<Written> {
  const { encodeWithBudget, managedWriter } = await import('../variants.ts')
  const { sink } = job
  let length = 0
  let seen: SeenRows | undefined
  const options: VariantOptions & { maxWorkingBytes: number; sink?: ImageSink } = {
    ...plan.signal,
    maxWorkingBytes: maxBytes - jpegHeaders,
    ...(writer?.createEncoder && { [managedWriter]: writer.createEncoder }),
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
      error.code === 'UNSUPPORTED_OPERATION' &&
      error.details?.limit !== 'maxManagedBytes'
    )
      refuse(job.budget, error.message)
    throw error
  })
  if (seen) seen.damage = jpeg.damage?.message
  return {
    encoding,
    size: plan.size,
    seen,
    length: bytes?.length ?? length,
    ...(bytes ? { bytes: pictureBytes(bytes) } : {}),
  }
}

// Use the ordinary quality search. Run each trial through the guarded
// decoder instead of retaining the rendered frame between attempts.
async function managedTrials(
  plan: Plan,
  job: PhotoJob,
  maxBytes: number,
  writer?: ImageCodec,
  guarded = false,
) {
  class TrialRenderer extends Renderer {
    override async write(encoding: Encoding, sink: ImageSink) {
      if (guarded || plan.file.codec.format !== 'jpeg' || plan.recipe.region)
        return super.write(encoding, sink, false)
      const { width, height, resize } = this.size
      const image = resize ? this.image : this.image.resize({ width, height, fit: 'fill' })
      const jpeg = encode(image, { ...encoding, format: 'jpeg' }, plan)
      const written = await writeManagedJpeg(
        plan,
        { ...job, sink },
        jpeg,
        maxBytes,
        writer,
        encoding,
      )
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
function refusePhoto(budget: Budget, memory: ManagedMemory): never {
  const { requiredBytes, maxBytes, buffers } = memory
  if (requiredBytes === undefined) refuse(budget, memory)
  const collection = buffers.find((buffer) => buffer.kind === 'collection')
  const sink = requiredBytes - (collection?.bytes ?? 0)
  if (sink > maxBytes)
    refuse(
      budget,
      {
        ...memory,
        reason: `No path fits maxManagedBytes (${maxBytes}). A sink needs ${sink} bytes. Try a smaller width or raise the limit.`,
      },
      { required: sink },
    )
  refuse(
    budget,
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
  checkWriter(recipe, budget)
  const { prepareUpload, ...ordinary } = job
  const plan = await planPhoto(file, recipe, ordinary)
  const {
    memory,
    strategy,
    jpeg,
    codec,
    choices,
    writer: bounded,
  } = await managedPhoto(plan, job, budget, true)
  if (
    (job.verify || job.describe || recipe.metadata === 'basic') &&
    memory.status === 'over' &&
    memory.requiredBytes !== undefined
  )
    refuse(
      budget,
      { ...memory, reason: `${memory.reason} Raise the limit or choose a smaller width.` },
      { required: memory.requiredBytes },
    )
  if (memory.status !== 'fits' || !memory.requiredBytes) refusePhoto(budget, memory)
  const working = memory.requiredBytes - (budget[resources]?.streamBytes ?? 0)
  await budget[resources]?.grow(working, true)
  if (choices && codec) {
    const guarded = { ...plan, file: { ...file, codec } }
    const selected = { ...job, codecs: [...choices, ...job.codecs] }
    const prepared = prepareUpload
      ? await (await import('./managed-upload.ts')).prepareChecks(guarded, selected)
      : guarded
    return convertPhoto(file, recipe, selected, prepared)
  }
  const collect =
    recipe.format === 'webp' && !job.sink && plan.limit === Infinity
      ? (await import('./managed-webp.ts')).webpCollection()
      : undefined
  const destination = collect ? { ...job, sink: collect.sink } : job
  const outputJob = bounded ? { ...destination, codecs: [bounded, ...job.codecs] } : destination
  const guarded = codec ? { ...plan, file: { ...file, codec } } : plan
  const { prepared, writer } = prepareUpload
    ? await (await import('./managed-upload.ts')).attachUpload(guarded, outputJob, bounded)
    : { prepared: guarded, writer: bounded }
  const metadata = await held(plan)
  const trials = memory.buffers.find((buffer) => buffer.kind === 'trials')
  // The JPEG pass checks its own decoder and resize again on open.
  // It cannot borrow space from a separately reserved writer.
  const jpegLimit =
    writer && file.codec.format === 'jpeg'
      ? memory.buffers.reduce(
          (total, b) => total - (['encoder', 'collection'].includes(b.kind) ? b.bytes : 0),
          working,
        )
      : working
  const encoded =
    strategy.repeat !== 'none' && trials
      ? await managedTrials(
          file.codec.format === 'jpeg' && !codec ? plan : prepared,
          outputJob,
          jpegLimit - trials.bytes,
          writer,
          !!codec,
        )
      : jpeg
        ? await writeManagedJpeg(
            plan,
            destination,
            jpeg,
            jpegLimit,
            writer,
            encodingFor(recipe.format === 'webp' ? 'webp' : 'jpeg', recipe),
          )
        : await writePhoto(prepared, outputJob)
  const written = collect ? { ...encoded, bytes: collect.finish(encoded.length) } : encoded
  const result = facts(prepared, written, metadata)
  const output = written.bytes ? { ...result, bytes: written.bytes } : result
  return prepared.upload ? prepared.upload.finish(output, written) : output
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
  const checked = await pngWorkingMemory(file, fixed, 'sink', writer)
  if (!checked.buffers) return checked.reason ?? 'Choose a smaller PNG resize.'
  const input = checked.buffers.filter(
    (b) => b.kind === 'headers' || b.kind === 'decoder' || b.kind === 'decode-bands',
  )
  const { hasAlpha } = file.metadata
  const channels = hasAlpha ? 4 : file.metadata.colorSpace === 'gray' ? 1 : 3
  const options = { quality: recipe.quality ?? defaultQuality.jpeg ?? 80 }
  const outputs = ['output']
  let peak = 0
  const deep = plan.file.codec.format === 'png' && plan.file.metadata.bitDepth === 16
  let axes = 0
  let largest: WorkingMemoryBuffer[] = []
  function measure(x: number, y: number) {
    const buffers: WorkingMemoryBuffer[] = []
    pngResize(plan.area, plan.geometry.orientation, x, y, channels, deep, recipe, (kind, bytes) => {
      if (kind === 'filters')
        axes = Math.max(axes, bytes - (deep || channels === 1 ? 0 : 512 * 1024))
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
  inspections: Promise<void>
  released: PromiseWithResolvers<void>
  held: number
  unused: number
  probe: number
}
const queues = new WeakMap<MemoryBudget, Queue>()

function enqueue(pool: MemoryBudget, stream: boolean, signal?: AbortSignal) {
  const queue = queues.get(pool) ?? {
    tail: Promise.resolve(),
    inspections: Promise.resolve(),
    released: Promise.withResolvers<void>(),
    held: 0,
    unused: 0,
    probe: 0,
  }
  queues.set(pool, queue)
  const before = queue.tail
  const ready = Promise.withResolvers<void>()
  queue.tail = before.then(() => ready.promise)
  const previous = queue.inspections
  const checked = Promise.withResolvers<void>()
  if (!stream) queue.inspections = previous.then(() => checked.promise)
  let held = 0
  let unused = 0
  function update() {
    // A job can finish while another call is borrowing its unused pages.
    const used = queue.held + Math.max(0, queue.probe - queue.unused)
    if (used < pool.usedBytes) {
      queue.released.resolve()
      queue.released = Promise.withResolvers<void>()
    }
    reservations.set(pool, used)
  }
  return {
    // Only one early inspection can retain buffers. Drop its entire plan
    // before waiting in FIFO order, even when it includes a WebP snapshot.
    async inspect(run: (reserve: (bytes: number) => void) => Promise<unknown>) {
      await waitForPromise(previous, signal)
      if (!queue.held) return
      const stop = Symbol()
      try {
        await run((bytes) => {
          if (bytes <= 0 || bytes > pool.maxBytes - queue.held + queue.unused) throw stop
          queue.probe = Math.max(queue.probe, bytes)
          update()
        })
      } catch (error) {
        if (error !== stop) throw error
      } finally {
        queue.probe = 0
        update()
        checked.resolve()
      }
    },
    async grow(bytes: number, complete: boolean, spare: number) {
      await waitForPromise(before, signal)
      if (bytes > held) {
        const delta = bytes - held
        while (delta > pool.maxBytes - pool.usedBytes) {
          checked.resolve()
          await waitForPromise(queue.released.promise, signal)
        }
        throwIfAborted(signal)
        queue.held += delta
        held = bytes
        update()
      }
      if (complete) {
        unused = spare
        queue.unused += unused
        update()
        checked.resolve()
        ready.resolve()
      }
    },
    release() {
      checked.resolve()
      ready.resolve()
      queue.held -= held
      queue.unused -= unused
      held = unused = 0
      update()
    },
  }
}

function finishSink(sink: ImageSink, source: StreamSource): ImageSink {
  // The length check is part of reading the input. A late failure here
  // must carry the bytes already handed to the destination.
  const progress = new Progress()
  return {
    write(chunk) {
      progress.bytesWritten += chunk.length
      return sink.write(chunk)
    },
    abort: (reason) => sink.abort(reason),
    async close() {
      await source.finish().catch((error: unknown) => {
        throw progress.report(error)
      })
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
  const stream: ReadableStream<Uint8Array> | undefined =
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
    if (budget) for (const recipe of recipes) checkWriter(recipe, budget)
    if (memoryBudget && !explain) ticket = enqueue(memoryBudget, !!stream, signal)
    const adapter = stream && (await import('../stream-source.ts'))
    if (stream && inputBytes === undefined) throw invalidInput('Set "inputBytes" for a stream.')
    const streamBytes = adapter ? adapter.streamBytes(inputBytes ?? 0) : 0
    const bytesInput = input instanceof Uint8Array || input instanceof ArrayBuffer
    // The outer source supplies views for bytes and direct reads for
    // local paths. Other sources can have a four-page read-ahead cache.
    const direct =
      bytesInput ||
      typeof input === 'string' ||
      (typeof Blob === 'function' && input instanceof Blob)
    let pages = 0
    let crc = 0
    function cache(type: string, size: number) {
      const page = Math.min(size, 262144)
      crc = type === 'png' && bytesInput ? 65536 : 0
      if (type === 'jpeg') pages = jpegPages - (direct ? 0 : 5 * page)
      else if (type === 'png' && bytesInput) pages = 6 * Math.min(size, 262144 + 12)
      else pages = bytesInput ? 3 * page : 0
    }
    const lease = {
      streamBytes,
      source: cache,
      async grow(bytes: number, ready = false) {
        if (!budget || explain) return
        reserveHeaders(budget, bytes + streamBytes)
        await ticket?.grow(bytes + streamBytes, ready, pages + crc)
      },
    }
    if (ticket && budget && !stream) {
      reserveHeaders(budget, 262144)
      await ticket.inspect(async (reserve) => {
        // The real planner checks refusals before its final grow. Stop
        // there without opening the caller's sink or retaining a reader.
        if (!bytesInput) reserve(direct ? headerBytes : 262144)
        const view = input instanceof ArrayBuffer ? new Uint8Array(input) : input
        const probeBytes =
          view instanceof Uint8Array && view.buffer instanceof ArrayBuffer
            ? new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
            : undefined
        const probe = {
          streamBytes: 0,
          inspecting: true,
          ...(probeBytes && { probeBytes }),
          source: cache,
          async grow(bytes: number, ready = false, skipped = 0) {
            reserveHeaders(budget, bytes)
            reserve(ready ? 0 : bytes - pages - skipped)
          },
        }
        const settings = {
          ...rest,
          ...(signal && { signal }),
          maxManagedBytes: budget.maxBytes,
          ...(sink && { sink: { async write() {}, async close() {}, async abort() {} } }),
          [resources]: probe,
        }
        return use(input, settings)
      })
    }
    await lease.grow(262144)
    throwIfAborted(signal)
    function replay(message: string): never {
      if (!budget) throw unsupportedOperation(message)
      refuse(budget, message, { alternatives: [{ change: 'bytes', sameOutput: true }] })
    }
    if (stream && adapter && inputBytes !== undefined)
      source = adapter.streamSource(stream, inputBytes, { ...(signal && { signal }), replay })
    // WebP needs the full compressed file, so it can also replay trials.
    // With a budget the planner owns this copy and charges it before reading.
    let file: T | ImageSource = source ?? input
    const repeat =
      recipes.length !== 1 ||
      recipes[0]?.accept ||
      recipes[0]?.maxBytes !== undefined ||
      recipes[0]?.maxBase64Bytes !== undefined ||
      options.reader ||
      (!budget && options.describe) ||
      recipes[0]?.color === 'keep'

    if (source && (repeat || !budget)) {
      const header = await source.read(0, Math.min(source.size, 12))
      if (header[0] === 82) {
        if (!budget) {
          const { snapshot } = await import('./managed-webp.ts')
          const { MemorySource } = await import('../source.ts')
          file = new MemorySource(await snapshot(source, options.limits))
        }
      } else if (repeat)
        replay(
          'A stream supports one pass. Pass the bytes, a file, or a source that can be read again.',
        )
    }
    const settings = {
      ...rest,
      ...(signal && { signal }),
      ...(budget && { maxManagedBytes: budget.maxBytes }),
      ...(sink && { sink: source && 'write' in sink ? finishSink(sink, source) : sink }),
      [resources]: lease,
    }
    started = true
    const result = await use(file, settings)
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

type Named = Readonly<Record<string, ConvertRecipe>>
type Output = ConvertFacts & { readonly bytes?: Uint8Array }

// Groups are local to one open file. Only the fixed 8-bit sRGB JPEG
// path can share a reader. Searches and PNG readers need separate passes.
function readerGroups(file: PhotoFile, recipes: Named, job: PhotoJob) {
  const groups: [string, ConvertRecipe][][] = []
  let previous: ConvertRecipe | undefined
  for (const entry of Object.entries(recipes)) {
    const recipe = entry[1]
    const share =
      file.codec.format === 'jpeg' &&
      recipe.format === 'jpeg' &&
      !job.verify &&
      !job.describe &&
      recipe.color !== 'keep' &&
      recipe.metadata !== 'basic' &&
      !recipe.region &&
      recipe.maxBytes === undefined &&
      recipe.maxBase64Bytes === undefined
    const last = groups.at(-1)
    if (
      share &&
      last &&
      previous &&
      (previous.frame ?? 0) === (recipe.frame ?? 0) &&
      (previous.dataset ?? 0) === (recipe.dataset ?? 0) &&
      previous.tolerantDecoding === recipe.tolerantDecoding
    )
      last.push(entry)
    else groups.push([entry])
    previous = share ? recipe : undefined
  }
  return groups
}

/** Finish the entire plan before encoding. Keep the earlier files through the last pass. */
export async function managedMany(
  file: PhotoFile,
  recipes: Named,
  job: PhotoJob,
  budget: Budget,
  explain: boolean,
) {
  const { decoderBytes, jpegConversionMemory } = await import('../working-memory.ts')
  const { passBytes } = await import('../pass-memory.ts')
  const { prepareUpload, ...bare } = job
  const planning = explain ? job : bare
  if (!explain && file.codec.format === 'jpeg') {
    reserveHeaders(budget, jpegHeaders + decoderBytes)
    await budget[resources]?.grow(jpegHeaders + decoderBytes, false, jpegPages)
  }
  const outputs: Record<string, ConvertPlan> = Object.create(null)
  const passes: ConvertStrategy['passes'][number][] = []
  const steps: (() => Promise<Record<string, Output>>)[] = []
  let repeat: ConvertStrategy['repeat'] = 'none'
  let unknown: string | undefined
  let peak = 0
  let buffers: readonly WorkingMemoryBuffer[] = []
  let files = 0
  let filters = 0
  function record(
    names: string[],
    scales: number[],
    charges: readonly WorkingMemoryBuffer[],
    purpose: string,
  ) {
    const cost: WorkingMemoryBuffer[] = [...charges]
    if (files) cost.push({ kind: 'previous-outputs', bytes: files, outputs: [] })
    if (filters) cost.push({ kind: 'previous-filters', bytes: filters, outputs: [] })
    const required = passBytes(cost)
    if (required > peak) {
      peak = required
      buffers = cost
    }
    const retained = cost.filter(
      (b) =>
        b.kind === 'previous-outputs' ||
        b.kind === 'previous-filters' ||
        b.kind === 'coefficients' ||
        b.kind === 'trials',
    )
    passes.push({ outputs: names, scaleDenominators: scales, retained, purpose })
  }
  for (const group of readerGroups(file, recipes, job)) {
    let shared: Plan | undefined
    const requests: Record<string, ImageVariant> = Object.create(null)
    let collected = 0
    let cached = 0
    for (const [name, recipe] of group) {
      if (!explain) checkWriter(recipe, budget)
      // A group still quotes a bound without a limit. Only a real limit
      // changes how an individual output is planned.
      const item = await explanationPlan(file.previews?.get(recipe) ?? file, recipe, planning)
      const managed = await managedPhoto(item, planning, budget, !explain)
      const output = await explainPrepared(item, planning, explain, managed)
      outputs[name] = output
      const { memory } = managed
      if (group.length > 1) {
        shared ??= item
        const { width, height, resize } = item.size
        requests[name] = {
          ...(resize ?? { width, height, fit: 'fill' }),
          ...encoderChoice({ ...encodingFor('jpeg', recipe), format: 'jpeg' }, item),
        }
      }
      if (!memory?.requiredBytes) {
        unknown ??= memory?.reason ?? readerReason(file.codec.format)
        continue
      }
      if (output.strategy?.repeat === 'quality-and-size') repeat = 'quality-and-size'
      else if (output.strategy?.repeat === 'quality' && repeat === 'none') repeat = 'quality'
      for (const b of memory.buffers) {
        if (b.kind === 'collection') collected += recipe.format === 'webp' ? b.bytes : b.bytes / 2
        if (b.kind === 'trials') collected += (b.bytes - 101) / 2
        // The JPEG thumbnail pass owns a local cache. Only the guarded
        // raster reader can leave axes in the shared resize cache.
        if (managed.codec && (b.kind === 'filters' || b.kind === 'previous-filters'))
          cached += b.bytes
      }
      if (group.length === 1) {
        record(
          [name],
          [output.reads.scaleDenominator],
          memory.buffers.map((b) => ({ ...b, outputs: b.outputs.length ? [name] : [] })),
          output.strategy?.passes[0]?.purpose ?? 'Encode the picture.',
        )
        const local: Budget = { maxBytes: memory.requiredBytes, destination: 'collect' }
        steps.push(async () => ({
          [name]: await convertManagedPhoto(file, recipe, { ...job, budget: local }, local),
        }))
      }
    }
    if (shared && !unknown) {
      const { explainVariants } = await import('../variants.ts')
      const image = await openPicture(shared, ['jpeg'], job)
      const maxWorkingBytes = Math.max(
        decoderBytes,
        budget.maxBytes - files - filters - jpegHeaders,
      )
      const batches = await explainVariants(image, requests, { ...shared.signal, maxWorkingBytes })
      let limit = 0
      for (const batch of batches) {
        if (!batch.workingMemory) refuse(budget, 'Choose the built-in JPEG codec to share a pass.')
        const names = batch.outputs.map((o) => o.name)
        const charges = jpegConversionMemory(batch.workingMemory, jpegHeaders).buffers.map((b) =>
          b.kind === 'headers' ? { ...b, outputs: names } : b,
        )
        record(
          names,
          batch.outputs.map((o) => o.scaleDenominator),
          charges,
          batch.reason === 'working-memory'
            ? 'Split the outputs to fit the limit.'
            : 'Share the JPEG reader.',
        )
        limit = Math.max(limit, batch.workingMemory.requiredBytes)
      }
      steps.push(() => convertPhotos(file, Object.fromEntries(group), job, limit))
    }
    files += collected
    filters += cached
  }
  const fits = peak <= budget.maxBytes
  const reason =
    unknown ??
    (fits
      ? 'Use the fewest passes that fit.'
      : `The outputs need ${peak} bytes. Try smaller widths or fewer outputs.`)
  const managedMemory: ManagedMemory = unknown
    ? unknownMemory(budget, unknown)
    : { ...budget, status: fits ? 'fits' : 'over', buffers, requiredBytes: peak, reason }
  const strategy: ConvertStrategy = { passes, repeat, reason }
  return {
    plan: { outputs, managedMemory, strategy },
    async run() {
      if (managedMemory.status !== 'fits')
        refuse(budget, managedMemory, unknown ? {} : { required: peak })
      await budget[resources]?.grow(peak - (budget[resources]?.streamBytes ?? 0), true)
      const results: Record<string, Output> = Object.create(null)
      for (const step of steps) Object.assign(results, await step())
      return results
    },
  }
}
