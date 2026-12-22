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
import { invalidInput, limitExceeded, missingEncoder, unsupportedOperation } from '../errors.ts'
import { imageExecutionPlanInput } from '../execution-plan-contract.ts'
import type { Image, ImagePlatform } from '../image-core.ts'
import { imageCodec } from '../inspect/image-codec.ts'
import type {
  AvifEncodeOptions,
  Background,
  JpegEncodeOptions,
  WebpEncodeOptions,
} from '../pipeline.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import type { PictureFormat } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageInput } from '../source.ts'
import { type ConvertRecipe, defaultQuality, isPictureFormat } from './recipe.ts'
import { count, dimensions, formatName } from './report.ts'
import { SeenRows, watched } from './rows.ts'
import { exactSize, type OutputSize } from './size.ts'

export type ConvertPlatform = ImagePlatform<ImageInput, Uint8Array>
export type Picture = Image<ImageInput, Uint8Array>

export interface Encoding {
  readonly format: PictureFormat
  /** Missing for formats and modes without loss. */
  readonly quality?: number
  readonly lossless?: true
}

/** What an encoder needs to know about the picture. */
export interface EncodeSettings {
  /** Keep every frame of an animation. */
  readonly animated: boolean
  readonly hasAlpha: boolean
  readonly background: Background
  readonly signal: AbortOptions
}

/** A picture that must fit a limit, or that leaves the format open. */
export interface Fitting extends EncodeSettings {
  readonly recipe: ConvertRecipe
  readonly size: OutputSize
  readonly limit: number
  readonly sink?: ImageSink
  /** The picture at a size, ready for the encoder of a format. */
  render(format: PictureFormat, size: OutputSize): Promise<Renderer>
}

export interface Written {
  readonly encoding: Encoding
  readonly size: OutputSize
  readonly length: number
  readonly bytes?: Uint8Array
  readonly seen?: SeenRows
}

export const mimeTypes: Readonly<Record<PictureFormat, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
}
const lossyFormats: readonly PictureFormat[] = ['jpeg', 'webp', 'avif']
/** Above this share of repeated pixels, the image is a screenshot, a drawing or a logo. */
const flatShare = 0.5
/** Below this quality, a smaller picture looks better than more loss. */
const lowestQuality = 50
const smallestSide = 32
const cacheBytes = 8 * 1024 * 1024

export async function outputCodec(format: PictureFormat, codecs: readonly ImageCodec[]) {
  const codec = codecs.find((item) => item.format === format) ?? (await imageCodec(format))
  if (!codec) throw unsupportedOperation(`There is no ${formatName(format)} encoder.`)
  return codec
}

type EncoderChoice =
  | { readonly format: 'jpeg'; readonly options: JpegEncodeOptions }
  | { readonly format: 'webp'; readonly options: WebpEncodeOptions }
  | { readonly format: 'avif'; readonly options: AvifEncodeOptions }
  | { readonly format: 'png'; readonly options: Readonly<Record<string, never>> }

export const encoderChoice = (
  { format, quality = 100, lossless }: Encoding & { format: Exclude<PictureFormat, 'gif'> },
  { hasAlpha, background }: Pick<EncodeSettings, 'hasAlpha' | 'background'>,
): EncoderChoice =>
  format === 'jpeg'
    ? { format, options: { quality, ...(hasAlpha ? { background } : {}) } }
    : format === 'webp'
      ? { format, options: lossless ? { lossless } : { quality } }
      : format === 'avif'
        ? { format, options: lossless ? { lossless: 'rgb' } : { quality } }
        : { format, options: {} }

export function encode(
  image: Picture,
  encoding: Encoding,
  plan: Pick<EncodeSettings, 'hasAlpha' | 'background'>,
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
    if (!binding?.codec.createEncoder) throw missingEncoder(encoding.format, binding !== undefined)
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

/** Take the first format that fits, at the best quality that fits. Then make the picture smaller. */
export async function writeWithinLimit(plan: Fitting): Promise<Written> {
  const { recipe, limit, size, hasAlpha } = plan
  const { signal } = plan.signal
  const { accept = [], lossless, fit = 'inside' } = recipe
  const attempts: Attempt[] = []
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
    const bytes = await deliver(best.file, plan.sink, signal)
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
      const written = await fitQuality(wanted, await plan.render(wanted.format, target))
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
