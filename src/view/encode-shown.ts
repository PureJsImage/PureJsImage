import { jpegCodec } from '../codec-entries/jpeg.ts'
import { pngCodec } from '../codec-entries/png.ts'
import { SeenRows } from '../convert/rows.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { FormatPlatform } from '../inspect/formats.ts'

/** Above this share of equal neighbors a picture is a drawing or a screenshot, as in `convert`. */
const flatShare = 0.5
/** Common services take 5 MB of base64 for one picture, which is 3.75 MB of file. */
const mostBytes = 3_750_000
/** Sharp enough for small letters. */
const quality = 90

const white = 255
/** The colors behind a transparent picture that are tried. */
const backgrounds = [white, 0, 128] as const
/** A color that differs less from what is behind it is hard to see. */
const leastContrast = 48

export const hexGray = (gray: number) => `#${gray.toString(16).padStart(2, '0').repeat(3)}`

/**
 * What lies behind a transparent picture. White is usual. White letters without a background would
 * disappear on it, so another gray is used when that shows clearly more of the picture.
 */
export function chooseBackground(rgba: Uint8Array): string {
  let all = 0
  const hidden = backgrounds.map(() => 0)
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3] ?? 0
    if (!alpha) continue
    all++
    const red = rgba[i] ?? 0
    const green = rgba[i + 1] ?? 0
    const blue = rgba[i + 2] ?? 0
    for (let b = 0; b < backgrounds.length; b++) {
      const gray = backgrounds[b] ?? 0
      const most = Math.max(Math.abs(red - gray), Math.abs(green - gray), Math.abs(blue - gray))
      if (most * alpha < 255 * leastContrast) hidden[b] = (hidden[b] ?? 0) + 1
    }
  }
  const [onWhite = 0] = hidden
  const best = hidden.indexOf(Math.min(...hidden))
  // A picture on white paper has white parts too. Only a clear gain is worth an unusual color.
  const clear = onWhite > 0.1 * all && (hidden[best] ?? 0) < onWhite / 2
  return hexGray(backgrounds[clear ? best : 0] ?? white)
}

/** The pixels of a finished picture, with one byte each when all of them are gray. */
export interface Flat {
  readonly data: Uint8Array
  readonly channels: 1 | 3
  readonly format: 'gray8' | 'rgb8'
}

/** Put a picture on a background. */
export function flattened(rgba: Uint8Array, background: string): Flat {
  const value = Number.parseInt(background.slice(1), 16)
  const behind = [value >> 16, (value >> 8) & 255, value & 255] as const
  const pixels = rgba.length / 4
  const rgb = new Uint8Array(3 * pixels)
  let gray = true
  for (let from = 0, to = 0; from < rgba.length; from += 4, to += 3) {
    const alpha = rgba[from + 3] ?? 0
    for (let c = 0; c < 3; c++) {
      const color = rgba[from + c] ?? 0
      rgb[to + c] =
        alpha === 255 ? color : Math.round((color * alpha + (behind[c] ?? 0) * (255 - alpha)) / 255)
    }
    if (rgb[to] !== rgb[to + 1] || rgb[to] !== rgb[to + 2]) gray = false
  }
  if (!gray) return { data: rgb, channels: 3, format: 'rgb8' }
  for (let i = 0; i < pixels; i++) rgb[i] = rgb[3 * i] ?? 0
  return { data: rgb.subarray(0, pixels), channels: 1, format: 'gray8' }
}

export const isTransparent = (rgba: Uint8Array) => {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true
  return false
}

export interface EncodedPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png' | 'image/jpeg'
}

/** PNG keeps drawings and screenshots exact. A photo as PNG would be several times larger. */
export async function encodeShown(
  { data, channels, format }: Flat,
  { width, height }: { readonly width: number; readonly height: number },
  platform: FormatPlatform,
  wanted?: 'png' | 'jpeg',
): Promise<EncodedPicture> {
  const seen = new SeenRows({ width, height, pixelFormat: format }, true)
  seen.add({ x: 0, y: 0, width, height, stride: channels * width, format, data })
  const library = createImageLibraryForPlatform([pngCodec, jpegCodec], platform)
  const image = library.fromRaw(data, { width, height, format, ownership: 'borrow' })
  if (wanted ? wanted === 'png' : width === 1 || seen.repeated > flatShare) {
    const bytes = await image.png().toUint8Array()
    if (wanted || bytes.length <= mostBytes) return { bytes, mimeType: 'image/png' }
  }
  const jpeg = image.jpeg({ quality, chromaSubsampling: '444' })
  return { bytes: await jpeg.toUint8Array(), mimeType: 'image/jpeg' }
}

export interface Span {
  /** The shade that 1% of the pixels are above. */
  readonly high: number
  /** All shades, but for a few pixels in ten thousand on each side. */
  readonly least: number
  readonly most: number
  /** Every pixel has the same color. The shades alone cannot tell, as red and white are equally bright. */
  readonly uniform: boolean
}

/** Whether every pixel equals the one before it. A picture with content ends the loop early. */
const isUniform = ({ data, channels }: Flat) => {
  for (let i = channels; i < data.length; i++) if (data[i] !== data[i - channels]) return false
  return true
}

/** The shades of a picture, by the brightest color of each pixel. */
export function spanOf(flat: Flat): Span {
  const { data, channels } = flat
  const counts = new Float64Array(256)
  for (let i = 0; i < data.length; i += channels) {
    let shade = data[i] ?? 0
    for (let c = 1; c < channels; c++) shade = Math.max(shade, data[i + c] ?? 0)
    counts[shade] = (counts[shade] ?? 0) + 1
  }
  const all = data.length / channels
  /** The shade at a place in the row of all pixels, from dark to bright. */
  const at = (place: number) => {
    let shade = 0
    for (let seen = counts[0] ?? 0; seen <= place && shade < 255; seen += counts[shade] ?? 0)
      shade++
    return shade
  }
  return {
    high: at(0.99 * all),
    least: at(0.0002 * all),
    most: at(0.9998 * all - 1),
    uniform: isUniform(flat),
  }
}
