import type { DecoderOptions, ImageCodec } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { photoGeometry } from '../inspect/geometry.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { ImageLimits } from '../limits.ts'
import { type CropOptions, type ResizeOptions, readPixels } from '../pipeline.ts'
import { orderedPixelBlocks, type PixelBlock, type PixelFormat } from '../pixel.ts'
import type { ImageSource } from '../source.ts'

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
