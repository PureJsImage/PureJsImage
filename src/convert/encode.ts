import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { Picture as Drawn } from '../blocks/results/picture.ts'
import type { ImageCodec, ImageEncoder } from '../codec.ts'
import {
  type CachedRows,
  type Candidate,
  captureRows,
  deliver,
  findQuality,
  TrialSink,
} from '../encode-trials.ts'
import { ImageError, invalidInput, missingEncoder, unsupportedOperation } from '../errors.ts'
import {
  clearPadding,
  fillAlpha,
  imageExecutionPlanInput,
  observeVariant,
  type VariantObserver,
} from '../execution-plan-contract.ts'
import type { PipelineExecutionOptions } from '../executor.ts'
import { createImageLibraryForPlatform, type Image } from '../image-core.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { ImageLimits } from '../limits.ts'
import type { AvifEncodeOptions, JpegEncodeOptions, WebpEncodeOptions } from '../pipeline.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import type { PictureFormat } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageInput } from '../source.ts'
import { type ConvertRecipe, defaultQuality, isPictureFormat } from './recipe.ts'
import { count, dimensions, formatName } from './report.ts'
import { SeenRows, watched } from './rows.ts'
import { exactSize, type OutputSize } from './size.ts'

export type Picture = Image<ImageInput, Uint8Array>

export interface Encoding {
  readonly format: PictureFormat
  /** Missing for formats and modes without loss. */
  readonly quality?: number
  readonly lossless?: true
}

/** What an encoder needs to know about the picture. */
export interface EncodeSettings {
  readonly recipe: ConvertRecipe
  /** Keep every frame of an animation. */
  readonly animated: boolean
  readonly hasAlpha: boolean
  readonly signal: AbortOptions
}

/** A picture that must fit a limit, or that leaves the format open. */
export interface Fitting extends EncodeSettings {
  /** A fitting file whose pixels might still need a background. */
  readonly original?: Uint8Array | undefined
  readonly size: OutputSize
  readonly limit: number
  readonly sink?: ImageSink | undefined
  /** A program can change its region instead of its output dimensions. */
  advice?(limit: string): string
  /** The picture at a size, ready for the encoder of a format. */
  render(format: PictureFormat, size: OutputSize): Promise<Renderer>
}

export interface Written {
  readonly unchanged?: boolean
  readonly encoding: Encoding
  readonly size: OutputSize
  readonly length: number
  readonly bytes?: Uint8Array
  readonly seen: SeenRows | undefined
}

export const mimeTypes: Readonly<Record<PictureFormat, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
}
/** Above this share of repeated pixels, the image is a screenshot, a drawing or a logo. */
const flatShare = 0.5
/** Below this quality, a smaller picture looks better than more loss. */
export const lowestQuality = 50
export const smallestSide = 32
const cacheBytes = 8 * 1024 * 1024

export async function outputCodec(
  format: PictureFormat,
  codecs: readonly ImageCodec[],
  { formats }: FormatPlatform,
) {
  const codec = codecs.find((item) => item.format === format) ?? (await formats.codec(format))
  if (!codec)
    throw unsupportedOperation(
      `There is no ${formatName(format)} encoder. Pass its codec in "codecs".`,
    )
  return codec
}

type EncoderChoice =
  | { readonly format: 'jpeg'; readonly options: JpegEncodeOptions }
  | { readonly format: 'webp'; readonly options: WebpEncodeOptions }
  | { readonly format: 'avif'; readonly options: AvifEncodeOptions }
  | { readonly format: 'png'; readonly options: Readonly<Record<string, never>> }

export const encoderChoice = (
  { format, quality = 100, lossless }: Encoding & { format: Exclude<PictureFormat, 'gif'> },
  { hasAlpha, recipe }: Pick<EncodeSettings, 'hasAlpha' | 'recipe'>,
): EncoderChoice => {
  const clear = recipe.fit === 'contain' && recipe.background === 'transparent'
  return format === 'jpeg'
    ? { format, options: { quality, ...(hasAlpha ? { background: backgroundOf(recipe) } : {}) } }
    : format === 'webp'
      ? {
          format,
          options: lossless ? { lossless } : { quality, ...(clear && { [clearPadding]: true }) },
        }
      : format === 'avif'
        ? {
            format,
            options: lossless
              ? { lossless: 'rgb' }
              : { quality, ...(clear && { chromaSubsampling: '444', [clearPadding]: true }) },
          }
        : { format, options: {} }
}

export function encode(
  image: Picture,
  encoding: Encoding,
  plan: Pick<EncodeSettings, 'hasAlpha' | 'recipe'>,
): Picture {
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

export const pictureBytes = (data: Uint8Array) =>
  new Uint8Array(data.buffer, data.byteOffset, data.byteLength)

/** Collect a picture or count its bytes as they go to a sink. */
export async function writePicture(
  platform: FormatPlatform,
  target: ImageSink | undefined,
  write: (sink: ImageSink) => Promise<unknown>,
) {
  if (!target) {
    const output = platform.createCollectedOutput()
    await write(output.sink)
    const bytes = output.result()
    return { length: bytes.length, bytes: pictureBytes(bytes) }
  }
  let length = 0
  await write({
    write(chunk) {
      length += chunk.length
      return target.write(chunk)
    },
    close: () => target.close(),
    abort: (reason) => target.abort(reason),
  })
  return { length }
}

/** Trials share the rows that the blocks have already painted. */
export async function renderPicture(
  { width, height, drawing, painting }: Drawn,
  settings: EncodeSettings,
  format: PictureFormat,
  size: OutputSize['recipe'],
  codecs: readonly ImageCodec[],
  platform: FormatPlatform,
  limits?: Partial<ImageLimits>,
) {
  const codec = await outputCodec(format, codecs, platform)
  const library = createImageLibraryForPlatform([codec], platform)
  const image = library.fromRaw(painting.samples(), {
    width,
    height,
    format: drawing.format,
    ownership: 'borrow',
    ...(limits ? { limits } : {}),
  })
  return new Renderer(settings, image, { width, height, recipe: size })
}

export const backgroundOf = ({ background }: ConvertRecipe) =>
  background === 'transparent' ? background : (`#${background?.slice(1) ?? 'ffffff'}` as const)

export function writeOptions(
  recipe: ConvertRecipe,
  { format }: Encoding,
  signal: AbortOptions = {},
): PipelineExecutionOptions {
  if (!recipe.background || format === 'jpeg') return signal
  const background = backgroundOf(recipe)
  return background !== 'transparent'
    ? { ...signal, [fillAlpha]: { background, transparent: false } }
    : signal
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
export class Renderer {
  readonly plan: EncodeSettings
  readonly image: Picture
  readonly size: OutputSize
  seen: SeenRows | undefined
  #rows: CachedRows | undefined

  constructor(plan: EncodeSettings, image: Picture, size: OutputSize) {
    this.plan = plan
    this.size = size
    this.image = size.resize ? image.resize(size.resize) : image
  }

  /** Look at the pixels without writing a file. */
  measure(encoding: Encoding) {
    return this.#decode(encoding, new TrialSink(0), true, true)
  }

  async write(encoding: Encoding, sink: ImageSink, keep: boolean) {
    if (!this.#rows) return this.#decode(encoding, sink, keep, false)
    const { request, pixels } = this.#rows
    const { signal } = this.plan.signal
    const { context } = encode(this.image, encoding, this.plan)[imageExecutionPlanInput]()
    const binding = context.registry.getPixelOutput(encoding.format)
    const { options } = request
    if (!binding?.codec.createEncoder) throw missingEncoder(encoding.format, binding)
    if (!options || typeof options !== 'object') throw invalidInput('Invalid encoder options')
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
    const picture = encode(this.image, encoding, this.plan)
    const { context, operations } = picture[imageExecutionPlanInput]()
    let rows: CachedRows | undefined
    const options = writeOptions(this.plan.recipe, encoding, this.plan.signal)
    if (this.plan.animated) {
      // GIF makes soft edges clear or solid. Look at the finished rows of every frame.
      let frames: SeenRows | undefined
      const observe: VariantObserver = (_name, frame, request) => {
        frames ??= new SeenRows(request, false)
        return watched(frame, frames)
      }
      await picture.toSink(sink, {
        ...options,
        ...(encoding.format === 'gif' && { [observeVariant]: observe }),
      })
      this.seen = frames?.partial ? frames : undefined
    } else
      await executePipeline(context, operations, sink, options, (encoder, request) => {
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
    if (options[fillAlpha]?.transparent) {
      this.seen ??= new SeenRows({ ...this.size, pixelFormat: 'rgb8' }, false)
      this.seen.transparent = true
    }
    if (this.seen) this.seen.damage = this.image.damage?.message
    this.#rows = rows
  }
}

export const pictureFormat = ({ format }: ConvertRecipe) =>
  format && isPictureFormat(format) ? format : undefined

export const encodingFor = (
  format: PictureFormat,
  { quality, lossless }: ConvertRecipe,
): Encoding => {
  const fallback = defaultQuality[format]
  if (fallback === undefined) return { format }
  return lossless ? { format, lossless } : { format, quality: quality ?? fallback }
}

/** The formats to try, best first. Without `seen`, the picture is taken for an opaque photo. */
export function encodings({ recipe }: Pick<Fitting, 'recipe'>, seen?: SeenRows): Encoding[] {
  const { accept = [], lossless } = recipe
  const format = pictureFormat(recipe)
  if (format) return [encodingFor(format, recipe)]
  const exact: Encoding[] = []
  if (accept.includes('png')) exact.push({ format: 'png' })
  if (accept.includes('webp')) exact.push({ format: 'webp', lossless: true })
  if (!exact.length && lossless && accept.includes('avif'))
    exact.push({ format: 'avif', lossless: true })
  const see = !recipe.background && seen?.transparent
  const clear: Encoding[] = []
  const filled: Encoding[] = []
  for (const name of accept) {
    if (lossless || defaultQuality[name] === undefined) continue
    const group = see && name === 'jpeg' ? filled : clear
    group.push(encodingFor(name, recipe))
  }
  const list =
    (seen?.repeated ?? 0) > flatShare
      ? [...exact, ...clear, ...filled]
      : [...clear, ...exact, ...filled]
  // GIF has 256 colors, so it is only used when nothing else is accepted.
  return list.length ? list : [{ format: 'gif' }]
}

interface Attempt {
  /** Start again at the requested quality when the picture gets smaller. */
  readonly encoding: Encoding
  readonly quality: number | undefined
  readonly bytes: number
  readonly width: number
  readonly height: number
}

const smaller = (best: Attempt, item: Attempt) => (item.bytes < best.bytes ? item : best)

/** Take the first format that fits, at the best quality that fits. Then make the picture smaller. */
export async function writeWithinLimit(plan: Fitting): Promise<Written> {
  const { recipe, limit, size, hasAlpha, original } = plan
  const { signal } = plan.signal
  const { accept = [], lossless, fit = 'inside' } = recipe
  const attempts: Attempt[] = []
  /** The best quality that fits, if any does. */
  const fitQuality = async (
    encoding: Encoding,
    rendered: Renderer,
  ): Promise<Written | undefined> => {
    const { width, height } = rendered.size
    let unchanged = false
    const attempt = async (quality: number): Promise<Candidate> => {
      throwIfAborted(signal)
      const file = new TrialSink(limit)
      const used = encoding.quality === undefined ? encoding : { ...encoding, quality }
      await rendered.write(used, file, encoding.quality !== undefined && limit < Infinity)
      // The input can fit even when the first trial is too large.
      if (original && rendered.size === size && !rendered.seen?.transparent) {
        unchanged = true
        file.chunks.length = 0
        file.bytes = original.length
        file.chunks.push(original)
      }
      attempts.push({ encoding, quality: used.quality, bytes: file.bytes, width, height })
      return { file, quality, width, height }
    }
    const { quality } = encoding
    const lowest = fit === 'inside' ? Math.min(lowestQuality, quality ?? 100) : 1
    const best =
      quality === undefined
        ? await attempt(100)
        : await findQuality(attempt, limit, lowest, quality, 12, 0)
    if (!best || best.file.bytes > limit) return
    const bytes = await deliver(best.file, plan.sink, signal)
    return {
      encoding: quality === undefined ? encoding : { ...encoding, quality: best.quality },
      unchanged,
      size: rendered.size,
      length: best.file.bytes,
      ...(bytes ? { bytes } : {}),
      seen: rendered.seen,
    }
  }

  // Look at the pixels first when they decide which format comes first.
  let list = encodings(plan)
  let measured: Renderer | undefined
  const [first] = list
  const mixed =
    accept.length > 1 &&
    ((!lossless && accept.includes('png')) ||
      (hasAlpha && !recipe.background && accept.includes('jpeg')))
  if (first && mixed) {
    measured = await plan.render(first.format, size)
    await measured.measure(first)
    list = encodings(plan, measured.seen)
  }
  for (const encoding of list) {
    const reuse = measured && encoding.format === first?.format && !encoding.lossless
    const rendered = reuse && measured ? measured : await plan.render(encoding.format, size)
    const written = await fitQuality(encoding, rendered)
    if (written) return written
  }
  measured = undefined

  // Quality could not go lower. Make the picture smaller, but only when the size is a maximum.
  let smallest = attempts.reduce(smaller)
  if (fit === 'inside') {
    const wanted = smallest.encoding
    let last = smallest
    while (Math.max(last.width, last.height) > smallestSide) {
      const factor = Math.max(
        smallestSide / Math.max(last.width, last.height),
        Math.min(0.9, 0.97 * Math.sqrt(limit / last.bytes)),
      )
      // Keep the same rounding unless a narrow picture would repeat the last width.
      let width = Math.max(1, Math.round(last.width * factor))
      let height = Math.max(1, Math.round((width * size.height) / size.width))
      if (width === last.width) {
        height = Math.round(last.height * factor)
        width = Math.max(1, Math.round((height * size.width) / size.height))
      }
      attempts.length = 0
      const target = exactSize({ width, height })
      const written = await fitQuality(wanted, await plan.render(wanted.format, target))
      if (written) return written
      last = attempts.reduce(smaller)
      smallest = smaller(smallest, last)
    }
  }
  const { encoding, bytes } = smallest
  const quality = smallest.quality === undefined ? '' : ` at quality ${smallest.quality}`
  // The limit is already in file bytes. A tie belongs to maxBytes.
  const base64 = recipe.maxBytes !== limit
  const option = base64 ? 'maxBase64Bytes' : 'maxBytes'
  const allowed = recipe[option] ?? limit
  const fileLimit = base64 ? ` (${count(limit)} file bytes)` : ''
  const advice =
    plan.advice?.(option) ??
    (fit === 'inside' ? 'Raise the limit.' : 'Raise the limit, or set a smaller width and height.')
  throw new ImageError(
    'LIMIT_EXCEEDED',
    `No file fits with "${option}" set to ${allowed}${fileLimit}. The smallest was ${count(bytes)} bytes (${formatName(encoding.format)}${quality}, ${dimensions(smallest)} pixels). ${advice}`,
    {
      details: {
        stage: 'encode',
        limit: option,
        unit: 'bytes',
        allowed,
        smallest: base64 ? 4 * Math.ceil(bytes / 3) : bytes,
        bytesWritten: 0,
      },
    },
  )
}
