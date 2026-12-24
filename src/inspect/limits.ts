import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import { type ImageCodec, sourceFacts } from '../codec.ts'
import { limitExceeded } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { defaultImageLimits, resolveLimits } from '../limits.ts'
import { positiveInteger, recordValue } from '../scientific/input-values.ts'
import type { PhotoMetadata } from './discover.ts'
import type { InspectionLimits } from './types.ts'

const mib = 1024 * 1024
/** Pages are read one at a time, so a file can have more of them than an animation has frames. */
export const maxPages = 16_384
type Limits = Required<InspectionLimits>

const names = [
  'maxWorkingBytes',
  'maxInputBytes',
  'maxPixels',
  'maxDecodedBytes',
  'maxPageSteps',
  'maxMetadataBytes',
  'maxMetadataReads',
  'maxExecutionBytes',
  'maxExecutionReads',
  'maxIdentityBytes',
] as const satisfies readonly (keyof Limits)[]

/** Keep inspection independent of the fixed budgets in saved numerical jobs. */
export function inspectionLimits(value: unknown): Limits {
  const given = recordValue(value === undefined ? {} : value, 'Inspection limits')
  checkKeys(given, names, 'limit')
  const {
    maxWorkingBytes = 512 * mib,
    maxInputBytes = defaultImageLimits.maxInputBytes,
    maxPixels = defaultImageLimits.maxPixels,
    maxDecodedBytes = defaultImageLimits.maxDecodedBytes,
    maxPageSteps = 600_000_000,
    ...reads
  } = given
  const working = positiveInteger(maxWorkingBytes, 'maxWorkingBytes')
  if (working > 1024 * mib) throw limitExceeded('maxWorkingBytes cannot exceed 1 GiB')
  return Object.freeze({
    ...resolveMeasurementLimits({
      maxMetadataBytes: 64 * mib,
      maxMetadataReads: 16384,
      maxExecutionBytes: 512 * mib,
      ...reads,
    }),
    maxWorkingBytes: working,
    maxInputBytes: positiveInteger(maxInputBytes, 'maxInputBytes'),
    maxPixels: positiveInteger(maxPixels, 'maxPixels'),
    maxDecodedBytes: positiveInteger(maxDecodedBytes, 'maxDecodedBytes'),
    maxPageSteps: positiveInteger(maxPageSteps, 'maxPageSteps'),
  })
}

/** JPEG and PSD stream rows. JPEG XL limits the display canvas and the decoder's private storage separately. */
export function imageLimits(limits: Limits, codec: ImageCodec) {
  const { maxInputBytes, maxPixels, maxDecodedBytes, maxWorkingBytes } = limits
  if (codec[sourceFacts]?.streamsRows || codec[sourceFacts]?.separateDecoderBudget)
    return resolveLimits({ maxInputBytes, maxPixels, maxDecodedBytes })
  const bytes = Math.min(maxWorkingBytes, maxDecodedBytes)
  return resolveLimits({
    maxInputBytes,
    maxPixels: Math.min(maxPixels, Math.max(1, Math.floor(bytes / 4))),
    maxDecodedBytes: bytes,
    ...(codec[sourceFacts]?.frameGeometry ? { maxFrames: maxPages } : {}),
  })
}

export function imageConstraint(metadata: PhotoMetadata, limits: Limits, codec: ImageCodec) {
  const { width, height, bitDepth = 8, hasAlpha } = metadata
  const pixels = width * height
  if (!Number.isSafeInteger(pixels) || pixels > limits.maxPixels)
    return `Image has ${pixels} pixels. Raise maxPixels (${limits.maxPixels}) or use a smaller source.`
  const colors = metadata.colorSpace === 'gray' ? 1 : 3
  const channels = metadata.channels ?? metadata.components ?? colors + Number(hasAlpha)
  const deep = codec[sourceFacts]?.deepSamples && bitDepth > 8
  const sampleBytes = metadata.sampleFormat === 'floating-point' ? 4 : deep ? 2 : 1
  const samples = metadata.decodedBytes ?? pixels * channels * sampleBytes
  const bytes = Math.max(4 * pixels, samples)
  if (bytes > limits.maxDecodedBytes)
    return `Image needs ${bytes} decoded bytes. Raise maxDecodedBytes (${limits.maxDecodedBytes}) or use a smaller source.`
  if (metadata.decoderBytes && metadata.decoderBytes > limits.maxDecodedBytes)
    return `The decoder needs at least ${metadata.decoderBytes} bytes. Raise maxDecodedBytes (${limits.maxDecodedBytes}) or use a smaller source.`
  if (!codec[sourceFacts]?.streamsRows && bytes > limits.maxWorkingBytes) {
    const needed = bytes.toLocaleString('en-US')
    const allowed = limits.maxWorkingBytes.toLocaleString('en-US')
    return `This image needs a preview budget of ${needed} bytes even for a crop. Use a smaller source or raise maxWorkingBytes (currently ${allowed}) in "limits".`
  }
  return undefined
}

interface Size {
  readonly width: number
  readonly height: number
}

/** Keep small planes exact. Above four megapixels read a display grid when possible. */
export function displayPlane(
  source: Size,
  bounds: Size,
  pixelBytes: number,
  regions: boolean,
  maxBytes: number,
  target?: Size,
) {
  const pixels = source.width * source.height
  const bytes = Math.max(4, pixelBytes) * pixels + source.height * 4
  if (pixels <= 4_194_304 && bytes <= maxBytes)
    return { width: source.width, height: source.height, sampled: false as const }
  const scale = Math.min(bounds.width / source.width, bounds.height / source.height, 1)
  if (!regions || scale === 1)
    return pixels <= 16_777_216 && bytes <= maxBytes
      ? { width: source.width, height: source.height, sampled: false as const }
      : undefined
  const width = target?.width ?? Math.max(1, Math.round(source.width * scale))
  const height = target?.height ?? Math.max(1, Math.round(source.height * scale))
  const rowBytes = source.width * pixelBytes
  // Reserve the index, packed samples and display conversion before sizing the
  // reusable band. copyNativePlane also tracks four bytes per source row.
  const remaining = maxBytes - 4 * width - width * height * (pixelBytes + 12)
  const maxBandRows = Math.floor(Math.min(remaining, 16 * mib) / (rowBytes + 4))
  if (maxBandRows < 1 || rowBytes > 8 * mib || source.width * height > 67_108_864) return undefined
  return { width, height, sampled: true as const, maxBandRows }
}
