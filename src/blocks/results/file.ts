import type { ImageCodec } from '../../codec.ts'
import type { EngineValue } from '../../engine/types.ts'
import { ImageError, limitExceeded } from '../../errors.ts'
import { createImageLibraryForPlatform } from '../../image-core.ts'
import type { PreviewPlatform } from '../../inspect/preview.ts'
import type { PixelBlock } from '../../pixel.ts'
import type { FileOptions, FileResult } from '../engine.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import { type Context, given, ownValue, type Step } from '../step.ts'

const formats = { 1: 'gray8', 3: 'rgb8', 4: 'rgba8' } as const

async function outputCodec(format: 'png' | 'jpeg' | 'webp') {
  if (format === 'png') return (await import('../../codec-entries/png.ts')).pngCodec
  if (format === 'jpeg') return (await import('../../codec-entries/jpeg.ts')).jpegCodec
  return (await import('../../codec-entries/webp.ts')).webpCodec
}

const tooLarge = (reason: string, others: string) =>
  limitExceeded(
    `${reason} Raise maxBytes${others ? `, choose a smaller region or use ${others}` : ' or choose a smaller region'}.`,
  )

type Channels = keyof typeof formats
interface Picture {
  readonly width: number
  readonly height: number
  readonly channels: Channels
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
function feed({ width, height, channels }: Picture) {
  let next = Promise.withResolvers<PixelBlock | undefined>()
  let taken = Promise.withResolvers<void>()
  const mimeType = 'application/octet-stream'
  const codec: ImageCodec = {
    format: 'blocks',
    mimeTypes: [mimeType],
    minimumBytes: 0,
    detect: () => true,
    async metadata() {
      return { width, height, format: 'blocks', mimeType, hasAlpha: channels === 4, channels }
    },
    async createDecoder() {
      return {
        width,
        height,
        pixelFormat: formats[channels],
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

async function encode(
  input: { readonly codec: ImageCodec } | { readonly data: Uint8Array },
  picture: Picture,
  { format = 'png', quality = 82, maxBytes }: FileOptions,
  codec: ImageCodec,
  platform: PreviewPlatform,
): Promise<FileResult> {
  const { width, height, channels } = picture
  const library = createImageLibraryForPlatform(
    'codec' in input ? [input.codec, codec] : [codec],
    platform,
  )
  const image =
    'codec' in input
      ? await library.open(new Uint8Array(1), { limits })
      : library.fromRaw(input.data, {
          width,
          height,
          format: formats[channels],
          limits,
          ownership: 'borrow',
        })
  if (format === 'png') {
    const bytes = await image.png().toBuffer({})
    if (maxBytes !== undefined && bytes.length > maxBytes)
      throw tooLarge(
        `The PNG has ${bytes.length} bytes and maxBytes is ${maxBytes}.`,
        'webp or jpeg',
      )
    return { bytes, mimeType: 'image/png', width, height }
  }
  const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/webp'
  // A gray JPEG keeps its one channel. Only transparent pixels need a background.
  const flat = channels === 4 && format === 'jpeg'
  const opaque = flat ? image.flatten({ background: '#ffffff' }) : image
  const encoded = format === 'jpeg' ? opaque.jpeg({ quality }) : opaque.webp({ quality })
  if (maxBytes === undefined)
    return { bytes: await encoded.toBuffer({}), mimeType, width, height, quality }
  const { encodeToSize } = await import('../../encode-to-size.ts')
  const result = await encodeToSize(encoded, { maxBytes }).catch((error: unknown) => {
    if (!(error instanceof ImageError) || !error.message.startsWith('No output fit')) throw error
    throw tooLarge(`${error.message}.`, format === 'jpeg' ? 'webp' : '')
  })
  return { bytes: result.data, mimeType, width, height, quality: result.quality }
}

/** An encoded picture, made while the rows arrive. */
export async function fileOf(
  context: Context,
  step: Step,
  options: FileOptions,
  platform: PreviewPlatform,
): Promise<EngineValue<FileResult>> {
  const { image } = step
  const { width, height } = image
  const channels = shownChannels(image)
  const { format = 'png', quality, maxBytes } = options
  const codec = await outputCodec(format)
  const stride = width * channels
  // Every quality that is tried needs all rows again, so they are kept.
  const whole = maxBytes !== undefined && format !== 'png'
  const rows = whole ? height : Math.min(256, height)
  return ownValue(context, {
    key: `${image.key}:${JSON.stringify([format, quality, maxBytes])}`,
    name: `${format} file`,
    needs: [rangeOf(context, step)],
    image,
    block: 256,
    // The rows, the same again inside the encoder, and about as much as a file usually has.
    bytes: rows * stride + Math.min(256, height) * stride + Math.ceil((height * stride) / 8),
    begin([range]) {
      const levels = given(range, Float64Array)
      const paint = painter(step)
      const picture: Picture = { width, height, channels }
      const input = feed(picture)
      let data = new Uint8Array(rows * stride)
      const done = whole ? undefined : encode(input, picture, options, codec, platform)
      done?.catch(() => {})
      return {
        async add(tile) {
          const { x, y, width: columns, height: count } = tile
          const bytes = paint(tile, levels)
          const row = columns * channels
          const top = whole ? y : 0
          for (let i = 0; i < count; i++)
            data.set(bytes.subarray(i * row, (i + 1) * row), (top + i) * stride + x * channels)
          if (!done || x + columns < width) return
          const format = formats[channels]
          await input.send({ x: 0, y, width, height: count, stride, format, data }, done)
          // An encoder may keep the last rows that it received.
          data = new Uint8Array(rows * stride)
        },
        finish() {
          input.end()
          return done ?? encode({ data }, picture, options, codec, platform)
        },
        stop: () => input.stop(limitExceeded('The file is no longer needed.')),
      }
    },
  })
}
