import { ImageError, invalidInput } from './errors.ts'

export interface ImageLimits {
  maxWidth: number
  maxHeight: number
  maxPixels: number
  maxInputBytes: number
  maxFrames: number
  /** Optional limit on total canvas pixels when decoding a whole animation. */
  maxAnimationPixels?: number
  /** WebP lossless and compressed alpha Huffman tables per frame. Defaults to 8 MiB. */
  maxWebpHuffmanBytes?: number
  maxDecodedBytes: number
}

export type ImageLimitOptions = Partial<ImageLimits>

// Keep writer defaults independent of the source size accepted by the readers.
export const defaultOutputBytes = 128 * 1024 * 1024

const defaults = Object.freeze({
  maxWidth: 100_000,
  maxHeight: 100_000,
  maxPixels: 268_435_456,
  maxInputBytes: 268_435_456,
  maxFrames: 1_000,
  maxWebpHuffmanBytes: 8 * 1024 * 1024,
  maxDecodedBytes: 1_073_741_824,
})
export const defaultImageLimits: Readonly<ImageLimits> = defaults

export const positiveInteger = (name: string, value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

// A direct codec call can omit newer limits even when it supplies ImageLimits.
export const resolveImageLimit = (
  options: ImageLimitOptions,
  name: keyof typeof defaults,
): number => positiveInteger(name, options[name] ?? defaults[name])

const limitNames = Object.keys(defaults).filter(
  (key): key is keyof typeof defaults => key in defaults,
)

// Inspection gives a codec fewer pixels to protect a full preview canvas. Errors name the limit of
// the caller, which stays with every copy.
export const canvasLimits = Symbol()
interface CanvasLimits {
  readonly [canvasLimits]?: { readonly maxPixels: number; readonly maxWorkingBytes: number }
}

export const resolveLimits = (
  options?: ImageLimitOptions & CanvasLimits,
): Readonly<ImageLimits> => {
  if (options === undefined) return defaults
  const canvas = options[canvasLimits]
  const limits: ImageLimits = { ...defaults, ...(canvas && { [canvasLimits]: canvas }) }
  for (const name of limitNames) limits[name] = resolveImageLimit(options, name)
  const { maxAnimationPixels } = options
  if (maxAnimationPixels !== undefined)
    limits.maxAnimationPixels = positiveInteger('maxAnimationPixels', maxAnimationPixels)
  return Object.freeze(limits)
}

/**
 * Limits on the sizes that a file declares, for a reader that holds only the region it is asked
 * for. A size counts only when the caller limits it. Use `resolveLimits` for what a read holds.
 */
export const resolveDeclaredLimits = (options: ImageLimitOptions = {}): Readonly<ImageLimits> => {
  const limits = { ...options }
  for (const name of limitNames) {
    if (name !== 'maxWebpHuffmanBytes') limits[name] = options[name] ?? Number.MAX_SAFE_INTEGER
  }
  return resolveLimits(limits)
}

function checkLimit<Name extends keyof ImageLimits | 'maxWorkingBytes'>(
  limit: Name,
  limits: Partial<Record<Name, number>>,
  required: number | bigint,
  subject: string,
  unit: 'bytes' | 'pixels' | 'frames' = 'pixels',
  stage: 'open' | 'decode' | 'plan' = 'decode',
) {
  // An inner step can have nothing left. Only a missing limit is a mistake of the caller.
  const left: unknown = limits[limit]
  const allowed = typeof left === 'number' && left < 1 ? 0 : positiveInteger(limit, left)
  if (required <= allowed) return
  const message = /^max(Width|Height|Frames)$/u.test(limit)
    ? `${subject} ${required} exceeds ${limit} ${allowed}`
    : `${subject} ${required} ${unit}; ${limit} is ${allowed}`
  throw new ImageError('LIMIT_EXCEEDED', message, {
    details: {
      stage,
      limit,
      unit,
      allowed,
      ...(required <= Number.MAX_SAFE_INTEGER && { required: Number(required) }),
    },
  })
}

// Called on known frame counts before allocating a compositor. Small frame rectangles
// still produce a full canvas. Playback loops do not add work to the transcode.
export const validateAnimationPixels = (
  width: number,
  height: number,
  frames: number,
  limits: ImageLimits,
): void => {
  if (limits.maxAnimationPixels === undefined) return
  const pixels = BigInt(width) * BigInt(height) * BigInt(frames)
  checkLimit('maxAnimationPixels', limits, pixels, 'Animation has', 'pixels', 'plan')
}

export const validateInputSize = (size: number, limits: ImageLimits): void => {
  if (!Number.isSafeInteger(size) || size < 0) throw invalidInput('Input size is invalid')
  checkLimit('maxInputBytes', limits, size, 'Input is', 'bytes', 'open')
}

export const validateImageDimensions = (
  width: number,
  height: number,
  frames: number,
  limits: ImageLimits & CanvasLimits,
  decodedBytesPerPixel = 4,
): void => {
  positiveInteger('Decoded bytes per pixel', decodedBytesPerPixel)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw invalidInput(`Invalid image dimensions: ${width}x${height}`)
  }
  checkLimit('maxWidth', limits, width, 'Image width')
  checkLimit('maxHeight', limits, height, 'Image height')
  if (!Number.isInteger(frames) || frames < 1) throw invalidInput(`Invalid frame count: ${frames}`)
  checkLimit('maxFrames', limits, frames, 'Image frame count', 'frames')

  const pixels = BigInt(width) * BigInt(height)
  const canvas = limits[canvasLimits]
  checkLimit('maxPixels', canvas ?? limits, pixels, 'Image has')
  checkDecodedBytes(
    limits,
    pixels * BigInt(canvas ? Math.max(4, decodedBytesPerPixel) : decodedBytesPerPixel),
    'Image needs',
  )
  // A decoder can lower the pixels further for its own storage.
  checkLimit('maxPixels', limits, pixels, 'Image has')
}

/** Name the limit that the caller has to raise. */
export const checkDecodedBytes = (
  limits: ImageLimits & CanvasLimits,
  required: bigint,
  subject: string,
): void => {
  const canvas = limits[canvasLimits]
  if (canvas && canvas.maxWorkingBytes <= limits.maxDecodedBytes)
    checkLimit('maxWorkingBytes', canvas, required, subject, 'bytes')
  else checkLimit('maxDecodedBytes', limits, required, subject, 'bytes')
}
