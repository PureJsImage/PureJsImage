import type { DecoderOptions, ImageCodec } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { photoGeometry } from '../inspect/geometry.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { ImageLimits } from '../limits.ts'
import { type CropOptions, type ResizeOptions, readPixels } from '../pipeline.ts'
import { orderedPixelBlocks, type PixelBlock, type PixelFormat } from '../pixel.ts'
import type { ImageSource } from '../source.ts'

/** Pixels that the photo pipeline resizes in the same way as a file that it writes. */
const plain = /^(?:gray|rgb|rgba)(?:8|16)$/u

/** The pixels that the pipeline gives for a stored format, or nothing when it is no plain photo. */
export function smallerFormat(
  codec: ImageCodec,
  stored: PixelFormat,
  { fit }: ResizeOptions,
): PixelFormat | undefined {
  // JPEG XL samples do not have to fill whole bytes, so its colors become bytes first.
  const format =
    codec.format !== 'jpegxl'
      ? stored
      : stored.startsWith('rgba')
        ? 'rgba8'
        : stored.startsWith('rgb')
          ? 'rgb8'
          : undefined
  if (!format || !plain.test(format)) return
  // The border of `contain` has a color.
  if (fit !== 'contain') return format
  return format === 'gray8' ? 'rgb8' : format === 'gray16' ? 'rgb16' : format
}

export interface PhotoInput {
  readonly codec: ImageCodec
  readonly source: ImageSource
  readonly limits: ImageLimits
  readonly options: DecoderOptions
  readonly geometry: ReturnType<typeof photoGeometry>
  readonly platform: PreviewPlatform
}

/**
 * Rows of the picture that `crop().autoOrient().resize()` gives. The pipeline decodes a JPEG at a
 * reduced size where it can.
 */
export async function* smallerRows(
  { codec, source, limits, options, geometry, platform }: PhotoInput,
  area: CropOptions,
  resize: ResizeOptions,
  format: PixelFormat,
): AsyncGenerator<PixelBlock> {
  const { signal, frame, colorOutput, alphaOutput } = options
  const library = createImageLibraryForPlatform([codec], platform)
  const opened = await library.open(source, {
    limits,
    ...(colorOutput ? { colorOutput } : {}),
    ...(alphaOutput ? { alphaOutput } : {}),
    ...(frame === undefined ? {} : { frame }),
    ...(signal ? { signal } : {}),
  })
  const { x, y, width, height } = area
  const whole = !x && !y && width === geometry.width && height === geometry.height
  const upright = (whole ? opened : opened.crop(geometry.stored(area))).autoOrient()
  const image =
    codec.format === 'jpegxl'
      ? upright.convertPixelFormat({ format: format === 'rgba8' ? 'rgba8' : 'rgb8' })
      : upright
  const ready = Promise.withResolvers<AsyncIterable<PixelBlock>>()
  const done = Promise.withResolvers<void>()
  const running = image
    .resize(resize)
    [readPixels](signal ? { signal } : {}, async (blocks, width, height, made) => {
      if (made !== format) throw invalidInput('The photo has other pixels than its header says')
      ready.resolve(orderedPixelBlocks(blocks, width, height, format, signal))
      // The rows are read outside, and the decoder ends when they are not needed any more.
      await done.promise
    })
  running.catch(ready.reject)
  try {
    yield* await ready.promise
  } finally {
    done.resolve()
    await running.catch(() => {})
  }
}
