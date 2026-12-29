import type { ImageCodec } from '../codec.ts'
import { ImageError, type ImageErrorDetails, invalidInput, unsupportedFormat } from '../errors.ts'
import { decoderFor, isUrl } from '../host-globals.ts'
import { ftypProbeLength, type RecognizedInputFormat, requiresOptIn } from '../input-format.ts'
import { imageLimits } from '../inspect/limits.ts'
import { positiveInteger, validateInputSize } from '../limits.ts'
import { isDrawnPage } from '../picture.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageSource, MemorySource, sameSourceBuffers } from '../source.ts'
import type { EntrySink } from '../writers/entries.ts'
import { isChain, type Job, type Place, photoJob, takesPicture } from './convert.ts'
import type { PhotoFile, Plan } from './photo.ts'
import type { ConvertRecipe } from './recipe.ts'
import { formatName } from './report.ts'
import type { ConvertOptions, ConvertStrategy, ManagedMemory } from './types.ts'

/** A limit shared by concurrent calls. Reservations include header inspection. */
export class MemoryBudget {
  readonly maxBytes: number
  constructor(bytes: number) {
    this.maxBytes = positiveInteger('memoryBudget', bytes)
    Object.freeze(this)
  }

  get usedBytes() {
    return reservations.get(this) ?? 0
  }
}

export const reservations = new WeakMap<MemoryBudget, number>()
export const resources = Symbol()
export interface Resources {
  readonly streamBytes: number
  readonly inspecting?: boolean
  readonly probeBytes?: Uint8Array<ArrayBuffer>
  source(format: string, size: number): void
  grow(bytes: number, ready?: boolean, skippedDuringInspection?: number): Promise<void>
}

export function checkBudget(
  options: ConvertOptions & { [resources]?: Resources },
  destination: Budget['destination'],
): Budget | undefined {
  const { memoryBudget, maxManagedBytes, inputBytes } = options
  if (inputBytes !== undefined) throw invalidInput('Use "inputBytes" only with a stream.')
  if (memoryBudget !== undefined && !(memoryBudget instanceof MemoryBudget))
    throw invalidInput('Pass a MemoryBudget in "memoryBudget".')
  if (maxManagedBytes === undefined && !memoryBudget) return
  const maxBytes = Math.min(
    memoryBudget?.maxBytes ?? Infinity,
    maxManagedBytes === undefined ? Infinity : positiveInteger('maxManagedBytes', maxManagedBytes),
  )
  const budget: Budget = { maxBytes, destination }
  // Keep the reservation private when the plan is copied into a public result.
  if (options[resources]) Object.defineProperty(budget, resources, { value: options[resources] })
  return budget
}

/** Count only output sent to the caller. A trial encode can have its own sink. */
export class Progress {
  bytesWritten = 0
  #callerError?: unknown

  // A caller can throw an ImageError too. Leave that object alone.
  watch<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) {
    return async (...args: Args) => {
      try {
        return await call(...args)
      } catch (error) {
        this.#callerError = error
        throw error
      }
    }
  }

  watchSink(sink: ImageSink | EntrySink): ImageSink | EntrySink {
    const end = {
      close: this.watch(() => sink.close()),
      abort: (reason: unknown) => sink.abort(reason),
    }
    if ('put' in sink) return { ...end, put: (name, bytes) => sink.put(name, bytes) }
    return {
      ...end,
      write: this.watch((chunk: Uint8Array) => {
        this.bytesWritten += chunk.byteLength
        return sink.write(chunk)
      }),
      ...(sink.patch ? { patch: sink.patch.bind(sink) } : {}),
    }
  }

  report(error: unknown) {
    const caller = this.#callerError
    if (!(error instanceof ImageError) || error === caller) return error
    if (caller instanceof ImageError && error.cause === caller) return caller
    if (error.details?.bytesWritten === this.bytesWritten) return error
    // A JPEG can add a partial decoding hint to a failed read.
    let cause = error.cause
    if (caller !== undefined && cause instanceof ImageError && cause.cause === caller)
      cause = caller
    return new ImageError(error.code, error.message, {
      cause,
      details: { ...error.details, bytesWritten: this.bytesWritten },
    })
  }
}

export type Budget = Pick<ManagedMemory, 'destination' | 'maxBytes'> & {
  [resources]?: Resources
}

export function readerReason(format?: string) {
  return format
    ? `The ${formatName(format)} reader has no managed memory bound. Leave out the memory limit and use limits.maxPixels.`
    : 'This reader or chain has no managed memory bound. Leave out the memory limit and use limits.maxPixels.'
}
export function dataReaderReason({ session, stored, photo }: Place) {
  const opened = session?.opened
  if (opened?.kind === 'image' && !stored) {
    const { bitDepth, format } = opened.metadata
    return `The ${bitDepth}-bit gray samples in this ${format.toUpperCase()} use a data reader without a memory bound. Leave out the memory limit and use limits.maxPixels.`
  }
  return readerReason(
    session?.inspection.pdf ? 'PDF' : (session?.inspection.format ?? photo?.codec.format),
  )
}

export const urlReason = 'The HTTP cache has no conversion bound. Pass the file bytes instead.'

export function unknownMemory(budget: Budget, reason = readerReason()): ManagedMemory {
  return {
    ...budget,
    status: 'unknown',
    buffers: [],
    reason: /\b(Use|Choose|Pass|Set|Provide|Try|Leave)\b/u.test(reason)
      ? reason
      : `${reason} Leave out the memory limit and use limits.maxPixels.`,
  }
}

export function reserveHeaders(budget: Budget, bytes: number) {
  bytes += budget[resources]?.streamBytes ?? 0
  if (budget.maxBytes < bytes)
    refuse(
      budget,
      {
        ...budget,
        status: 'over',
        buffers: [],
        reason: `Reading the header needs at least ${bytes} bytes. Use explainConvert to get the full bound.`,
      },
      { alternatives: [{ change: 'explainConvert', sameOutput: false }] },
    )
}

export function planDetails(budget: Budget): ImageErrorDetails {
  return {
    stage: 'plan',
    limit: 'maxManagedBytes',
    unit: 'bytes',
    allowed: budget.maxBytes,
    bytesWritten: 0,
  }
}

export function toolsBudget(bytes: number): never {
  throw new ImageError(
    'UNSUPPORTED_OPERATION',
    'Use purejsimage/convert to limit managed memory.',
    {
      details: {
        ...planDetails({
          maxBytes: positiveInteger('maxManagedBytes', bytes),
          destination: 'collect',
        }),
        alternatives: [{ change: 'purejsimage/convert', sameOutput: true }],
      },
    },
  )
}

export function refuse(
  budget: Budget,
  failure?: ManagedMemory | string,
  more?: Pick<ImageErrorDetails, 'required' | 'alternatives' | 'missing' | 'input'>,
): never {
  const memory = typeof failure === 'object' ? failure : unknownMemory(budget, failure)
  const over = memory.status === 'over'
  const details = {
    ...planDetails(budget),
    ...(!over && {
      alternatives: [{ change: more?.missing ?? 'limits.maxPixels', sameOutput: false }],
    }),
    ...more,
  }
  throw new ImageError(over ? 'LIMIT_EXCEEDED' : 'UNSUPPORTED_OPERATION', memory.reason, {
    details,
  })
}

function isSource(file: unknown): file is ImageSource {
  return (
    typeof file === 'object' &&
    file !== null &&
    'size' in file &&
    typeof file.size === 'number' &&
    'read' in file &&
    typeof file.read === 'function'
  )
}

// Only the full entry can explain a budget or enforce it before the first write.
export function photoMemory(
  budget?: Budget,
  file?: unknown,
  progress?: Progress,
  requested = budget,
) {
  if (budget) {
    if (isChain(file)) refuse(budget)
    // A buffered source can read a full slot for the initial signature.
    reserveHeaders(budget, 262144)
  }
  // Watch the caller before validation adds its own errors and buffering.
  const caller = progress && !budget?.[resources]?.streamBytes && isSource(file) ? file : undefined
  const input: ImageSource | undefined = caller &&
    progress && {
      size: caller.size,
      ...sameSourceBuffers(caller),
      read: progress.watch(caller.read.bind(caller)),
    }
  return {
    caller,
    input,
    // A Blob already gives stable slices. The decoder still owns its cache.
    directBlob: !!budget?.[resources] && typeof Blob === 'function' && file instanceof Blob,
    // Explanations can quote a bound above the limit, but they cannot
    // open an opt-in reader without the caller's explicit choice.
    optIn(message: string) {
      if (requested)
        refuse(requested, `${message} ${readerReason('HEIF/HEIC')}`, {
          alternatives: [
            { change: 'codecs', sameOutput: false },
            { change: 'limits.maxPixels', sameOutput: false },
          ],
        })
    },
    // Keep a private source through nested sessions. A byte array still
    // permits a complete JPEG marker walk without copying the file.
    scope(source: ImageSource): ImageSource {
      if (
        source instanceof MemorySource &&
        (file instanceof Uint8Array || file instanceof ArrayBuffer)
      )
        return new MemorySource(file)
      return { size: source.size, read: source.read.bind(source), ...sameSourceBuffers(source) }
    },
    async prepare(
      codec: ImageCodec,
      source: ImageSource,
      format: string | undefined,
      limits: PhotoFile['limits'],
    ): Promise<NonNullable<PhotoFile['planner']>> {
      if (budget) {
        if (codec.format !== format) refuse(budget)
        // A budgeted reader can walk chunk headers before opening the picture.
        validateInputSize(source.size, imageLimits(limits, codec))
      }
      const planner = await (await import('./managed.ts')).preparePhotoMemory(
        codec,
        source,
        limits,
        budget,
      )
      // Only the private scope above changes. Header checks and trials
      // read the same snapshot without modifying the caller's source.
      if (planner.source) source.read = planner.source.read.bind(planner.source)
      return planner
    },
    ...(budget && {
      refuse: () => refuse(budget),
      // Use only the header. Running the full reader search has no memory bound.
      async checkHeader(
        header: Uint8Array,
        limits: PhotoFile['limits'],
        name: string,
        recognized?: RecognizedInputFormat,
        supplied?: ImageCodec,
      ) {
        const format = recognized?.registeredFormat
        if (format && !requiresOptIn(format)) return
        if (recognized?.name === 'SVG') {
          const { svgAdvice } = await import('../inspect/stray.ts')
          refuse(budget, `${svgAdvice} ${readerReason('SVG')}`, { input: 'svg' })
        }
        const input = !recognized && !supplied ? await checkText(header, limits, name) : undefined
        refuse(budget, readerReason(recognized?.name ?? supplied?.format), input && { input })
      },
      checkInput(input: unknown) {
        if (isUrl(input))
          refuse(budget, urlReason, { alternatives: [{ change: 'bytes', sameOutput: true }] })
        if (isDrawnPage(input)) refuse(budget)
      },
      async convert(place: Place, recipe: ConvertRecipe, job: Job) {
        if (!place.photo || !takesPicture(place.photo, recipe))
          refuse(budget, dataReaderReason(place))
        return (await import('./managed.ts')).convertManagedPhoto(
          place.photo,
          recipe,
          photoJob(job),
          budget,
        )
      },
    }),
  }
}

export function photoStrategy(plan: Plan, scale = 1, memory?: ManagedMemory): ConvertStrategy {
  const repeat =
    plan.limit === Infinity
      ? 'none'
      : (plan.recipe.fit ?? 'inside') === 'inside'
        ? 'quality-and-size'
        : 'quality'
  const retained =
    memory?.buffers.filter(
      (b) => b.kind === 'trials' || b.kind === 'coefficients' || b.kind === 'previous-filters',
    ) ?? []
  const purpose = repeat === 'none' ? 'Encode the picture.' : 'Try the allowed qualities and sizes.'
  return {
    passes: [{ outputs: ['output'], scaleDenominators: [scale], retained, purpose }],
    repeat,
    reason: memory?.reason ?? 'Use the requested format and size.',
  }
}

// Some readers open a text header or an archive. The name cannot prove the
// format, but it can rule out advice to discard the file as a failed download.
async function possibleDataFile(name: string) {
  if (
    /(?:^|\/)(?:info|attributes\.json|zarr\.json|\.zgroup|\.zarray)$|\.zarr\.zip$|_MTL\.txt$/iu.test(
      name,
    )
  )
    return true
  const suffix = /\.([a-z0-9]+)$/iu.exec(name)?.[1]?.toLowerCase()
  if (!suffix || /^(?:zip|gz|txt)$/u.test(suffix)) return false
  // Text under the name of a picture is a failed download, although some readers share the ending.
  const { knownTypes } = await import('../codecs/upload-formats.ts')
  if (knownTypes.has(`image/${suffix}`)) return false
  const { geoExtensions } = await import('../inspect/geo-extensions.generated.ts')
  if (geoExtensions.includes(` ${suffix} `)) return true
  const { readerExtensions } = await import('../scientific/browser-reader-index.ts')
  return readerExtensions().has(suffix)
}

async function checkText(header: Uint8Array, limits: PhotoFile['limits'], name: string) {
  // A managed probe cannot read beyond the reserved header to check all brands.
  if (ftypProbeLength(header, Number.MAX_SAFE_INTEGER) > header.length) return
  const { strayFile } = await import('../inspect/stray.ts')
  const stray = strayFile(header)
  if ((stray.input === 'text' || stray.input === 'archive') && (await possibleDataFile(name)))
    return
  if (stray.input === 'text') {
    const { signatureMatches } = await import('../scientific/reader-signatures.ts')
    if (signatureMatches(header).length) return
  }
  if (header.some((byte) => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13))
    return stray.input
  const text = decoderFor().decode(header, { stream: true })
  if (/\uFFFD/u.test(text)) return stray.input
  if (/^\s*ENVI[\r\n]/u.test(text)) return
  const { failure } = await import('../inspect/failure.ts')
  const issue = failure(unsupportedFormat(''), {
    limits,
    candidates: [],
    stray,
  })
  throw new ImageError('UNSUPPORTED_FORMAT', issue.message, { details: { input: stray.input } })
}
