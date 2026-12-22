import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { ImageCodec, ImageEncoder } from '../codec.ts'
import {
  type CachedRows,
  type Candidate,
  captureRows,
  deliver,
  findQuality,
  TrialSink,
} from '../encode-trials.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { imageExecutionPlanInput, observeVariant } from '../execution-plan-contract.ts'
import {
  createImageLibraryForPlatform,
  type Image,
  type ImageLibrary,
  type ImagePlatform,
} from '../image-core.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import { imageCodec } from '../inspect/image-codec.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import type {
  AvifEncodeOptions,
  Background,
  CropOptions,
  JpegEncodeOptions,
  WebpEncodeOptions,
} from '../pipeline.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import type { Change, PictureFormat } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageInput, type ImageSource, readExactly } from '../source.ts'
import type { ImageVariant } from '../variants.ts'
import { type Held, heldMetadata, mayHoldPosition } from './metadata.ts'
import {
  byteLimit,
  type ConvertRecipe,
  defaultQuality,
  isPictureFormat,
  toProgram,
} from './recipe.ts'
import { change, count, dimensions, formatName, metadataChanges } from './report.ts'
import { SeenRows, watched } from './rows.ts'
import { exactSize, type OutputSize, outputSize } from './size.ts'
import type { ConvertFacts, ConvertPlan } from './types.ts'

export type ConvertPlatform = ImagePlatform<ImageInput, Uint8Array>
type Library = ImageLibrary<ImageInput, Uint8Array>
type Picture = Image<ImageInput, Uint8Array>

/** An open file that a picture codec reads. */
export interface PhotoFile {
  readonly codec: ImageCodec
  readonly source: ImageSource
  readonly metadata: PhotoMetadata
  readonly limits: Required<InspectionLimits>
  /** The file has a place on a map, in its own tags or in a file next to it. */
  readonly placed?: boolean
}

export interface PhotoJob extends AbortOptions {
  readonly platform: ConvertPlatform
  readonly codecs: readonly ImageCodec[]
  readonly sink?: ImageSink
}

interface Encoding {
  readonly format: PictureFormat
  /** Missing for formats and modes without loss. */
  readonly quality?: number
  readonly lossless?: true
}

/** Everything that the headers and the recipe decide together. */
interface Plan {
  readonly file: PhotoFile
  readonly recipe: ConvertRecipe
  readonly frame: number
  readonly frames: number
  /** Keep every frame of an animation. */
  readonly animated: boolean
  readonly geometry: ReturnType<typeof photoGeometry>
  /** The upright rectangle to keep. */
  readonly area: CropOptions
  readonly size: OutputSize
  readonly hasAlpha: boolean
  readonly background: Background
  readonly limit: number
  readonly signal: { readonly signal?: AbortSignal }
}

interface Written {
  readonly encoding: Encoding
  readonly size: OutputSize
  readonly length: number
  readonly bytes?: Uint8Array
  readonly seen?: SeenRows
}

const lossyFormats: readonly PictureFormat[] = ['jpeg', 'webp', 'avif']
const animatedFormats: readonly PictureFormat[] = ['gif', 'webp', 'png', 'avif']
/** Above this share of repeated pixels, the image is a screenshot, a drawing or a logo. */
const flatShare = 0.5
/** Below this quality, a smaller picture looks better than more loss. */
const lowestQuality = 50
const smallestSide = 32
const cacheBytes = 8 * 1024 * 1024

// A receiver with a list of formats takes still pictures, so only one named format keeps frames.
const isAnimated = ({ codec, metadata }: PhotoFile, { format, accept, frame }: ConvertRecipe) =>
  frame === undefined &&
  animatedFormats.some((name) => name === (format ?? (accept?.length === 1 && accept[0]))) &&
  codec.createAnimationDecoder !== undefined &&
  (metadata.frames ?? 1) > 1

async function planPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  { signal }: AbortOptions,
): Promise<Plan> {
  const { codec, source, metadata, limits } = file
  const { dataset, axes, at, channel, region, frame = 0 } = recipe
  if (dataset)
    throw invalidInput('This file holds one picture. Set "dataset" to 0 or leave it out.')
  if (axes || at || channel !== undefined)
    throw invalidInput(
      'This file is a picture, without other axes. Choose with "frame" and "region".',
    )
  const { frames = 1 } = metadata
  if (frame >= frames)
    throw invalidInput(
      frames === 1
        ? 'This file has one frame. Set "frame" to 0 or leave it out.'
        : `"frame" is ${frame}. Use 0 to ${frames - 1}.`,
    )
  if (metadata.unsupportedPreview) throw unsupportedOperation(metadata.unsupportedPreview)
  // TIFF pages may carry different sizes and orientation tags.
  const page =
    frame > 0 && codec.format === 'tiff'
      ? await codec.metadata(source, imageLimits(limits, codec.format), {
          frame,
          ...(signal ? { signal } : {}),
        })
      : metadata
  const issue = imageConstraint(page, limits)
  if (issue) throw limitExceeded(issue)
  const geometry = photoGeometry(page)
  const { width, height } = geometry
  const area = region ?? { x: 0, y: 0, width, height }
  if (area.x + area.width > width || area.y + area.height > height)
    throw invalidInput(
      `"region" reaches ${count(area.x + area.width)} x ${count(area.y + area.height)}, outside the picture of ${count(width)} x ${count(height)} upright pixels.`,
    )
  // `checkRecipe` only lets colors such as "#ffffff" through.
  const background: Background = `#${recipe.background?.slice(1) ?? 'ffffff'}`
  return {
    file,
    recipe,
    frame,
    frames,
    animated: isAnimated(file, recipe),
    geometry,
    area,
    size: outputSize(area, recipe, background),
    hasAlpha: page.hasAlpha,
    background,
    limit: byteLimit(recipe),
    signal: signal ? { signal } : {},
  }
}

async function outputCodec(format: PictureFormat, codecs: readonly ImageCodec[]) {
  const codec = codecs.find((item) => item.format === format) ?? (await imageCodec(format))
  if (!codec) throw unsupportedOperation(`There is no ${formatName(format)} encoder.`)
  return codec
}

/** The picture as displayed: the region cut out and turned upright. */
async function openPicture(plan: Plan, formats: readonly PictureFormat[], job: PhotoJob) {
  const { file, recipe, frame, frames, animated, geometry, hasAlpha, signal } = plan
  const { codec, source, limits, metadata } = file
  const others = formats.filter((format) => format !== codec.format)
  const outputs = await Promise.all(others.map((format) => outputCodec(format, job.codecs)))
  const library: Library = createImageLibraryForPlatform([codec, ...outputs], job.platform)
  const jpegXl = codec.format === 'jpegxl'
  let image: Picture = await library.open(source, {
    limits: imageLimits(limits, codec.format),
    colorOutput: 'srgb',
    ...(jpegXl && hasAlpha ? { alphaOutput: 'straight' } : {}),
    ...(animated ? { animated } : frames > 1 || metadata.animation ? { frame } : {}),
    ...signal,
  })
  if (recipe.region) image = image.crop(geometry.stored(recipe.region))
  image = image.autoOrient()
  // JPEG XL samples do not have to fill whole bytes.
  return jpegXl ? image.convertPixelFormat({ format: hasAlpha ? 'rgba8' : 'rgb8' }) : image
}

type EncoderChoice =
  | { readonly format: 'jpeg'; readonly options: JpegEncodeOptions }
  | { readonly format: 'webp'; readonly options: WebpEncodeOptions }
  | { readonly format: 'avif'; readonly options: AvifEncodeOptions }
  | { readonly format: 'png'; readonly options: Readonly<Record<string, never>> }

const encoderChoice = (
  { format, quality = 100, lossless }: Encoding & { format: Exclude<PictureFormat, 'gif'> },
  { hasAlpha, background }: Plan,
): EncoderChoice =>
  format === 'jpeg'
    ? { format, options: { quality, ...(hasAlpha ? { background } : {}) } }
    : format === 'webp'
      ? { format, options: lossless ? { lossless } : { quality } }
      : format === 'avif'
        ? { format, options: lossless ? { lossless: 'rgb' } : { quality } }
        : { format, options: {} }

function encode(image: Picture, encoding: Encoding, plan: Plan): Picture {
  const { format } = encoding
  if (format === 'gif') return image.gif()
  const choice = encoderChoice({ ...encoding, format }, plan)
  switch (choice.format) {
    case 'jpeg':
      return image.jpeg(choice.options)
    case 'webp':
      return image.webp(choice.options)
    case 'avif':
      return image.avif(choice.options)
    default:
      return image.png()
  }
}

/** Opens but never feeds an encoder, to look at the pixels only. */
const unused = (encoder: ImageEncoder): ImageEncoder => ({
  async write() {},
  async finish() {
    await encoder.abort?.(new Error('Only the pixels were needed'))
  },
  async abort(reason) {
    await encoder.abort?.(reason)
  },
})

/** Decodes and resizes once, then writes the same rows again for each further quality. */
class Renderer {
  readonly plan: Plan
  readonly image: Picture
  readonly size: OutputSize
  seen: SeenRows | undefined
  #rows: CachedRows | undefined

  constructor(plan: Plan, image: Picture, size: OutputSize) {
    this.plan = plan
    this.size = size
    this.image = size.resize ? image.resize(size.resize) : image
  }

  /** Look at the pixels without writing a file. */
  measure(encoding: Encoding) {
    return this.#decode(encoding, new TrialSink(0), true, true)
  }

  async write(encoding: Encoding, sink: ImageSink, keep: boolean) {
    if (this.plan.animated) {
      await encode(this.image, encoding, this.plan).toSink(sink, this.plan.signal)
      return
    }
    if (!this.#rows) return this.#decode(encoding, sink, keep, false)
    const { request, pixels } = this.#rows
    const { signal } = this.plan.signal
    const { context } = encode(this.image, encoding, this.plan)[imageExecutionPlanInput]()
    const binding = context.registry.getPixelOutput(encoding.format)
    const { options } = request
    if (!binding?.codec.createEncoder || !options || typeof options !== 'object')
      throw invalidInput('Invalid encoder options')
    const encoder = await binding.encoder(binding.codec.createEncoder).call(binding.codec, sink, {
      ...request,
      options: encoding.quality === undefined ? options : { ...options, quality: encoding.quality },
    })
    try {
      throwIfAborted(signal)
      await encoder.write(pixels)
      throwIfAborted(signal)
      await encoder.finish()
    } catch (error) {
      await encoder.abort?.(error)
      throw error
    }
  }

  async #decode(encoding: Encoding, sink: ImageSink, keep: boolean, only: boolean) {
    const { executePipeline } = await import('../executor.ts')
    const { context, operations } = encode(this.image, encoding, this.plan)[
      imageExecutionPlanInput
    ]()
    let rows: CachedRows | undefined
    await executePipeline(context, operations, sink, this.plan.signal, (encoder, request) => {
      const { width, height, pixelFormat } = request
      const stride = width * pixelBytesPerPixel(pixelFormat)
      let target = only ? unused(encoder) : encoder
      if (keep && stride * height <= cacheBytes) {
        const data = new Uint8Array(stride * height)
        const pixels = { x: 0, y: 0, width, height, format: pixelFormat, stride, data }
        rows = { request, pixels }
        target = captureRows(target, pixels)
      }
      this.seen = new SeenRows(request, only)
      return watched(target, this.seen)
    })
    this.#rows = rows
  }
}

const pictureFormat = ({ format }: ConvertRecipe) =>
  format && isPictureFormat(format) ? format : undefined

const encodingFor = (format: PictureFormat, { quality, lossless }: ConvertRecipe): Encoding => {
  const fallback = defaultQuality[format]
  if (fallback === undefined) return { format }
  return lossless ? { format, lossless } : { format, quality: quality ?? fallback }
}

/** The formats to try, best first. Without `seen`, the picture is taken for an opaque photo. */
function encodings(plan: Plan, seen?: SeenRows): Encoding[] {
  const { recipe } = plan
  const { accept = [], lossless } = recipe
  const format = pictureFormat(recipe)
  if (format) return [encodingFor(format, recipe)]
  const lossy = lossless ? [] : accept.filter((name) => lossyFormats.includes(name))
  const exact: Encoding[] = [
    ...(accept.includes('png') ? [{ format: 'png' as const }] : []),
    ...(accept.includes('webp') ? [{ format: 'webp' as const, lossless: true as const }] : []),
  ]
  if (!exact.length && lossless && accept.includes('avif'))
    exact.push({ format: 'avif', lossless: true })
  const see = seen?.transparent ?? false
  const clear = lossy.filter((name) => !see || name !== 'jpeg').map((f) => encodingFor(f, recipe))
  const filled = lossy.filter((name) => see && name === 'jpeg').map((f) => encodingFor(f, recipe))
  const list =
    (seen?.repeated ?? 0) > flatShare
      ? [...exact, ...clear, ...filled]
      : [...clear, ...exact, ...filled]
  // GIF has 256 colors, so it is only used when nothing else is accepted.
  return list.length ? list : [{ format: 'gif' }]
}

interface Attempt {
  readonly encoding: Encoding
  readonly bytes: number
  readonly width: number
  readonly height: number
}

async function writeWithinLimit(plan: Plan, job: PhotoJob): Promise<Written> {
  const { recipe, limit, size, hasAlpha } = plan
  const { signal } = plan.signal
  const { accept = [], lossless, fit = 'inside' } = recipe
  const attempts: Attempt[] = []
  const images = new Map<PictureFormat, Picture>()
  const renderer = async (format: PictureFormat, target: OutputSize) => {
    const image = images.get(format) ?? (await openPicture(plan, [format], job))
    images.set(format, image)
    return new Renderer(plan, image, target)
  }

  /** The best quality that fits, if any does. */
  const fitQuality = async (
    encoding: Encoding,
    rendered: Renderer,
  ): Promise<Written | undefined> => {
    const { width, height } = rendered.size
    const attempt = async (quality: number): Promise<Candidate> => {
      throwIfAborted(signal)
      const file = new TrialSink(limit)
      const used = encoding.quality === undefined ? encoding : { ...encoding, quality }
      await rendered.write(used, file, limit < Infinity)
      attempts.push({ encoding: used, bytes: file.bytes, width, height })
      return { file, quality, width, height }
    }
    const { quality } = encoding
    const lowest = fit === 'inside' ? Math.min(lowestQuality, quality ?? 100) : 1
    const best =
      quality === undefined
        ? await attempt(100)
        : await findQuality(attempt, limit, lowest, quality, 12, 0)
    if (!best || best.file.bytes > limit) return
    const bytes = await deliver(best.file, job.sink, signal)
    return {
      encoding: quality === undefined ? encoding : { ...encoding, quality: best.quality },
      size: rendered.size,
      length: best.file.bytes,
      ...(bytes ? { bytes } : {}),
      ...(rendered.seen ? { seen: rendered.seen } : {}),
    }
  }

  // Look at the pixels first when they decide which format comes first.
  let list = encodings(plan)
  let measured: Renderer | undefined
  const [first] = list
  const mixed =
    (!lossless && accept.includes('png') && accept.length > 1) ||
    (hasAlpha && accept.includes('jpeg') && accept.length > 1)
  if (first && mixed) {
    measured = await renderer(first.format, size)
    await measured.measure(first)
    list = encodings(plan, measured.seen)
  }
  for (const encoding of list) {
    const reuse = measured && encoding.format === first?.format && !encoding.lossless
    const rendered = reuse && measured ? measured : await renderer(encoding.format, size)
    const written = await fitQuality(encoding, rendered)
    if (written) return written
  }
  measured = undefined

  // Quality could not go lower. Make the picture smaller, but only when the size is a maximum.
  const smallest = () => attempts.reduce((best, item) => (item.bytes < best.bytes ? item : best))
  if (fit === 'inside') {
    const { encoding } = smallest()
    const wanted = list.find(
      (item) => item.format === encoding.format && item.lossless === encoding.lossless,
    )
    let last = smallest()
    while (wanted && Math.max(last.width, last.height) > smallestSide) {
      const factor = Math.max(
        smallestSide / Math.max(last.width, last.height),
        Math.min(0.9, 0.97 * Math.sqrt(limit / last.bytes)),
      )
      const width = Math.max(1, Math.round(last.width * factor))
      const height = Math.max(1, Math.round((width * size.height) / size.width))
      const from = attempts.length
      const target = exactSize({ width, height })
      const written = await fitQuality(wanted, await renderer(wanted.format, target))
      if (written) return written
      last = attempts.slice(from).reduce((best, item) => (item.bytes < best.bytes ? item : best))
    }
  }
  const { encoding, bytes, ...reached } = smallest()
  const quality = encoding.quality === undefined ? '' : ` at quality ${encoding.quality}`
  throw limitExceeded(
    `No file fits in ${count(limit)} bytes. The smallest was ${count(bytes)} bytes: ${formatName(encoding.format)}${quality}, ${dimensions(reached)} pixels. ${
      fit === 'inside' ? 'Raise the limit.' : 'Raise the limit, or set a smaller width and height.'
    }`,
  )
}

async function writePhoto(plan: Plan, job: PhotoJob): Promise<Written> {
  const { recipe, limit, size } = plan
  const format = pictureFormat(recipe)
  if (!format || limit < Infinity) return writeWithinLimit(plan, job)
  const encoding = encodingFor(format, recipe)
  const rendered = new Renderer(plan, await openPicture(plan, [format], job), size)
  const output = job.sink ? undefined : job.platform.createCollectedOutput()
  const sink = job.sink ?? output?.sink
  if (!sink) throw invalidInput('There is no output')
  let length = 0
  await rendered.write(
    encoding,
    {
      write(chunk) {
        length += chunk.length
        return sink.write(chunk)
      },
      close: () => sink.close(),
      abort: (reason) => sink.abort(reason),
    },
    false,
  )
  const bytes = output?.result()
  return {
    encoding,
    size,
    length,
    ...(bytes ? { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) } : {}),
    ...(rendered.seen ? { seen: rendered.seen } : {}),
  }
}

/** Bits of the stored samples. BMP, ICO and TGA give the bits of a whole pixel instead. */
const storedBits = ({ format, bitDepth = 8, channelBitDepths }: PhotoMetadata) =>
  ['bmp', 'ico', 'tga'].includes(format) ? 8 : Math.max(bitDepth, ...(channelBitDepths ?? []))

/** What the headers alone tell about the loss. */
function plannedChanges(plan: Plan, held: Held): Change[] {
  const { file, frame, frames, animated, geometry } = plan
  return [
    ...(geometry.orientation > 1
      ? [
          change(
            'TURNED',
            `Turned upright. The file stores the picture with orientation ${geometry.orientation}.`,
          ),
        ]
      : []),
    ...(frames > 1 && !animated
      ? [
          change(
            'FRAMES_DROPPED',
            `The file has ${count(frames)} frames. The output holds frame ${frame}.`,
          ),
        ]
      : []),
    ...(file.placed
      ? [change('POSITION_DROPPED', 'The file has a place on a map. The output has none.')]
      : []),
    ...metadataChanges(held),
  ]
}

function writtenChanges(plan: Plan, { encoding, size, seen }: Written): Change[] {
  const { file, recipe, background, limit, animated } = plan
  const { format, quality } = encoding
  const changes: Change[] = []
  const bits = storedBits(file.metadata)
  const kept = format === 'png' && !animated ? (seen?.bits ?? 8) : 8
  if (bits > kept)
    changes.push(change('PRECISION_REDUCED', `${bits} bits for each sample became ${kept}.`))
  if (seen?.transparent && format === 'jpeg')
    changes.push(
      change('ALPHA_FLATTENED', `JPEG has no transparency. It was filled with ${background}.`),
    )
  if (seen?.partial && format === 'gif')
    changes.push(
      change(
        'ALPHA_FLATTENED',
        'GIF has no partly transparent pixels. They became clear or solid.',
      ),
    )
  const wanted = encodingFor(format, recipe).quality
  const smaller = size !== plan.size
  if (limit < Infinity && (smaller || (quality !== undefined && quality !== wanted)))
    changes.push(
      change(
        'QUALITY_CHOSEN',
        `${[
          ...(quality === undefined ? [] : [`quality ${quality}`]),
          ...(smaller ? [`${dimensions(size)} pixels instead of ${dimensions(plan.size)}`] : []),
        ]
          .join(' and ')
          .replace(/^q/u, 'Q')} to stay within ${count(limit)} bytes.`,
      ),
    )
  if (seen?.blank)
    changes.push(
      change(
        'BLANK_OUTPUT',
        seen.empty ? 'Every pixel is transparent.' : 'Every pixel has the same color.',
      ),
    )
  return changes
}

/** The recipe that gives this output again, whatever the pixels decided. */
function finishedRecipe(plan: Plan, encoding: Encoding, size: OutputSize): ConvertRecipe {
  const { recipe, frame, frames, animated, background, hasAlpha } = plan
  const { region, maxBytes, maxBase64Bytes } = recipe
  const { format, quality, lossless } = encoding
  const filled = (format === 'jpeg' && hasAlpha) || size.recipe.fit === 'contain'
  return {
    version: 1,
    ...(frames > 1 && !animated ? { frame } : {}),
    ...(region ? { region } : {}),
    ...size.recipe,
    ...(filled ? { background } : {}),
    format,
    ...(quality === undefined ? {} : { quality }),
    ...(lossless ? { lossless } : {}),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxBase64Bytes === undefined ? {} : { maxBase64Bytes }),
  }
}

const sourceLine = ({ file, geometry, recipe }: Plan) => {
  const { metadata } = file
  const print = metadata.colorSpace === 'cmyk' || metadata.colorSpace === 'ycck'
  const { region } = recipe
  return `From ${formatName(metadata.format)}, ${dimensions(geometry)} pixels${print ? ' in CMYK' : ''}${
    region ? `, cut to ${dimensions(region)} at ${region.x}, ${region.y}` : ''
  }.`
}

const mimeTypes: Readonly<Record<PictureFormat, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
}

function facts(plan: Plan, written: Written, held: Held): ConvertFacts {
  const { encoding, size, length } = written
  const { format, quality, lossless } = encoding
  const recipe = finishedRecipe(plan, encoding, size)
  const changes = [...plannedChanges(plan, held), ...writtenChanges(plan, written)]
  const { width, height } = size
  return {
    mimeType: mimeTypes[format],
    size: length,
    width,
    height,
    kind: 'color',
    unchanged: false,
    recipe,
    program: toProgram(recipe),
    exact: !size.resize,
    changes,
    report: [
      `${formatName(format)}, ${dimensions(size)} pixels, ${count(length)} bytes${
        quality === undefined ? '' : `, quality ${quality}`
      }${lossless ? ', lossless' : ''}${plan.animated ? `, ${count(plan.frames)} frames` : ''}.`,
      sourceLine(plan),
      ...changes.map(({ message }) => message),
    ].join('\n'),
  }
}

/** The bytes of a file that already is what the receiver takes. */
async function fittingFile(plan: Plan): Promise<Uint8Array | undefined> {
  const { file, recipe, size, limit, frames, geometry, signal } = plan
  const { codec, source, metadata } = file
  const { colorSpace, bitDepth = 8 } = metadata
  if (
    !recipe.accept?.some((format) => format === codec.format) ||
    recipe.region ||
    size.resize ||
    source.size > limit ||
    frames > 1 ||
    metadata.animation ||
    geometry.orientation > 1 ||
    colorSpace === 'cmyk' ||
    colorSpace === 'ycck' ||
    (codec.format === 'jpeg' && bitDepth > 8)
  )
    return
  // The result must not share memory with the input. `slice` of a Node.js Buffer does.
  const bytes = Uint8Array.from(await readExactly(source, 0, source.size, signal))
  const limits = imageLimits(file.limits, codec.format)
  return (await mayHoldPosition(codec, bytes, limits)) ? undefined : bytes
}

function unchangedFacts({ file, recipe, size }: Plan, length: number): ConvertFacts {
  const { codec } = file
  const { choose, ...kept } = recipe
  const { width, height } = size
  return {
    mimeType: codec.mimeTypes[0] ?? file.metadata.mimeType,
    size: length,
    width,
    height,
    kind: 'color',
    unchanged: true,
    recipe: { version: 1, ...kept },
    program: toProgram({ ...recipe, ...size.recipe }),
    exact: true,
    changes: [],
    report: [
      `${formatName(codec.format)}, ${dimensions(size)} pixels, ${count(length)} bytes.`,
      'The file already fits, so it came back unchanged. Its pixels were not decoded.',
    ].join('\n'),
  }
}

const held = ({ file, frame, signal }: Plan) =>
  heldMetadata(
    file.codec,
    file.source,
    imageLimits(file.limits, file.codec.format),
    frame,
    signal.signal,
  )

export async function convertPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<ConvertFacts & { readonly bytes?: Uint8Array }> {
  const plan = await planPhoto(file, recipe, job)
  const same = await fittingFile(plan)
  if (same) {
    const result = unchangedFacts(plan, same.length)
    if (!job.sink) return { ...result, bytes: same }
    const copy = new TrialSink(Infinity)
    await copy.write(same)
    await deliver(copy, job.sink, job.signal)
    return result
  }
  const metadata = await held(plan)
  const written = await writePhoto(plan, job)
  const result = facts(plan, written, metadata)
  return written.bytes ? { ...result, bytes: written.bytes } : result
}

/** Several outputs. The plain ones share one decode. */
export async function convertPhotos(
  file: PhotoFile,
  recipes: Readonly<Record<string, ConvertRecipe>>,
  job: PhotoJob,
): Promise<Record<string, ConvertFacts & { readonly bytes?: Uint8Array }>> {
  const results: Record<string, ConvertFacts & { readonly bytes?: Uint8Array }> = {}
  const shared: {
    name: string
    plan: Plan
    encoding: Encoding
    format: 'jpeg' | 'png' | 'webp' | 'avif'
  }[] = []
  for (const [name, recipe] of Object.entries(recipes)) {
    const plan = await planPhoto(file, recipe, job)
    const { format } = recipe
    if (
      format &&
      (format === 'jpeg' || format === 'png' || format === 'webp' || format === 'avif') &&
      plan.limit === Infinity &&
      !plan.animated &&
      !recipe.region &&
      file.codec.format !== 'jpegxl' &&
      (shared[0]?.plan.frame ?? plan.frame) === plan.frame
    )
      shared.push({ name, plan, encoding: encodingFor(format, recipe), format })
  }
  const [first] = shared
  if (first && shared.length > 1) {
    const { variants } = await import('../variants.ts')
    const seen = new Map<string, SeenRows>()
    const image = await openPicture(first.plan, [...new Set(shared.map((s) => s.format))], job)
    const requests: Record<string, ImageVariant> = {}
    for (const { name, plan, encoding, format } of shared) {
      const { width, height } = plan.size
      requests[name] = {
        ...(plan.size.resize ?? { width, height, fit: 'fill' }),
        ...encoderChoice({ ...encoding, format }, plan),
      }
    }
    const files = await variants(image, requests, {
      ...first.plan.signal,
      [observeVariant](name, encoder, request) {
        const rows = new SeenRows(request, false)
        seen.set(name, rows)
        return watched(encoder, rows)
      },
    })
    const metadata = await held(first.plan)
    for (const { name, plan, encoding } of shared) {
      const data = files[name]
      const rows = seen.get(name)
      if (!data) throw invalidInput('An output is missing')
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      const written: Written = {
        encoding,
        size: plan.size,
        length: bytes.length,
        ...(rows ? { seen: rows } : {}),
      }
      results[name] = { ...facts(plan, written, metadata), bytes }
    }
  }
  const ordered: typeof results = {}
  for (const [name, recipe] of Object.entries(recipes))
    ordered[name] = results[name] ?? (await convertPhoto(file, recipe, job))
  return ordered
}

/** The plan of a photo. Its pixels are not decoded. */
export async function explainPhoto(
  file: PhotoFile,
  recipe: ConvertRecipe,
  job: PhotoJob,
): Promise<ConvertPlan> {
  const plan = await planPhoto(file, recipe, job)
  const { size, area, animated } = plan
  const same = await fittingFile(plan)
  const [first] = encodings(plan)
  if (!first) throw invalidInput('Set "format" or "accept".')
  const reads = {
    fileBytes: file.source.size,
    region: plan.geometry.stored(area),
    scaleDenominator: 1,
  }
  const outputPixelBytes = size.width * size.height * (plan.hasAlpha ? 4 : 3)
  const memory = { decoderBytes: null, outputPixelBytes, wholePicture: false }
  if (same) {
    const { size: _size, ...result } = unchangedFacts(plan, same.length)
    return { ...result, reads, memory }
  }
  const fixed = recipe.format !== undefined || recipe.accept?.length === 1
  const changes = plannedChanges(plan, await held(plan))
  const finished = fixed
    ? finishedRecipe(plan, first, size)
    : { version: 1 as const, ...recipe, ...size.recipe }
  const result = {
    ...(fixed ? { mimeType: mimeTypes[first.format] } : {}),
    width: size.width,
    height: size.height,
    kind: 'color' as const,
    unchanged: false,
    recipe: finished,
    program: toProgram(finished),
    exact: !size.resize,
    changes,
    report: [
      `${fixed ? formatName(first.format) : 'The format depends on the pixels'}, ${dimensions(size)} pixels.`,
      sourceLine(plan),
      ...changes.map(({ message }) => message),
    ].join('\n'),
  }
  if (animated) return { ...result, reads, memory: { ...memory, wholePicture: true } }
  const { explainImage } = await import('../explain.ts')
  const image = await openPicture(plan, [first.format], job)
  const explained = await explainImage(
    encode(size.resize ? image.resize(size.resize) : image, first, plan),
    { ...plan.signal },
  )
  const {
    decoderWorkingBytes,
    outputPixelBytes: pixels,
    fullFrameTransform,
  } = explained.memoryEstimate
  return {
    ...result,
    reads: {
      ...reads,
      region: { ...explained.decoderRegion },
      scaleDenominator: explained.scaleDenominator,
    },
    memory: {
      decoderBytes: decoderWorkingBytes,
      outputPixelBytes: pixels,
      wholePicture: fullFrameTransform,
    },
  }
}
