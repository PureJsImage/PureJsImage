import { ImageError, type ImageSink } from 'purejsimage'
import { type ConvertRecipe, type ConvertResult, convert } from 'purejsimage/convert'

export const recipe = { format: 'jpeg', width: 800, quality: 80 } as const

export async function thumbnail(
  file: Uint8Array,
  sink: ImageSink,
  maxManagedBytes = 8 * 1024 * 1024,
  request: ConvertRecipe = recipe,
) {
  let result: ConvertResult
  try {
    result = await convert(file, request, { maxManagedBytes })
  } catch (error) {
    const details = error instanceof ImageError ? error.details : undefined
    if (
      details?.stage === 'plan' &&
      details.limit === 'maxManagedBytes' &&
      details.bytesWritten === 0 &&
      details.alternatives?.some((item) => item.change === 'sink' && item.sameOutput)
    ) {
      return convert(file, request, { maxManagedBytes, sink })
    }
    await sink.abort(error)
    throw error
  }

  const { bytes, ...facts } = result
  try {
    await sink.write(bytes)
    await sink.close()
    return facts
  } catch (error) {
    await sink.abort(error)
    throw error
  }
}
