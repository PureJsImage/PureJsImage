import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { Chain } from '../blocks/chain.ts'
import { asPicture, type ImageCodec, sourceFacts } from '../codec.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import { worldFileNames } from '../geo/readers/world-file-names.ts'
import { ftypProbeLength, recognizeInputFormat } from '../input-format.ts'
import { checkKeys } from '../input-keys.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { FormatPlatform, Formats } from '../inspect/formats.ts'
import type { InspectionError, Session } from '../inspect/inspect.ts'
import { imageLimits, inspectionLimits } from '../inspect/limits.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { resolveLimits, validateInputSize } from '../limits.ts'
import { splitPicture } from '../picture.ts'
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
import { ChoiceError } from './choice-error.ts'
import type { DataRequest } from './data.ts'
import { isGray } from './metadata.ts'
import type { PhotoFile, PhotoJob } from './photo.ts'
import { type ConvertRecipe, checkRecipe, needsValues } from './recipe.ts'
import type {
  ConvertFacts,
  ConvertInput,
  ConvertOptions,
  ConvertPlan,
  ConvertResult,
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
  'region',
] as const

function selectsSamples(recipe: ConvertRecipe) {
  return (
    needsValues(recipe) ||
    recipe.dataset !== undefined ||
    recipe.channel !== undefined ||
    recipe.at !== undefined ||
    recipe.axes !== undefined ||
    !!recipe.stored ||
    recipe.frame !== undefined ||
    recipe.kind !== undefined
  )
}

function takesPicture(file: PhotoFile, recipe: ConvertRecipe) {
  return file.codec[sourceFacts]?.display ? !selectsSamples(recipe) : !needsValues(recipe)
}

function checkOptions(options: object, sinks: boolean) {
  const allowed = sinks ? [...optionNames, 'sink'] : optionNames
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

const headerBytes = 2048
// Formats that hold only pictures, so their header settles the route without the readers.
const pictureOnly = [
  'jpeg',
  'png',
  'webp',
  'bmp',
  'gif',
  'ico',
  'avif',
  'jpegxl',
  'hdr',
  'netpbm',
  'tga',
  'qoi',
  'psd',
]

/** Gray with more than 8 bits is measured data. As a picture it would come out almost black. */
const holdsValues = (metadata: PhotoMetadata, codec: ImageCodec) =>
  isGray(metadata) && (metadata.bitDepth ?? 8) > 8 && !codec[sourceFacts]?.grayIsPicture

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
): Promise<PhotoFile | undefined> {
  const { source } = file
  const name = options.name ?? file.name ?? ''
  const limits = inspectionLimits(options.limits)
  let header = await source.read(0, Math.min(headerBytes, source.size), signal)
  const longer = ftypProbeLength(header, source.size)
  if (longer > header.length) header = await source.read(0, longer, signal)
  const supplied = options.codecs?.find(
    (codec) => header.length >= codec.minimumBytes && codec.detect(header),
  )
  const format = recognizeInputFormat(header)?.registeredFormat
  if (!supplied) {
    if (format === 'heif')
      throw unsupportedFormat(
        'HEIC needs an explicit choice, because it can be covered by patents. Import experimentalHeicCodec from purejsimage/codecs/experimental/heic and pass it in "codecs".',
      )
    if (!format || !pictureOnly.includes(format)) return
  }
  if (format === 'jpeg') {
    if (/\.mrxs$/iu.test(name)) return
    const { probeFlir } = await import('../scientific/formats/flir-fff.ts')
    if ((await probeFlir({ primary: { id: 'primary', source }, ...signal })).confidence) return
  }
  const codec = supplied ?? (format ? await formats.codec(format) : undefined)
  if (!codec) return
  validateInputSize(source.size, imageLimits(limits, codec))
  const metadata = await pictureMetadata(codec, source, limits, signal)
  if (holdsValues(metadata, codec)) return
  const placed =
    /\.(?:jpe?g|png)$/iu.test(name) && (await hasBeside(worldFileNames(name), options, file))
  return { codec, source, metadata, limits, placed }
}

const mapReaders = ['purejsimage/tiff', 'purejsimage/jp2', 'purejsimage/geo/world-file']

/**
 * A TIFF or JPEG 2000 with a place on a map opens as data. It is still a picture when it holds
 * colors, a palette, or gray with 8 bits or fewer. `whole` is false when only its reader can make
 * the picture, for example from the smaller copies of a large slide.
 */
async function storedPicture(
  session: Session,
  recipes: readonly ConvertRecipe[],
  source: ImageSource,
  formats: Formats,
  signal: AbortOptions,
): Promise<{ readonly whole: boolean; readonly file?: PhotoFile } | undefined> {
  const { opened, inspection } = session
  if (opened.kind !== 'native') return
  const { document } = opened
  const { datasets, reader } = document
  const display = asPicture in document ? document[asPicture] : undefined
  if (display) {
    const { outputSize } = await import('./size.ts')
    const { limits } = inspection
    const codec = await display((copy, whole) =>
      recipes.every((recipe) => {
        if (recipe.region) return copy.width === whole.width && copy.height === whole.height
        const expected = outputSize(whole, recipe, '#ffffff')
        const actual = outputSize(copy, recipe, '#ffffff')
        return (
          copy.width >= expected.width &&
          copy.height >= expected.height &&
          actual.width === expected.width &&
          actual.height === expected.height
        )
      }),
    )
    const { format } = codec
    try {
      const metadata: PhotoMetadata = await codec.metadata(source, imageLimits(limits, codec), signal)
      const id = metadata.displayId ?? format
      return {
        whole: true,
        file: { codec, metadata, source, limits, reader: `purejsimage/codecs/${id}` },
      }
    } catch (error) {
      if (
        codec[sourceFacts]?.display !== 'camera' &&
        error instanceof ImageError &&
        (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'LIMIT_EXCEEDED')
      )
        return
      throw error
    }
  }
  const [entry] = datasets
  if (!entry) return
  const header = await source.read(0, Math.min(headerBytes, source.size), signal)
  const format = recognizeInputFormat(header)?.registeredFormat
  if (format !== 'tiff' && format !== 'jp2') return
  const codec = await formats.codec(format)
  if (!codec?.createDecoder) return
  const { limits } = inspection
  const codecLimits = imageLimits(limits, codec)
  let metadata: PhotoMetadata
  try {
    metadata = await codec.metadata(source, codecLimits, signal)
  } catch {
    throwIfAborted(signal.signal)
    return
  }
  if (holdsValues(metadata, codec)) return
  if (datasets.length > 1 || !mapReaders.includes(reader.id)) return { whole: false }
  const result = await document.openDataset(entry.id, signal)
  const { descriptor } = 'scientificDataset' in result ? result.scientificDataset : result
  const flat = descriptor.axes.every(
    ({ id, length }) => length === 1 || /^(?:x|y|page|frame)$/iu.test(id),
  )
  if (!flat) return
  if (descriptor.levels.length > 1) return { whole: false }
  try {
    // The codec may not know the compression that the reader knows.
    await codec.createDecoder(source, codecLimits, { colorOutput: 'srgb', ...signal })
  } catch {
    throwIfAborted(signal.signal)
    return { whole: false }
  }
  const placed = descriptor.spatialReference !== undefined
  const picture = { codec, source, metadata, limits, placed }
  return { whole: true, file: { ...picture, reader: `purejsimage/codecs/${format}` } }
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

type Job = Omit<PhotoJob, 'sink'> & Pick<DataRequest, 'sink'>

/** A picture is one file. */
function photoJob({ sink, ...job }: Job): PhotoJob {
  if (!sink) return job
  if ('put' in sink)
    throw invalidInput('A folder takes "ome-zarr" only. A picture is one file, so use a file sink.')
  return { ...job, sink }
}

// The size of the input is checked when its route is known. A slide of many GiB is fine as data.
export const anySize = resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER })

/** The bytes of an input that every platform takes. */
export const sourceOf = (input: ImageInput, options: AbortOptions) =>
  createImageSource(input, anySize, options)

/** Build the functions for one platform. */
export function createConvert<Source>(host: ConvertHost<Source>) {
  /** Open the input once, decide its route and close it again after `use`. */
  async function open<T>(
    input: Source | URL,
    recipes: readonly ConvertRecipe[],
    { codecs, sink: _sink, ...options }: ConvertOptions & Partial<SinkOptions>,
    use: (place: Place) => Promise<T>,
  ): Promise<T> {
    const { signal, reader } = options
    const abort = signal ? { signal } : {}
    const { formats } = await host.platform()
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
          const photo = await quickPhoto({ ...file, source }, settings, formats, abort)
          return photo && { result: await use({ photo, stored: true }) }
        })
        if (found) return found.result
      }
    }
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
          if (display && recipes.every(selectsSamples)) return use({ session, stored: false })
          const found = await storedPicture(session, recipes, raw, formats, abort)
          return use({
            session,
            stored: found !== undefined && !display,
            ...(found?.file ? { photo: found.file } : {}),
          })
        })
      }
      return await withInput(source, settings, execute, discover)
    } catch (error) {
      throw error instanceof InspectionError ? await readableError(error) : error
    }
  }

  /** Check the options and give the parts that every route needs. */
  async function start(options: ConvertOptions & Partial<SinkOptions>, sinks: boolean) {
    checkOptions(options, sinks)
    const { signal, codecs = [], sink } = options
    throwIfAborted(signal)
    const platform = await host.platform()
    return { platform, codecs, ...(sink ? { sink } : {}), ...(signal ? { signal } : {}) }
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
      return (await import('./photo.ts')).convertPhoto(place.photo, recipe, photoJob(job))
    const request = await dataRequest(place, recipe, job)
    return (await import('./data.ts')).runData(request)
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
    async convert(
      input: ConvertInput<Source>,
      raw: ConvertRecipe,
      options: ConvertOptions & Partial<SinkOptions> = {},
    ): Promise<Output> {
      const sink = options.sink && endOnce(options.sink)
      try {
        const { file, options: merged } = splitPicture<Source | URL | Chain, ConvertRecipe>(
          input,
          raw,
        )
        const recipe = checkRecipe(merged)
        const job = await start(sink ? { ...options, sink } : options, true)
        if (isChain(file))
          return await (await import('./data.ts')).runData(chainRequest(file, recipe, job))
        return await open(file, [recipe], options, (place) => run(place, recipe, job))
      } catch (error) {
        await sink?.abort(error)
        throw error
      }
    },

    async convertMany<K extends string>(
      input: ConvertInput<Source>,
      raw: Readonly<Record<K, ConvertRecipe>>,
      options: ConvertOptions = {},
    ): Promise<Record<K, ConvertResult>> {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !Object.keys(raw).length)
        throw invalidInput('Pass named recipes, such as { small: { format: "webp", width: 400 } }.')
      const recipes: Record<string, ConvertRecipe> = {}
      for (const [name, recipe] of Object.entries<ConvertRecipe>(raw)) {
        try {
          recipes[name] = checkRecipe(
            splitPicture<Source | URL | Chain, ConvertRecipe>(input, recipe).options,
          )
        } catch (error) {
          throw error instanceof ImageError ? invalidInput(`${name}: ${error.message}`) : error
        }
      }
      const job = await start(options, false)
      const outputs: Record<string, Output> = {}
      if (isChain(input)) {
        const names = Object.keys(recipes)
        const requests = Object.values(recipes).map((recipe) => chainRequest(input, recipe, job))
        const made = await (await import('./data.ts')).runAll(requests)
        for (const [i, output] of made.entries()) outputs[names[i] ?? ''] = output
      } else {
        await open(
          splitPicture<Source | URL, ConvertRecipe>(input, {}).file,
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
      options: ConvertOptions = {},
    ): Promise<ConvertPlan> {
      const { file, options: merged } = splitPicture<Source | URL | Chain, ConvertRecipe>(
        input,
        raw,
      )
      const recipe = checkRecipe(merged)
      const job = await start(options, false)
      const { explainData } = await import('./data.ts')
      if (isChain(file)) return explainData(chainRequest(file, recipe, job))
      return open(file, [recipe], options, async (place) =>
        place.photo && takesPicture(place.photo, recipe)
          ? (await import('./photo.ts')).explainPhoto(place.photo, recipe, photoJob(job))
          : explainData(await dataRequest(place, recipe, job)),
      )
    },
  }
}
