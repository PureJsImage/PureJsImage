import { invalidInput } from '../errors.ts'
import type { Session } from '../inspect/inspect.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { resolveLimits } from '../limits.ts'
import { rawInput } from '../raw-input.ts'
import type { PhotoFile } from './photo.ts'
import type { ConvertPixels } from './types.ts'

/** Let the ordinary photo path borrow a canvas or a rasterized SVG. */
export async function pixelPhoto(
  input: ConvertPixels,
  limits: PhotoFile['limits'],
): Promise<PhotoFile> {
  const {
    data,
    width,
    height,
    format = 'rgba8',
    alpha = 'straight',
    stride,
    colorSpace = 'srgb',
  } = input
  if (colorSpace !== 'srgb')
    throw invalidInput(
      'Convert the canvas to sRGB first. Use getImageData with colorSpace: "srgb".',
    )
  if (format !== 'rgba8') throw invalidInput('Pass RGBA pixels with format "rgba8".')
  const resolved = resolveLimits(limits)
  const { source, codec } = rawInput(
    data,
    { width, height, format, ...(stride !== undefined && { stride }), alpha, ownership: 'borrow' },
    resolved,
  )
  if (
    data.byteLength !== source.size &&
    (stride === undefined || data.byteLength !== stride * height)
  )
    throw invalidInput('The pixel data is longer than the given height and stride.')
  // This private reader comes first, even when a pixel resembles a file signature.
  return {
    source,
    codec: { ...codec, detect: () => true },
    metadata: await codec.metadata(source, resolved),
    limits,
  }
}

/** Give a saved program the same borrowed reader as the conversion. */
export async function pixelSession(
  input: ConvertPixels,
  options: InspectionOptions,
): Promise<Session> {
  const { inspectionLimits } = await import('../inspect/limits.ts')
  const { acquire } = await import('../inspect/inspect.ts')
  const photo = await pixelPhoto(input, inspectionLimits(options.limits))
  return acquire(photo.source, options, async ({ primary }) => ({
    kind: 'image',
    ...photo,
    source: primary.source,
  }))
}
