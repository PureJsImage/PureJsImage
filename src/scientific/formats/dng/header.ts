import type { AbortOptions } from '../../../abort.ts'
import { openTiffDocument } from '../../../codecs/tiff.ts'
import { isTiff } from '../../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../../errors.ts'
import type { ImageSource } from '../../../source.ts'
import type { TiffDirectory } from '../../../tiff/types.ts'

export async function isDng(source: ImageSource, options: AbortOptions) {
  if (source.size < 8) return false
  const h = await source.read(0, 8, options)
  if (!isTiff(h)) return false
  const le = h[0] === 73
  const view = new DataView(h.buffer, h.byteOffset, h.length)
  if (view.getUint16(2, le) !== 42) return false
  const offset = view.getUint32(4, le)
  if (offset < 8 || offset + 2 > source.size) return false
  // Nearly every directory fits in 1 KiB, so one request over a network is enough.
  let bytes = await source.read(offset, Math.min(1024, source.size - offset), options)
  let d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const end = Math.min(16384, 2 + 12 * d.getUint16(0, le), source.size - offset)
  if (end > bytes.length) {
    bytes = await source.read(offset, end, options)
    d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  }
  for (let i = 2; i + 12 <= end; i += 12) if (d.getUint16(i, le) === 50706) return true
  return false
}

export async function numbers(
  d: TiffDirectory,
  tag: number,
  fallback: readonly number[] = [],
  max = 64,
) {
  if ((d.getTagInfo?.(tag)?.count ?? 0) > max)
    throw limitExceeded(`Too many values for DNG tag ${tag}`)
  const v = await d.getTag(tag)
  if (!v) return fallback
  if (v.kind !== 'numbers' || !v.values.every(Number.isFinite))
    throw invalidInput(`Invalid DNG tag ${tag}`)
  return v.values
}
export async function one(d: TiffDirectory, tag: number, fallback: number) {
  return (await numbers(d, tag, [], 1))[0] ?? fallback
}

export type DngPicture = {
  readonly index: number
  readonly role: 'mosaic' | 'linear' | 'preview' | 'mask' | 'other'
  readonly width: number
  readonly height: number
  readonly compression: number
}
export async function header(source: ImageSource, options: AbortOptions) {
  const t = await openTiffDocument(source, {
    maxFrames: 64,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  const root = t.directories[0]
  if (!root || (await numbers(root, 50706))[0] !== 1)
    throw unsupportedOperation('Expected a DNG 1.x file. Export the camera file as DNG.')
  const pictures: DngPicture[] = []
  let raw: TiffDirectory | undefined
  for (const d of t.directories) {
    const { index, width, height, compression, photometric: p } = d
    const type = await one(d, 254, 0)
    const role =
      type === 0 && p === 32803
        ? 'mosaic'
        : type === 0 && p === 34892
          ? 'linear'
          : type & 4
            ? 'mask'
            : (type === 1 || type === 65537) && [1, 2, 6].includes(p)
              ? 'preview'
              : 'other'
    if (role === 'linear' || role === 'mosaic') {
      if (raw)
        throw unsupportedOperation(
          'Multiple primary raw images in DNG. Export one picture at a time.',
        )
      raw = d
    }
    pictures.push({ index, width, height, role, compression })
  }
  if (!raw) throw unsupportedOperation('DNG has no primary CFA or LinearRaw image.')
  const { width, height, samplesPerPixel: channels } = raw
  const bits = raw.bitsPerSample[0] ?? 0
  const float = raw.sampleFormats[0] === 3
  if (width * height > 268435456) throw limitExceeded('DNG exceeds 268 million pixels.')
  if (
    raw.planar ||
    ![1, 3].includes(channels) ||
    (raw.photometric === 32803 && channels !== 1) ||
    raw.bitsPerSample.some((b) => b !== bits) ||
    raw.sampleFormats.some((f) => f !== (float ? 3 : 1)) ||
    !(float ? [16, 32].includes(bits) : bits >= 1 && bits <= 16)
  )
    throw unsupportedOperation(
      'Use unsigned 1 to 16 bit or floating 16 or 32 bit DNG with one or three interleaved samples.',
    )
  const activeArea = await numbers(raw, 50829, [0, 0, height, width], 4)
  const [top = -1, left = -1, bottom = -1, right = -1] = activeArea
  const [dx = 0, dy = 0] = await numbers(raw, 50719, [], 2)
  const [cw = right - left, ch = bottom - top] = await numbers(raw, 50720, [], 2)
  const crop = {
    x: left + Math.round(dx),
    y: top + Math.round(dy),
    width: Math.round(cw),
    height: Math.round(ch),
  }
  const orientation = await one(root, 274, 1)
  if (
    !activeArea.every(Number.isInteger) ||
    top < 0 ||
    left < 0 ||
    bottom > height ||
    right > width ||
    crop.x < left ||
    crop.y < top ||
    crop.width < 1 ||
    crop.height < 1 ||
    crop.x + crop.width > right ||
    crop.y + crop.height > bottom ||
    !Number.isInteger(orientation) ||
    orientation < 1 ||
    orientation > 8
  )
    throw invalidInput('Invalid DNG active area, default crop or orientation.')
  const cfa = await numbers(raw, 33422)
  const blackLevel = await numbers(raw, 50714, channels === 3 ? [0, 0, 0] : [0], 4096)
  const whiteLevel = await numbers(raw, 50717, [float ? 1 : 2 ** bits - 1], 3)
  const blackRepeat = await numbers(raw, 50713, [1, 1], 2)
  const cfaRepeat = await numbers(raw, 33421, [], 2)
  const info = {
    pictures,
    activeArea,
    crop,
    orientation,
    cfa,
    cfaRepeat,
    blackLevel,
    blackRepeat,
    whiteLevel,
    bits,
  }
  return {
    source,
    t,
    root,
    raw,
    width,
    height,
    channels,
    bits,
    float,
    top,
    left,
    bottom,
    right,
    info,
  }
}
export type Dng = Awaited<ReturnType<typeof header>>
