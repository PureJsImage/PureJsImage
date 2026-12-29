import { type AbortOptions, cancellable, throwIfAborted } from '../abort.ts'
import type { Chain } from '../blocks/chain.ts'
import { asPicture, sourceFacts } from '../codec.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import { photoMapImage, worldFileNames } from '../geo/readers/world-file-names.ts'
import { checkHost, isUrl } from '../host-globals.ts'
import { ftypProbeLength, recognizeInputFormat, requiresOptIn } from '../input-format.ts'
import { checkKeys } from '../input-keys.ts'
import type { FormatPlatform, Formats } from '../inspect/formats.ts'
import type { InspectionError, Session } from '../inspect/inspect.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { resolveLimits, validateInputSize } from '../limits.ts'
import { type DrawnPage, isDrawnPage, splitPicture } from '../picture.ts'
import type { SinkOptions } from '../programs/types.ts'
import { type ImageSink, sinkSignal } from '../sink.ts'
import {
  bindImageSourceSignal,
  createImageSource,
  type ImageInput,
  type ImageSource,
  withSourceSession,
} from '../source.ts'
import type { EntrySink } from '../writers/entries.ts'
import { declaredInput } from './browser-host.ts'
import {
  type Budget,
  checkBudget,
  dataReaderReason,
  Progress,
  photoMemory,
  planDetails,
  readerReason,
  refuse,
  toolsBudget,
  unknownMemory,
  urlReason,
} from './budget.ts'
import { ChoiceError } from './choice-error.ts'
import type { DataRequest } from './data.ts'
import type { PhotoFile, PhotoJob } from './photo.ts'
import {
  type ConvertRecipe,
  checkOutputRecipe,
  checkRecipe,
  fileSink,
  headerBytes,
  holdsValues,
  needsValues,
  openFields,
  optionNames,
  pick,
  singleOptions,
  sourceOptions,
} from './recipe.ts'
import type {
  ConvertFacts,
  ConvertInput,
  ConvertManyPlan,
  ConvertOptions,
  ConvertPixels,
  ConvertPlan,
  ConvertResult,
  ExplainConvertOptions,
} from './types.ts'
import { prepareUpload } from './upload.ts'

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
export interface Place {
  /** Set when the file is a picture that a codec can decode. */
  readonly photo?: PhotoFile
  /** Set when the readers of `inspect` opened the file. */
  readonly session?: Session
  /** Colors, a palette, or gray with 8 bits or fewer: shown without a range. */
  readonly stored: boolean
}

type OpenInput<Source> = DrawnPage | ConvertPixels | Source | URL | ReadableStream<Uint8Array>

const isPixels = (input: unknown): input is ConvertPixels =>
  typeof input === 'object' && input !== null && 'data' in input && !('read' in input)

const isStream = (input: unknown): input is ReadableStream<Uint8Array> =>
  typeof ReadableStream === 'function' && input instanceof ReadableStream

const selection = [...openFields, 'component'] as const

/** Does the recipe name a plane? A `kind` alone asks for the colors that the picture has. */
function selectsSamples(recipe: ConvertRecipe) {
  return (
    needsValues(recipe) ||
    recipe.dataset !== undefined ||
    recipe.frame !== undefined ||
    otherPlane(recipe)
  )
}

function otherPlane({ at, axes, stored, channel }: ConvertRecipe) {
  return at || axes || stored || channel !== undefined
}

export function takesPicture(file: PhotoFile, recipe: ConvertRecipe) {
  return file.codec[sourceFacts]?.display ? !selectsSamples(recipe) : !needsValues(recipe)
}

const convertOptions = [...optionNames, 'sink']

const loadData = () => import('./single-data.ts')

const loadInspection = () => import('../inspect/inspect.ts')

export const isChain = (input: unknown): input is Chain =>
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

/**
 * Recognize a photo from its header. Loading the readers of scientific files would add several MiB
 * to every photo. Returns nothing when the file may hold measured values.
 */
async function quickPhoto(
  file: RawFile,
  options: ConvertOptions,
  formats: Formats,
  signal: AbortOptions,
  memory?: ReturnType<typeof photoMemory>,
): Promise<PhotoFile | undefined> {
  const { source } = file
  const reject = memory?.refuse
  const name = options.name ?? file.name ?? ''
  const limits = inspectionLimits(options.limits)
  let header = await source.read(0, Math.min(headerBytes, source.size), signal)
  const longer = reject ? 0 : ftypProbeLength(header, source.size)
  if (longer > header.length) header = await source.read(0, longer, signal)
  const supplied = options.codecs?.find(
    (codec) => header.length >= codec.minimumBytes && codec.detect(header),
  )
  const recognized = recognizeInputFormat(header)
  const format = recognized?.registeredFormat
  if (!supplied && requiresOptIn(format)) {
    const message =
      'HEIC needs an explicit choice, because it can be covered by patents. Import experimentalHeicCodec from purejsimage/codecs/experimental/heic and pass it in "codecs".'
    memory?.optIn(message)
    throw unsupportedFormat(message)
  }
  if (memory?.checkHeader) await memory.checkHeader(header, limits, recognized, supplied)
  if (!supplied && !format) return
  const codec = supplied ?? (format ? await formats.codec(format, 'picture') : undefined)
  if (!codec) return
  const planner = memory && (await memory.prepare(codec, source, format, limits))
  if (format === 'jpeg') {
    if (/\.mrxs$/iu.test(name)) return
    const { probeFlir } = await import('../scientific/formats/flir-probe.ts')
    if ((await probeFlir({ primary: { id: 'primary', source }, ...signal })).confidence) return
  }
  const resolved = imageLimits(limits, codec)
  if (!reject) validateInputSize(source.size, resolved)
  const picture = codec[sourceFacts]?.picture
  const metadata = picture
    ? await picture(source, resolved, signal)
    : await codec.metadata(source, resolved, signal)
  if (holdsValues(metadata, codec)) return
  const placed = photoMapImage(name) && (await hasBeside(worldFileNames(name), options, file))
  return { codec, source, metadata, limits, placed, ...(planner && { planner }) }
}

/** Translate the errors of `inspect` that ask for a choice. */
function readableError(error: InspectionError) {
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
function endOnce(
  sink: ImageSink | EntrySink,
  onAbort: (reason: unknown) => void,
): ImageSink | EntrySink {
  let ended: Promise<void> | undefined
  const end = {
    async close() {
      await sink.close()
      ended = Promise.resolve()
    },
    abort(reason: unknown) {
      if (ended) return ended
      onAbort(reason)
      // Save the promise before calling abort, even when it throws synchronously.
      ended = Promise.resolve()
        .then(() => sink.abort(reason))
        .catch(() => {})
      return ended
    },
  }
  if ('put' in sink) return { ...end, put: (name, bytes) => sink.put(name, bytes) }
  return {
    ...end,
    write: (chunk) => sink.write(chunk),
    ...(sink.patch ? { patch: async (offset, bytes) => sink.patch?.(offset, bytes) } : {}),
  }
}

export type Job = Omit<PhotoJob, 'sink'> & Pick<DataRequest, 'sink'>

export function photoJob({ sink, ...job }: Job): PhotoJob {
  const file = fileSink(sink)
  return file ? { ...job, sink: file } : job
}

// The size of the input is checked when its route is known. A slide of many GiB is fine as data.
export const anySize = resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER })

/** The bytes of an input that every platform takes. */
export const sourceOf = (input: ImageInput, options: AbortOptions) =>
  createImageSource(input, anySize, options)

function fullOptions(
  input: unknown,
  options: ConvertOptions & Partial<SinkOptions>,
  destination: Budget['destination'] | undefined,
  recipes: readonly ConvertRecipe[],
) {
  const { sink, describe, verify } = options
  if (describe !== undefined && typeof describe !== 'boolean')
    throw invalidInput('Set "describe" to true or false.')
  if (verify !== undefined && typeof verify !== 'boolean')
    throw invalidInput('Set "verify" to true or false.')
  const budget = checkBudget(options, destination ?? (sink ? 'sink' : 'collect'))
  if (verify && (sink || destination === 'sink')) {
    const message = 'To verify the file, collect its bytes without a sink.'
    if (!budget) throw invalidInput(message)
    throw new ImageError('INVALID_INPUT', message, {
      details: { ...planDetails(budget), alternatives: [{ change: 'collect', sameOutput: true }] },
    })
  }

  const upload = describe || verify || recipes.some((r) => r.metadata || r.color)
  return {
    ...(describe && { describe, declared: declaredInput(input, options.name) }),
    ...(verify && { verify }),
    ...(budget && { budget }),
    ...(upload && { prepareUpload }),
  }
}

/** A single conversion and the input handling shared by all three commands. */
export function createSingleConvert<Source>(
  host: ConvertHost<Source>,
  full?: {
    readonly validate: typeof checkRecipe
    readonly setup: typeof fullOptions
    readonly managed: typeof photoMemory
    readonly progress: (options: ConvertOptions & Partial<SinkOptions>) => Progress | undefined
    readonly options: readonly string[]
  },
) {
  const validate = full?.validate ?? checkOutputRecipe
  const allowed = full?.options ?? singleOptions

  /** Open the input once, decide its route and close it again after `use`. */
  const open = <T>(...input: Parameters<typeof openInput<T>>): Promise<T> =>
    cancellable(openInput(...input), input[2].signal).catch((error) => {
      checkHost(error)
      throw error
    })

  async function openInput<T>(
    input: OpenInput<Source>,
    recipes: readonly ConvertRecipe[],
    supplied: ExplainConvertOptions & Partial<SinkOptions>,
    use: (place: Place) => Promise<T>,
    memory?: ReturnType<typeof photoMemory>,
  ): Promise<T> {
    if (isStream(input)) throw invalidInput('Set "inputBytes" for a stream.')
    const options = pick(supplied, sourceOptions)
    const { signal, reader } = options
    const abort = memory?.directBlob
      ? { ...pick(options, ['signal']), buffering: 'none' as const }
      : pick(options, ['signal'])
    const { formats } = await host.platform()
    memory?.checkInput?.(input)
    if (isPixels(input)) {
      const { pixelPhoto } = await import('./pixels.ts')
      const photo = await pixelPhoto(input, inspectionLimits(options.limits))
      // The TIFF sample writer consumes a session. Reuse the raw reader.
      if (recipes.some((r) => r.format === 'tiff' && r.background === 'transparent'))
        return (await loadInspection()).withInput(
          photo.source,
          options,
          (session) => use({ session, photo, stored: true }),
          async () => ({ kind: 'image', ...photo }),
        )
      return use({ photo, stored: true })
    }
    if (isDrawnPage(input)) {
      const { withInput } = await loadInspection()
      return withInput(
        (await import('../inspect/drawn-page.ts')).pageInput(input),
        options,
        (session) => use({ session, stored: true }),
        await formats.discover(),
      )
    }
    const remote = isUrl(input) ? await host.resolve(input, options) : undefined
    if (!recipes.some(needsValues) && reader === undefined) {
      const bytes = remote?.input ?? memory?.input
      const file = bytes
        ? { source: await sourceOf(bytes, abort), name: remote?.options.name }
        : await host.file(input as Source, abort)
      if (file) {
        const source = bindImageSourceSignal(file.source, signal)
        const found = await withSourceSession(memory?.caller ?? source, async () => {
          const photo = await quickPhoto(
            { ...file, source: memory?.scope(source) ?? source },
            supplied,
            formats,
            abort,
            memory,
          )
          return photo && { result: await use({ photo, stored: true }) }
        })
        if (found) return found.result
      }
    }
    const { input: source, options: settings } = remote ?? (await host.resolve(input, options))
    memory?.refuse?.()
    const [{ withInput, InspectionError }, discover] = await Promise.all([
      loadInspection(),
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
            !otherPlane(recipe) &&
            !recipe.dataset,
        )
        return discover(context, header, names, state)
      })
    } catch (error) {
      throw error instanceof InspectionError ? readableError(error) : error
    }
  }

  /** Check the options and give the parts that every route needs. */
  async function start(
    input: unknown,
    options: ConvertOptions & Partial<SinkOptions>,
    names: readonly string[],
    recipes: readonly ConvertRecipe[],
    destination?: Budget['destination'],
  ) {
    if (Object.hasOwn(options, 'dataset'))
      throw invalidInput('Set "dataset" in the recipe, the second argument.')
    checkKeys(options, names, 'option')
    const { signal, codecs = [] } = options
    const settings = full?.setup(input, options, destination, recipes)
    throwIfAborted(signal)
    return {
      platform: await host.platform(),
      ...settings,
      codecs,
      ...pick(options, ['sink', 'signal']),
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
    if (place.photo && takesPicture(place.photo, recipe))
      return (await import('./single-photo.ts')).convertPhoto(place.photo, recipe, photoJob(job))
    const request = await dataRequest(place, recipe, job)
    return (await loadData()).runData(request)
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
      const progress = full?.progress(options)
      // Cancellation during cleanup must not replace the failure that started it.
      let first: { reason: unknown } | undefined
      const sink =
        options.sink &&
        endOnce(progress?.watchSink(options.sink) ?? options.sink, (reason) => {
          if (!options.signal?.aborted) first = { reason }
        })
      try {
        // Still pictures can go straight to the executor without calling Image.toSink.
        if (options.signal && options.sink && 'write' in options.sink)
          options.sink[sinkSignal]?.(options.signal)
        const { file, options: merged } = splitPicture<OpenInput<Source> | Chain, ConvertRecipe>(
          input,
          raw,
        )
        const recipe = validate(merged)
        if (!full && options.maxManagedBytes !== undefined) toolsBudget(options.maxManagedBytes)
        const recipes = [recipe]
        const job = await start(file, sink ? { ...options, sink } : options, allowed, recipes)
        const memory = job.budget && full?.managed(job.budget, file, progress)
        if (isChain(file)) return await (await loadData()).runData(chainRequest(file, recipe, job))
        const execute = memory?.convert ?? run
        return await open(file, recipes, options, (place) => execute(place, recipe, job), memory)
      } catch (caught) {
        const cause = first && caught === options.signal?.reason ? first.reason : caught
        const error = progress && cause !== options.signal?.reason ? progress.report(cause) : cause
        await sink?.abort(error)
        checkHost(error)
        throw error
      }
    },
  }
}

export function createConvert<Source>(host: ConvertHost<Source | ImageSource>) {
  const explainOptions = [...optionNames, 'destination']
  // Keep the byte count, the pass planner and variants out of the smaller tools entry.
  const { convert, start, open, dataRequest, chainRequest } = createSingleConvert(host, {
    validate: checkRecipe,
    setup: fullOptions,
    managed: photoMemory,
    progress: (options) =>
      options.sink && options.maxManagedBytes !== undefined ? new Progress() : undefined,
    options: convertOptions,
  })
  type Input = ConvertInput<Source | ImageSource>
  function named(input: Input, raw: Readonly<Record<string, ConvertRecipe>>) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !Object.keys(raw).length)
      throw invalidInput('Pass named recipes, such as { small: { format: "webp", width: 400 } }.')
    const recipes: Record<string, ConvertRecipe> = Object.create(null)
    for (const [name, recipe] of Object.entries<ConvertRecipe>(raw)) {
      try {
        recipes[name] = checkRecipe(
          splitPicture<OpenInput<Source | ImageSource> | Chain, ConvertRecipe>(input, recipe)
            .options,
        )
      } catch (error) {
        throw error instanceof ImageError ? invalidInput(`${name}: ${error.message}`) : error
      }
    }
    const file = isChain(input)
      ? input
      : splitPicture<OpenInput<Source | ImageSource>, ConvertRecipe>(input, {}).file
    return { file, recipes }
  }

  function planned<T>(
    file: ReturnType<typeof named>['file'],
    recipes: Record<string, ConvertRecipe>,
    job: Job,
    options: ConvertOptions,
    budget: Budget,
    explain: boolean,
    use: (plan: Awaited<ReturnType<typeof import('./managed.ts').managedMany>>) => Promise<T>,
    data?: (place?: Place) => Promise<T>,
  ) {
    if (isChain(file)) {
      if (data && !job.budget) return data()
      refuse(budget)
    }
    const all = Object.values(recipes)
    return open(
      file,
      all,
      options,
      async (place) => {
        if (!place.photo || !all.every((r) => place.photo && takesPicture(place.photo, r))) {
          if (data && !job.budget) return data(place)
          refuse(budget, dataReaderReason(place))
        }
        const { managedMany } = await import('./managed.ts')
        return use(await managedMany(place.photo, recipes, photoJob(job), budget, explain))
      },
      explain ? photoMemory(undefined, file, undefined, job.budget) : photoMemory(budget, file),
    )
  }
  const entry = {
    async explainConvertMany(
      input: Input,
      raw: Readonly<Record<string, ConvertRecipe>>,
      options: ConvertOptions = {},
    ): Promise<ConvertManyPlan> {
      const { file, recipes } = named(input, raw)
      if (isStream(file)) {
        const { withResources } = await import('./managed.ts')
        return withResources(file, Object.values(recipes), options, true, (source, settings) =>
          entry.explainConvertMany(source, recipes, settings),
        )
      }
      const job = await start(file, options, optionNames, Object.values(recipes))
      const budget =
        job.budget ?? ({ destination: 'collect', maxBytes: Number.MAX_SAFE_INTEGER } as const)
      const data = async (place?: Place): Promise<ConvertManyPlan> => {
        const { explainData } = await import('./data.ts')
        const outputs: Record<string, ConvertPlan> = Object.create(null)
        const reason = place ? dataReaderReason(place) : readerReason()
        const passes = []
        for (const [name, recipe] of Object.entries(recipes)) {
          let output: ConvertPlan
          if (isChain(file)) output = await explainData(chainRequest(file, recipe, job))
          else if (place?.photo && takesPicture(place.photo, recipe)) {
            const { explainPhoto } = await import('./photo.ts')
            output = await explainPhoto(place.photo, recipe, photoJob(job))
          } else if (place) output = await explainData(await dataRequest(place, recipe, job))
          else throw invalidInput('This file was not opened for its values.')
          outputs[name] = output
          passes.push({
            outputs: [name],
            scaleDenominators: [output.reads.scaleDenominator],
            retained: [],
            purpose: 'Render the selected image.',
          })
        }
        return {
          outputs,
          managedMemory: unknownMemory(budget, reason),
          strategy: { passes, repeat: 'none', reason },
        }
      }
      return planned(file, recipes, job, options, budget, true, async (result) => result.plan, data)
    },

    convert(
      input: ConvertInput<Source>,
      recipe: ConvertRecipe,
      options: ConvertOptions & Partial<SinkOptions> = {},
    ) {
      if (!options.memoryBudget && !isStream(input)) return convert(input, recipe, options)
      return import('./managed.ts').then(({ withResources }) =>
        withResources(input, [recipe], options, false, (file, settings) =>
          convert(file, recipe, settings),
        ),
      )
    },
    async convertMany<K extends string>(
      input: ConvertInput<Source | ImageSource>,
      raw: Readonly<Record<K, ConvertRecipe>>,
      options: ConvertOptions = {},
    ): Promise<Record<K, ConvertResult>> {
      const { file, recipes } = named(input, raw)
      if (options.memoryBudget || isStream(input)) {
        const { withResources } = await import('./managed.ts')
        return withResources(input, Object.values(recipes), options, false, (source, settings) =>
          entry.convertMany(source, raw, settings),
        )
      }
      const job = await start(file, options, optionNames, Object.values(recipes))
      const outputs: Record<string, Output> = {}
      if (job.budget) {
        Object.assign(
          outputs,
          await planned(file, recipes, job, options, job.budget, false, (result) => result.run()),
        )
      } else if (isChain(file)) {
        const names = Object.keys(recipes)
        const requests = Object.values(recipes).map((recipe) => chainRequest(file, recipe, job))
        const made = await (await import('./data.ts')).runAll(requests)
        for (const [i, output] of made.entries()) outputs[names[i] ?? ''] = output
      } else {
        await open(file, Object.values(recipes), options, async (place) => {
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
        })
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
      input: ConvertInput<Source | ImageSource>,
      raw: ConvertRecipe,
      options: ExplainConvertOptions = {},
    ): Promise<ConvertPlan> {
      if (isStream(input)) {
        const { withResources } = await import('./managed.ts')
        return withResources(input, [raw], options, true, (file, settings) =>
          entry.explainConvert(file, raw, settings),
        )
      }
      const { file, options: merged } = splitPicture<
        OpenInput<Source | ImageSource> | Chain,
        ConvertRecipe
      >(input, raw)
      const recipe = checkRecipe(merged)
      const { destination } = options
      if (destination !== undefined && destination !== 'collect' && destination !== 'sink')
        throw invalidInput('Set "destination" to "collect" or "sink".')
      const job = await start(file, options, explainOptions, [recipe], destination ?? 'collect')
      const { explainData } = await import('./data.ts')
      const data = async (request: DataRequest, reason?: string) => {
        const plan = await explainData(request)
        return job.budget ? { ...plan, managedMemory: unknownMemory(job.budget, reason) } : plan
      }
      if (isChain(file)) return data(chainRequest(file, recipe, job))
      const explain = async (place: Place) => {
        if (!place.photo || !takesPicture(place.photo, recipe)) {
          const reason = job.budget ? dataReaderReason(place) : undefined
          return data(await dataRequest(place, recipe, job), reason)
        }
        const { explainPhoto } = await import('./photo.ts')
        const plan = await explainPhoto(place.photo, recipe, photoJob(job))
        return job.budget && (place.session || isUrl(file))
          ? {
              ...plan,
              managedMemory: unknownMemory(
                job.budget,
                isUrl(file) ? urlReason : readerReason(place.photo.codec.format),
              ),
            }
          : plan
      }
      return open(
        file,
        [recipe],
        options,
        explain,
        job.budget && photoMemory(undefined, file, undefined, job.budget),
      )
    },
  }
  return entry
}
