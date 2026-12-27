import type { ImageDecoder, ImageMetadata } from '../codec.ts'
import { sourceFacts } from '../codec.ts'
import {
  isSrgbGamma,
  linearToSrgb,
  nclxToLinear,
  parseGrayIccTransform,
  parseGrayIccTransform16,
} from '../codecs/icc.ts'
import type { Tile } from '../engine/types.ts'
import type { ImageLimits } from '../limits.ts'
import { pixelStorage } from '../pixel.ts'
import { storedBits } from '../stored-bits.ts'
import { depthNotes } from './color-notes.ts'
import { grayAvifProfile } from './photo.ts'
import { short } from './shared/words.ts'
import type { usesCodec } from './source.ts'

/**
 * Decoders stretch gray of 9 to 15 bits to 16 bits, and turn it round when 0 is white. Get the
 * numbers of the file back. `white` is the largest one.
 */
function storedGray(tile: Tile, white: number | undefined, inverted: boolean): Tile {
  const { data } = tile
  if (!(data instanceof Uint8Array || data instanceof Uint16Array)) return tile
  const largest = data instanceof Uint8Array ? 255 : 65535
  const factor = (white ?? largest) / largest
  for (let i = 0; i < data.length; i++) {
    const value = data[i] ?? 0
    data[i] = Math.round((inverted ? largest - value : value) * factor)
  }
  return tile
}

/**
 * Decoders give colors for gray AVIF and for some gray JPEG XL files. Take one of the three equal
 * channels, as the numbers of the file.
 */
function grayDecoder(
  decoder: ImageDecoder,
  { bitDepth = 8, sampleFormat }: Pick<ImageMetadata, 'bitDepth' | 'sampleFormat'>,
): ImageDecoder {
  const { width, height, capabilities, storage, colorSemantics } = decoder
  const { channels, bytesPerSample } = pixelStorage(decoder.pixelFormat)
  const pixelBytes = channels * bytesPerSample
  const float = sampleFormat === 'floating-point'
  const pixelFormat = float ? 'grayf32' : bitDepth > 8 ? 'gray16' : 'gray8'
  const size = pixelStorage(pixelFormat).bytesPerSample
  const white = float ? 1 : 2 ** bitDepth - 1
  return {
    width,
    height,
    capabilities,
    pixelFormat,
    ...(storage ? { storage } : {}),
    ...(colorSemantics ? { colorSemantics: { ...colorSemantics, family: 'gray' } } : {}),
    async *decode(request) {
      for await (const { data, stride, release, ...block } of decoder.decode(request)) {
        const { width, height } = block
        const from = new DataView(data.buffer, data.byteOffset, data.byteLength)
        const gray = new Uint8Array(size * width * height)
        const to = new DataView(gray.buffer)
        for (let y = 0, i = 0; y < height; y++)
          for (let x = 0; x < width; x++, i += size) {
            const at = y * stride + x * pixelBytes
            const value =
              (bytesPerSample === 4
                ? from.getFloat32(at)
                : bytesPerSample === 1
                  ? from.getUint8(at) / 255
                  : from.getUint16(at) / 65535) * white
            if (float) to.setFloat32(i, value)
            else {
              const number = Math.max(0, Math.min(white, Math.round(value)))
              if (size === 1) gray[i] = number
              else to.setUint16(i, number)
            }
          }
        release?.()
        yield { ...block, stride: size * width, format: pixelFormat, data: gray }
      }
    },
  }
}

/** A gray file keeps its numbers. Only pictures use the curve that it states. */
function grayDisplay(
  { expandedGrayMax: white = 255, colorSemantics, pixelFormat }: ImageDecoder,
  metadata: ImageMetadata,
) {
  const bitDepth = storedBits(metadata)
  const { bytesPerSample } = pixelStorage(pixelFormat)
  const notes = depthNotes(bitDepth, 8 * bytesPerSample, false)
  if (white < 255)
    notes.push(
      `The file stores numbers from 0 to ${white}. They were multiplied by ${short(255 / white)} to give samples from 0 to 255.`,
    )
  const transfer = colorSemantics?.transfer
  const avif = grayAvifProfile(metadata)
  const code = avif?.transferCharacteristics
  // An 8-bit PNG can carry gAMA even when its decoder treats the curve as sRGB.
  const headerGamma =
    transfer?.kind === 'srgb' && metadata.gamma && isSrgbGamma(metadata.gamma)
      ? 1 / metadata.gamma
      : undefined
  const gamma =
    transfer?.kind === 'linear' || code === 8
      ? 1
      : transfer?.kind === 'gamma'
        ? transfer.exponent
        : headerGamma
  const last = pixelFormat === 'gray8' ? 255 : 65535
  const unit = 2 ** (bitDepth - 8)
  const range = avif && !avif.fullRange ? ([16 * unit, 235 * unit] as const) : undefined
  if (range)
    notes.push(
      `The file uses the limited video range. Black is ${range[0]} and white is ${range[1]}.`,
    )
  if (code && avif?.primaries !== 2 && [1, 6, 14, 15].includes(code)) {
    notes.push(
      `Measurements use the stored samples. Pictures apply transfer characteristic ${code}.`,
    )
    return {
      notes,
      range,
      grayCurve: Uint8Array.from({ length: last + 1 }, (_, i) =>
        Math.round(255 * linearToSrgb(nclxToLinear(code, i / last))),
      ),
    }
  }
  if (!gamma) return { notes, range, grayCurve: undefined }
  if (isSrgbGamma(1 / gamma)) {
    notes.push(
      `Measurements use the stored samples. Pictures treat the file's gamma of ${short(gamma)} as sRGB.`,
    )
    return { notes, range, grayCurve: undefined }
  }
  notes.push(
    `Measurements use the stored samples. Pictures apply the file's gamma of ${short(gamma)}.`,
  )
  const grayCurve = Uint8Array.from({ length: last + 1 }, (_, i) =>
    Math.round(255 * linearToSrgb((i / last) ** gamma)),
  )
  return { notes, range, grayCurve }
}

export async function grayPhoto(
  made: ImageDecoder,
  { metadata, codec, source }: NonNullable<ReturnType<typeof usesCodec>>,
  limits: ImageLimits,
) {
  const reduced =
    (codec.format === 'avif' || codec[sourceFacts]?.normalizeDepth) &&
    /^rgba?(?:8|16|f32)$/u.test(made.pixelFormat)
  const decoder = reduced ? grayDecoder(made, metadata) : made
  const { expandedGrayMax = 0, whiteIsZero, colorSemantics } = decoder
  const white = expandedGrayMax > 255 && expandedGrayMax < 65535 ? expandedGrayMax : undefined
  const inverted = whiteIsZero === 'inverted'
  const restore = white || inverted ? (tile: Tile) => storedGray(tile, white, inverted) : undefined
  const display = grayDisplay(decoder, metadata)
  if (colorSemantics?.transfer.kind === 'source-profile' && codec.preservedMetadata) {
    const { icc } = await codec.preservedMetadata(source, limits)
    if (icc) {
      const grayCurve =
        decoder.pixelFormat === 'gray8'
          ? parseGrayIccTransform(icc)
          : Uint8Array.from(parseGrayIccTransform16(icc), (v) => Math.round(v / 257))
      return {
        decoder,
        reduced,
        white,
        restore,
        range: undefined,
        notes: [...display.notes, 'Only pictures apply the gray profile.'],
        grayCurve,
      }
    }
  }
  return { decoder, reduced, white, restore, ...display }
}
