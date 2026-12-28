import { type AbortOptions, cancellable, throwIfAborted } from '../abort.ts'
import type { Chain } from '../blocks/chain.ts'
import { asPicture, type ImageCodec, sourceFacts } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import { photoMapImage, worldFileNames } from '../geo/readers/world-file-names.ts'
import { ftypProbeLength, recognizeInputFormat, requiresOptIn } from '../input-format.ts'
import { checkKeys } from '../input-keys.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { FormatPlatform, Formats } from '../inspect/formats.ts'
import type { InspectionError, Session } from '../inspect/inspect.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { positiveInteger, resolveLimits, validateInputSize } from '../limits.ts'
import { type DrawnPage, isDrawnPage, splitPicture } from '../picture.ts'
import type { SinkOptions } from '../programs/types.ts'
import { type ImageSink, sinkSignal } from '../sink.ts'
import {
  bindImageSourceSignal,
  createImageSource,
  type ImageInput,
  type ImageSource,
  sameSourceBuffers,
  withSourceSession,
} from '../source.ts'
import type { EntrySink } from '../writers/entries.ts'
import { ChoiceError } from './choice-error.ts'
import type { DataRequest } from './data.ts'
import type { PhotoFile, PhotoJob } from './photo.ts'
import {
  type ConvertRecipe,
  checkRecipe,
  fileSink,
  headerBytes,
  holdsValues,
  needsValues,
} from './recipe.ts'
import type {
  ConvertFacts,
  ConvertInput,
  ConvertOptions,
  ConvertPlan,
  ConvertResult,
  ExplainConvertOptions,
  ManagedMemory,
} from './types.ts'

/** What differs between the browser and Node.js. */
export interface ConvertHost<Source> {
  platform(): Promise<FormatPlatform>
  /** Open the bytes only. Nothing when the input is not one file, such as a Zarr folder. */
  file(input: Source, options: AbortOptions): Promise<RawFile | undefined>
  /** Resolve the input for `inspect`, with the files next to it. */
  resolve(
    input: Source | URL,
    options: InspectionOptions,
  ): Promise<{ readonly input: ImageInput; readonly options: InspectionOptions }>
}

/** A file before any reader has looked at it. */
interface RawFile {
  readonly source: ImageSource
  readonly name?: string | undefined
  /** Tell if one of these files lies next to it. */
  beside?(names: readonly string[]): Promise<boolean>
}

type Output = ConvertFacts & { readonly bytes?: Uint8Array }

/** An open file, and the route that fits it. */
interface Place {
  /** Set when the file is a picture that a codec can decode. */
  readonly photo?: PhotoFile
  /** Set when the readers of `inspect` opened the file. */
  readonly session?: Session
  /** Colors, a palette, or gray with 8 bits or fewer: shown without a range. */
  readonly stored: boolean
}

const optionNames = ['name', 'companions', 'reader', 'limits', 'signal', 'codecs']
const selection = [
  'page',
  'dataset',
  'axes',
  'at',
  'kind',
  'stored',
  'channel',
  'component',
  'frame',
  'tolerantDecoding',
  'region',
] as const

/** Does the recipe name a plane? A `kind` alone asks for the colors that the picture has. */
function selectsSamples(recipe: ConvertRecipe) {
  return (
    needsValues(recipe) ||
    recipe.dataset !== undefined ||
    recipe.channel !== undefined ||
    recipe.at !== undefined ||
    recipe.axes !== undefined ||
    !!recipe.stored ||
    recipe.frame !== undefined
  )
}

function takesPicture(file: PhotoFile, recipe: ConvertRecipe) {
  return file.codec[sourceFacts]?.display ? !selectsSamples(recipe) : !needsValues(recipe)
}

type Command = 'convert' | 'explain' | 'many'

function checkOptions(options: object, command: Command) {
  const allowed = command === 'many' ? optionNames : [...optionNames]
  if (command === 'convert') allowed.push('sink')
  if (command === 'explain' && 'destination' in options) {
    allowed.push('destination')
    if (
      options.destination !== undefined &&
      options.destination !== 'collect' &&
      options.destination !== 'sink'
    )
      throw invalidInput('Set "destination" to "collect" or "sink".')
  }
  if (command !== 'many' && 'maxManagedBytes' in options) allowed.push('maxManagedBytes')
  if (Object.hasOwn(options, 'dataset'))
    throw invalidInput('Set "dataset" in the recipe, the second argument.')
  checkKeys(options, allowed, 'option')
}

const isChain = (input: unknown): input is Chain =>
  typeof input === 'object' && input !== null && 'file' in input && 'toJSON' in input

async function hasBeside(
  names: readonly string[],
  { companions }: ConvertOptions,
  { beside }: RawFile,
) {
  if (!companions) return beside ? beside(names) : false
  if (!('resolve' in companions)) return companions.some(({ name }) => names.includes(name))
  for (const name of names)
    if (await companions.resolve({ kind: 'relative-name', name })) return true
  return false
}

async function pictureMetadata(
  codec: ImageCodec,
  source: ImageSource,
  limits: PhotoFile['limits'],
  signal: AbortOptions,
): Promise<PhotoMetadata> {
  const facts = codec[sourceFacts]?.picture
  if (facts) return facts(source, imageLimits(limits, codec), signal)
  return codec.metadata(source, imageLimits(limits, codec), signal)
}

/**
 * Recognize a photo from its header. Loading the readers of scientific files would add several MiB
 * to every photo. Returns nothing when the file may hold measured values.
 */
async function quickPhoto(
  file: RawFile,
  options: ConvertOptions,
  formats: Formats,
  signal: AbortOptions,
  enforce?: Budget,
): Promise<PhotoFile | undefined> {
  const { source } = file
  const name = options.name ?? file.name ?? ''
  const limits = inspectionLimits(options.limits)
  let header = await source.read(0, Math.min(headerBytes, source.size), signal)
  const longer = enforce ? 0 : ftypProbeLength(header, source.size)
  if (longer > header.length) header = await source.read(0, longer, signal)
  const supplied = options.codecs?.find(
    (codec) => header.length >= codec.minimumBytes && codec.detect(header),
  )
  const format = recognizeInputFormat(header)?.registeredFormat
  if (enforce) {
    if (format !== 'jpeg') refuse(unknownMemory(enforce, jpegReason))
    reserveHeaders(enforce, jpegHeaders)
  }
  if (!supplied) {
    if (requiresOptIn(format))
      throw unsupportedFormat(
        'HEIC needs an explicit choice, because it can be covered by patents. Import experimentalHeicCodec from purejsimage/codecs/experimental/heic and pass it in "codecs".',
      )
    if (!format) return
  }
  if (format === 'jpeg') {
    if (/\.mrxs$/iu.test(name)) return
    const { probeFlir } = await import('../scientific/formats/flir-probe.ts')
    if ((await probeFlir({ primary: { id: 'primary', source }, ...signal })).confidence) return
  }
  const codec = supplied ?? (format ? await formats.codec(format, 'picture') : undefined)
  if (!codec) return
  if (enforce) {
    if (referenceJpegCodecs.get(codec)?.metadata !== codec.metadata)
      refuse(unknownMemory(enforce, 'Use the reference JPEG codec to bound memory.'))
  }
  validateInputSize(source.size, imageLimits(limits, codec))
  const metadata = await pictureMetadata(codec, source, limits, signal)
  if (holdsValues(metadata, codec)) return
  const placed = photoMapImage(name) && (await hasBeside(worldFileNames(name), options, file))
  return { codec, source, metadata, limits, placed }
}

/** Translate the errors of `inspect` that ask for a choice. */
async function readableError(error: InspectionError) {
  const { code, datasetCount, candidates = [] } = error.inspection
  if (code === 'CHOOSE_DATASET' && !datasetCount)
    return new ImageError(
      'NOT_AN_IMAGE',
      'This file opens, but it holds no image that can be read.',
    )
  if (code === 'CHOOSE_READER') {
    return new ChoiceError(
      code,
      `Several readers accept this file. Set "reader" in the third argument to one of ${candidates.join(', ')}.`,
      candidates.map((reader) => ({ reader })),
    )
  }
  return error
}

/** Every layer aborts the sink when it fails. The caller sees one call, and none after a close. */
function endOnce(sink: ImageSink | EntrySink): ImageSink | EntrySink {
  let ended: Promise<void> | undefined
  const end = {
    async close() {
      await sink.close()
      ended = Promise.resolve()
    },
    abort(reason: unknown) {
      ended ??= sink.abort(reason)
      return ended
    },
  }
  if ('put' in sink) return { ...end, put: (name, bytes) => sink.put(name, bytes) }
  return {
    ...end,
    [sinkSignal]: (signal) => sink[sinkSignal]?.(signal),
    write: (chunk) => sink.write(chunk),
    ...(sink.patch ? { patch: async (offset, bytes) => sink.patch?.(offset, bytes) } : {}),
  }
}

// The outer read cache can survive the codec's own cache. Charge its four slots and
// a replacement, the signature, FLIR probes, two overlapping marker windows, XMP,
// a metadata payload, its reader and the RGB sample saved to report blank images.
export const jpegHeaders = 5 * 262144 + headerBytes + 2 + 8 * 12 + 4 * 65536 + 4096 + 3

export type Budget = Pick<ManagedMemory, 'destination' | 'maxBytes'>

const readerReason = 'There is no managed memory bound for a reader or a chain.'
const urlReason = 'The HTTP cache has no conversion bound. Pass the file bytes instead.'
export const jpegReason = 'The managed memory bound requires JPEG input and JPEG output.'

export function unknownMemory(budget: Budget, reason = readerReason): ManagedMemory {
  return {
    ...budget,
    status: 'unknown',
    buffers: [],
    reason,
  }
}

export function reserveHeaders(budget: Budget, bytes: number) {
  if (budget.maxBytes < bytes)
    refuse({
      ...budget,
      status: 'over',
      buffers: [],
      reason: `Reading the header needs at least ${bytes} bytes. Use explainConvert to get the full bound.`,
    })
}

export function refuse(memory: ManagedMemory): never {
  const { requiredBytes, maxBytes, reason, buffers } = memory
  const collection = buffers.find((b) => b.kind === 'collection')
  const sink = requiredBytes === undefined ? undefined : requiredBytes - (collection?.bytes ?? 0)
  const noneFit = sink !== undefined && sink > maxBytes
  const required = noneFit ? sink : requiredBytes
  const message = noneFit
    ? `No path fits maxManagedBytes (${maxBytes}). A sink needs ${sink} bytes.`
    : reason
  const details = {
    stage: 'plan',
    limit: 'maxManagedBytes',
    unit: 'bytes',
    allowed: maxBytes,
    bytesWritten: 0,
    ...(required === undefined ? {} : { required }),
    ...(collection && sink !== undefined && sink <= maxBytes
      ? { alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: sink }] }
      : {}),
  }
  const code = memory.status === 'over' ? 'LIMIT_EXCEEDED' : 'UNSUPPORTED_OPERATION'
  throw Object.assign(new ImageError(code, message), { details })
}

type Job = Omit<PhotoJob, 'sink'> & Pick<DataRequest, 'sink'>

function photoJob({ sink, ...job }: Job): PhotoJob {
  const file = fileSink(sink)
  return file ? { ...job, sink: file } : job
}

// The size of the input is checked when its route is known. A slide of many GiB is fine as data.
export const anySize = resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER })

/** The bytes of an input that every platform takes. */
export const sourceOf = (input: ImageInput, options: AbortOptions) =>
  createImageSource(input, anySize, options)

/** A single conversion and the input handling shared by all three commands. */
export function createSingleConvert<Source>(
  host: ConvertHost<Source>,
  managed?: typeof import('./photo.ts').convertManagedPhoto,
) {
  /** Open the input once, decide its route and close it again after `use`. */
  const open = <T>(...input: Parameters<typeof openInput<T>>): Promise<T> =>
    cancellable(openInput(...input), input[2].signal)

  async function openInput<T>(
    input: DrawnPage | Source | URL,
    recipes: readonly ConvertRecipe[],
    {
      codecs,
      sink: _sink,
      maxManagedBytes,
      destination: _destination,
      ...options
    }: ExplainConvertOptions & Partial<SinkOptions>,
    use: (place: Place) => Promise<T>,
    enforce?: Budget,
  ): Promise<T> {
    const { signal, reader } = options
    const abort = signal ? { signal } : {}
    const { formats } = await host.platform()
    if (enforce && input instanceof URL) refuse(unknownMemory(enforce, urlReason))
    if (enforce && isDrawnPage(input)) refuse(unknownMemory(enforce))
    if (isDrawnPage(input)) {
      const { withInput } = await import('../inspect/inspect.ts')
      return withInput(
        (await import('../inspect/drawn-page.ts')).pageInput(input),
        options,
        (session) => use({ session, stored: true }),
        await formats.discover(),
      )
    }
    const remote = input instanceof URL ? await host.resolve(input, options) : undefined
    const values = recipes.some(needsValues)
    if (!values && reader === undefined) {
      const file = remote
        ? { source: await sourceOf(remote.input, abort), name: remote.options.name }
        : await host.file(input as Source, abort)
      if (file) {
        const source = bindImageSourceSignal(file.source, signal)
        const settings = codecs ? { ...options, codecs } : options
        const found = await withSourceSession(source, async () => {
          // The outer session owns the source through planning and encoding.
          const scoped =
            maxManagedBytes === undefined
              ? source
              : {
                  size: source.size,
                  read: source.read.bind(source),
                  ...sameSourceBuffers(source),
                }
          const photo = await quickPhoto(
            { ...file, source: scoped },
            settings,
            formats,
            abort,
            enforce,
          )
          return photo && { result: await use({ photo, stored: true }) }
        })
        if (found) return found.result
      }
    }
    if (enforce) refuse(unknownMemory(enforce))
    const { input: source, options: settings } = remote ?? (await host.resolve(input, options))
    const [{ withInput, InspectionError }, discover] = await Promise.all([
      import('../inspect/inspect.ts'),
      formats.discover(),
    ])
    try {
      const execute = async (session: Session) => {
        const { opened, inspection } = session
        if (opened.kind === 'image') {
          const stored = !holdsValues(opened.metadata, opened.codec)
          const photo = {
            ...opened,
            limits: inspection.limits,
            ...(opened.codec[sourceFacts]?.display === 'camera' && reader ? { reader } : {}),
          }
          return use({ session, stored, ...(stored ? { photo } : {}) })
        }
        const { sourceFor } = await import('../inspect/source.ts')
        const raw = bindImageSourceSignal(await sourceFor(source, signal), signal)
        return withSourceSession(raw, async () => {
          const display = asPicture in opened.document
          if (
            display &&
            recipes.every(selectsSamples) &&
            !(opened.samplesArePicture && recipes.some((r) => r.dataset === 0 && !needsValues(r)))
          )
            return use({ session, stored: false })
          const { storedPicture } = await import('./stored-picture.ts')
          const found = await storedPicture(session, recipes, raw, formats, abort)
          return use({
            session,
            stored: found !== undefined && !display,
            ...(found?.file ? { photo: found.file } : {}),
          })
        })
      }
      return await withInput(source, settings, execute, (context, header, names, state) => {
        state.pictureOnly = recipes.every(
          (recipe) =>
            recipe.frame !== undefined &&
            !needsValues(recipe) &&
            !recipe.at &&
            !recipe.axes &&
            recipe.channel === undefined &&
            !recipe.stored &&
            !recipe.dataset,
        )
        return discover(context, header, names, state)
      })
    } catch (error) {
      throw error instanceof InspectionError ? await readableError(error) : error
    }
  }

  /** Check the options and give the parts that every route needs. */
  async function start(options: ExplainConvertOptions & Partial<SinkOptions>, command: Command) {
    checkOptions(options, command)
    const { signal, codecs = [], sink, maxManagedBytes } = options
    const destination =
      command === 'explain' ? (options.destination ?? 'collect') : sink ? 'sink' : 'collect'
    const budget: Budget | undefined =
      maxManagedBytes === undefined
        ? undefined
        : {
            maxBytes: positiveInteger('maxManagedBytes', maxManagedBytes),
            destination,
          }
    throwIfAborted(signal)
    const platform = await host.platform()
    return {
      platform,
      codecs,
      ...(budget ? { budget } : {}),
      ...(sink ? { sink } : {}),
      ...(signal ? { signal } : {}),
    }
  }

  /** The request for the engine, with the image chosen. */
  async function dataRequest(
    { session, stored }: Place,
    recipe: ConvertRecipe,
    job: Job,
  ): Promise<DataRequest> {
    if (!session) throw invalidInput('This file was not opened for its values.')
    const { chooseImage } = await import('./choice.ts')
    const chosen = await chooseImage(session, recipe, job)
    const show =
      stored && recipe.range === undefined && recipe.palette === undefined ? 'stored' : 'range'
    return { ...job, ...chosen, from: { session }, show }
  }

  async function run(place: Place, recipe: ConvertRecipe, job: Job): Promise<Output> {
    if (job.budget) {
      if (!managed)
        refuse(unknownMemory(job.budget, 'Use purejsimage/convert to limit managed memory.'))
      if (!place.photo || !takesPicture(place.photo, recipe)) refuse(unknownMemory(job.budget))
      return managed(place.photo, recipe, photoJob(job), job.budget)
    }
    if (place.photo && takesPicture(place.photo, recipe))
      return (await import('./single-photo.ts')).convertPhoto(place.photo, recipe, photoJob(job))
    const request = await dataRequest(place, recipe, job)
    return (await import('./single-data.ts')).runData(request)
  }

  const chainRequest = (chain: Chain, recipe: ConvertRecipe, job: Job): DataRequest => {
    for (const field of selection)
      if (recipe[field] !== undefined)
        throw invalidInput(
          `"${field}" belongs to the chain. Set it where the chain opens its file.`,
        )
    return { ...job, from: { chain }, recipe, show: 'range', changes: [] }
  }

  return {
    start,
    open,
    dataRequest,
    chainRequest,
    async convert(
      input: ConvertInput<Source>,
      raw: ConvertRecipe,
      options: ConvertOptions & Partial<SinkOptions> = {},
    ): Promise<Output> {
      const sink = options.sink && endOnce(options.sink)
      try {
        const { file, options: merged } = splitPicture<
          DrawnPage | Source | URL | Chain,
          ConvertRecipe
        >(input, raw)
        const recipe = checkRecipe(merged)
        const job = await start(sink ? { ...options, sink } : options, 'convert')
        if (job.budget) {
          if (isChain(file)) refuse(unknownMemory(job.budget))
          // A buffered source can read a full slot for the initial signature.
          reserveHeaders(job.budget, 262144)
        }
        if (isChain(file))
          return await (await import('./single-data.ts')).runData(chainRequest(file, recipe, job))
        return await open(file, [recipe], options, (place) => run(place, recipe, job), job.budget)
      } catch (error) {
        await sink?.abort(error)
        throw error
      }
    },
  }
}

export function createConvert<Source>(host: ConvertHost<Source>) {
  // Keep the pass planner and variants out of the smaller tools entry.
  const { convert, start, open, dataRequest, chainRequest } = createSingleConvert(
    host,
    async (file, recipe, job, budget) =>
      (await import('./photo.ts')).convertManagedPhoto(file, recipe, job, budget),
  )
  return {
    convert,
    async convertMany<K extends string>(
      input: ConvertInput<Source>,
      raw: Readonly<Record<K, ConvertRecipe>>,
      options: Omit<ConvertOptions, 'maxManagedBytes'> = {},
    ): Promise<Record<K, ConvertResult>> {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !Object.keys(raw).length)
        throw invalidInput('Pass named recipes, such as { small: { format: "webp", width: 400 } }.')
      const recipes: Record<string, ConvertRecipe> = {}
      for (const [name, recipe] of Object.entries<ConvertRecipe>(raw)) {
        try {
          recipes[name] = checkRecipe(
            splitPicture<DrawnPage | Source | URL | Chain, ConvertRecipe>(input, recipe).options,
          )
        } catch (error) {
          throw error instanceof ImageError ? invalidInput(`${name}: ${error.message}`) : error
        }
      }
      const job = await start(options, 'many')
      const outputs: Record<string, Output> = {}
      if (isChain(input)) {
        const names = Object.keys(recipes)
        const requests = Object.values(recipes).map((recipe) => chainRequest(input, recipe, job))
        const made = await (await import('./data.ts')).runAll(requests)
        for (const [i, output] of made.entries()) outputs[names[i] ?? ''] = output
      } else {
        await open(
          splitPicture<DrawnPage | Source | URL, ConvertRecipe>(input, {}).file,
          Object.values(recipes),
          options,
          async (place) => {
            const pictures = Object.fromEntries(
              Object.entries(recipes).filter(
                ([, recipe]) => place.photo && takesPicture(place.photo, recipe),
              ),
            )
            if (place.photo && Object.keys(pictures).length) {
              const { convertPhotos } = await import('./photo.ts')
              Object.assign(outputs, await convertPhotos(place.photo, pictures, photoJob(job)))
            }
            const names = Object.keys(recipes).filter((name) => !outputs[name])
            const requests: DataRequest[] = []
            for (const name of names) {
              const recipe = recipes[name]
              if (recipe) requests.push(await dataRequest(place, recipe, job))
            }
            if (!requests.length) return
            const made = await (await import('./data.ts')).runAll(requests)
            for (const [i, output] of made.entries()) outputs[names[i] ?? ''] = output
          },
        )
      }
      const results: Partial<Record<K, ConvertResult>> = {}
      for (const name in raw) {
        const output = outputs[name]
        if (!output?.bytes) throw invalidInput('An output is missing')
        results[name] = { ...output, bytes: output.bytes }
      }
      // Every name was filled above.
      return results as Record<K, ConvertResult>
    },

    async explainConvert(
      input: ConvertInput<Source>,
      raw: ConvertRecipe,
      options: ExplainConvertOptions = {},
    ): Promise<ConvertPlan> {
      const { file, options: merged } = splitPicture<
        DrawnPage | Source | URL | Chain,
        ConvertRecipe
      >(input, raw)
      const recipe = checkRecipe(merged)
      const job = await start(options, 'explain')
      const { explainData } = await import('./data.ts')
      const data = async (request: DataRequest) => {
        const plan = await explainData(request)
        return job.budget ? { ...plan, managedMemory: unknownMemory(job.budget) } : plan
      }
      if (isChain(file)) return data(chainRequest(file, recipe, job))
      return open(file, [recipe], options, async (place) => {
        if (!place.photo || !takesPicture(place.photo, recipe))
          return data(await dataRequest(place, recipe, job))
        const { explainPhoto } = await import('./photo.ts')
        const plan = await explainPhoto(place.photo, recipe, photoJob(job))
        return job.budget && (place.session || file instanceof URL)
          ? {
              ...plan,
              managedMemory: unknownMemory(
                job.budget,
                file instanceof URL ? urlReason : readerReason,
              ),
            }
          : plan
      })
    },
  }
}
