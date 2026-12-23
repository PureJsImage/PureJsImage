import type { ImageCodec } from '../../codec.ts'
import {
  type Encoding,
  encode,
  encodingFor,
  mimeTypes,
  outputCodec,
  Renderer,
  writeWithinLimit,
} from '../../convert/encode.ts'
import {
  byteLimit,
  type ConvertRecipe,
  checkRecipe,
  isPictureFormat,
} from '../../convert/recipe.ts'
import type { EngineValue } from '../../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../../errors.ts'
import { createImageLibraryForPlatform } from '../../image-core.ts'
import type { FormatPlatform } from '../../inspect/formats.ts'
import { resolveLimits } from '../../limits.ts'
import type { PixelBlock } from '../../pixel.ts'
import type { Change, OutputOptions, PictureFormat } from '../../programs/types.ts'
import type { ImageSink } from '../../sink.ts'
import type { EntrySink } from '../../writers/entries.ts'
import { type Context, given, ownValue, type Step } from '../step.ts'
import { pictureChanges } from './changes.ts'
import { numberOf, onceOnly } from './once.ts'
import { type Drawing, drawingOf, Painting } from './picture.ts'

export interface FileRequest extends OutputOptions {
  /** Write the file here. The result then has no bytes. */
  readonly sink?: ImageSink | EntrySink
  /** Encoders to use before the built-in ones. */
  readonly codecs?: readonly ImageCodec[]
}

/** A written file, with what was chosen for it and what it does not hold. */
export interface WrittenFile {
  readonly bytes?: Uint8Array
  readonly size: number
  readonly mimeType: string
  readonly width: number
  readonly height: number
  /** Planes of a stack. */
  readonly planes?: number
  readonly quality?: number
  /** With every default and every measured value. The same options give the same file again. */
  readonly output: OutputOptions
  readonly changes: readonly Change[]
}

// The engine has checked the size of the picture and keeps the memory.
const limits = {
  maxPixels: Number.MAX_SAFE_INTEGER,
  maxDecodedBytes: Number.MAX_SAFE_INTEGER,
  maxInputBytes: Number.MAX_SAFE_INTEGER,
}

/**
 * The encoders ask for rows, and the engine hands them over when they are ready. Each side waits
 * for the other, so only one row of tiles is in memory.
 */
function feed({ step, format, hasAlpha }: Drawing) {
  const { width, height } = step.image
  let next = Promise.withResolvers<PixelBlock | undefined>()
  let taken = Promise.withResolvers<void>()
  const mimeType = 'application/octet-stream'
  const codec: ImageCodec = {
    format: 'blocks',
    mimeTypes: [mimeType],
    minimumBytes: 0,
    detect: () => true,
    async metadata() {
      return { width, height, format: 'blocks', mimeType, hasAlpha }
    },
    async createDecoder() {
      return {
        width,
        height,
        pixelFormat: format,
        capabilities: {
          sequential: true,
          regionDecode: false,
          scaledDecode: false,
          progressive: false,
        },
        async *decode() {
          while (true) {
            const block = await next.promise
            next = Promise.withResolvers()
            if (!block) return
            yield block
            taken.resolve()
          }
        },
      }
    },
  }
  return {
    codec,
    /** Resolves when the encoder no longer needs the rows. */
    async send(block: PixelBlock, done: Promise<unknown>) {
      taken = Promise.withResolvers()
      next.resolve(block)
      await Promise.race([taken.promise, done])
    },
    end: () => next.resolve(undefined),
    stop(reason: unknown) {
      next.promise.catch(() => {})
      next.reject(reason)
    },
  }
}

const formatsBelow: Readonly<Partial<Record<PictureFormat, string>>> = {
  png: 'webp or jpeg',
  gif: 'webp or jpeg',
  jpeg: 'webp',
}

/** Say what helps when a file does not fit. */
function tooLarge(error: unknown, format: PictureFormat | undefined) {
  if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') return error
  const others = format && formatsBelow[format]
  const [reason] = error.message.split(' Raise the limit')
  return limitExceeded(
    `${reason} Raise maxBytes${others ? `, choose a smaller region or use ${others}` : ' or choose a smaller region'}.`,
  )
}

/** Blocks write a JPEG or WebP a little finer than `convert` does. */
const fineQuality = 82

function checked(options: OutputOptions): ConvertRecipe {
  const recipe = checkRecipe(options.accept ? options : { format: 'png', ...options })
  const { format, quality, lossless } = recipe
  const lossy = (format === 'jpeg' || format === 'webp') && !lossless
  return lossy && quality === undefined ? { ...recipe, quality: fineQuality } : recipe
}

const background = (color = '#ffffff') => `#${color.slice(1)}` as const

/** Encode complete rows until the file fits, or until a format is found that the receiver takes. */
async function fitted(
  drawing: Drawing,
  painting: Painting,
  recipe: ConvertRecipe,
  sink: ImageSink | undefined,
  codecs: readonly ImageCodec[],
  platform: FormatPlatform,
) {
  const { step, format, hasAlpha } = drawing
  const { width, height } = step.image
  const size = { width, height, recipe: {} }
  const settings = {
    animated: false,
    hasAlpha,
    background: background(recipe.background),
    signal: {},
  }
  return writeWithinLimit({
    ...settings,
    // The size is part of the program, so only the quality can go down.
    recipe: { ...recipe, fit: 'fill' },
    size,
    limit: byteLimit(recipe),
    ...(sink ? { sink } : {}),
    async render(wanted) {
      const codec = await outputCodec(wanted, codecs, platform)
      const library = createImageLibraryForPlatform([codec], platform)
      const { data } = painting
      const pixels = { width, height, format, limits, ownership: 'borrow' as const }
      return new Renderer(settings, library.fromRaw(data, pixels), size)
    },
  }).catch((error: unknown) => {
    throw tooLarge(
      error,
      recipe.format && isPictureFormat(recipe.format) ? recipe.format : undefined,
    )
  })
}

/** An encoded picture, or a file that keeps the values. Made while the rows arrive. */
export async function fileOf(
  context: Context,
  step: Step,
  { sink, codecs = [], ...options }: FileRequest,
  platform: FormatPlatform,
): Promise<EngineValue<WrittenFile>> {
  const recipe = checked(options)
  const { format } = recipe
  if (format && !isPictureFormat(format)) {
    const { samplesOf } = await import('./samples.ts')
    return samplesOf(context, step, format, sink, platform)
  }
  if (sink && 'put' in sink)
    throw invalidInput('A folder takes "ome-zarr" only. A picture is one file.')
  const open = onceOnly(sink)
  const deep = format === 'png' || (recipe.accept?.length === 1 && recipe.accept[0] === 'png')
  const drawing = await drawingOf(context, step, { ...recipe, deep })
  const { image } = drawing.step
  const { width, height } = image
  // The encoders check this as well, but only after the work is planned.
  const { maxWidth } = resolveLimits(limits)
  if (Math.max(width, height) > maxWidth)
    throw limitExceeded(
      `The picture would have ${width} x ${height} pixels, and a side can have ${maxWidth}. Choose a smaller region, or make it smaller with resize.`,
    )
  const { stride, backwards } = drawing
  // Every quality that is tried needs all rows again, so they are kept.
  const whole = !format || backwards || byteLimit(recipe) < Number.POSITIVE_INFINITY
  const encoding = format && encodingFor(format, recipe)
  const codec = format && (await outputCodec(format, codecs, platform))
  const rows = whole ? height : Math.min(256, height)

  /** Encode the rows of `input` in one go. */
  async function stream(input: ImageCodec, codec: ImageCodec, encoding: Encoding) {
    const library = createImageLibraryForPlatform([input, codec], platform)
    const opened = await library.open(new Uint8Array(1), { limits })
    const settings = { hasAlpha: drawing.hasAlpha, background: background(recipe.background) }
    const picture = encode(opened, encoding, settings)
    const target = open()
    if (!target) {
      const bytes = await picture.toBuffer({})
      return { encoding, length: bytes.length, bytes }
    }
    let length = 0
    await picture.toSink({
      write(chunk) {
        length += chunk.length
        return target.write(chunk)
      },
      close: () => target.close(),
      abort: (reason) => target.abort(reason),
    })
    return { encoding, length }
  }

  return ownValue(context, {
    key: `${image.key}:${JSON.stringify(recipe)}${sink ? ` to sink ${numberOf(sink)}` : ''}`,
    name: `${format ?? 'picture'} file`,
    needs: [drawing.range],
    image,
    block: 256,
    // The rows, the same again inside the encoder, and about as much as a file usually has.
    bytes: rows * stride + Math.min(256, height) * stride + Math.ceil((height * stride) / 8),
    begin([range]) {
      const painting = new Painting(drawing, given(range, Float64Array), rows)
      const input = feed(drawing)
      const done = whole || !codec || !encoding ? undefined : stream(input.codec, codec, encoding)
      done?.catch(() => {})
      return {
        async add(tile) {
          const block = painting.add(tile)
          if (block && done) await input.send(block, done)
        },
        async finish(): Promise<WrittenFile> {
          input.end()
          const written = await (done ??
            fitted(drawing, painting, recipe, open(), codecs, platform))
          const { encoding, length, bytes } = written
          const { accept: _accept, format: _format, ...kept } = recipe
          const output = {
            ...kept,
            ...(painting.range ? { range: painting.range } : {}),
            ...(drawing.hasAlpha && encoding.format === 'jpeg'
              ? { background: background(recipe.background) }
              : {}),
            ...encoding,
          }
          return {
            ...(bytes ? { bytes } : {}),
            size: length,
            mimeType: mimeTypes[encoding.format],
            width,
            height,
            ...(encoding.quality === undefined ? {} : { quality: encoding.quality }),
            output,
            changes: pictureChanges(drawing, painting, output),
          }
        },
        stop: () => input.stop(limitExceeded('The file is no longer needed.')),
      }
    },
  })
}
