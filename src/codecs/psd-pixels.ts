import { throwIfAborted } from '../abort.ts'
import type { DecodeRequest, DecoderOptions, ImageDecoder } from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSource } from '../source.ts'
import {
  type CmykIccTransform,
  ColorManagedDecoder,
  ColorManagedDecoder16,
  GrayColorManagedDecoder,
  linearToSrgb,
  MAX_ICC_PROFILE_BYTES,
  parseCmykIccTransform,
  parseCmykIccTransform16,
  parseGrayIccAsRgbTransform,
  parseGrayIccTransform,
  parseGrayIccTransform16,
  parseRgbIccTransform,
  parseRgbIccTransform16,
  writeCmykIcc,
  writeCmykIcc16,
} from './icc.ts'
import { colorChannels, type PsdFile, readResource, resource } from './psd-file.ts'
import type { PsdMask, Rectangle } from './psd-layers.ts'
import { type Plane, planeRowBytes } from './psd-planes.ts'

/** The channels of one picture: the merged one, a layer, or a single channel. */
export interface PsdPicture {
  readonly width: number
  readonly height: number
  /** How `color` is to be understood. A single channel is gray without a profile. */
  readonly mode: PsdFile['mode'] | 'channel'
  readonly color: readonly Plane[]
  readonly alpha?: Plane
  /** The merged picture is stored on white, and the white has to come out again. */
  readonly onWhite: boolean
  readonly masks?: PictureMasks
}

export interface MaskPlane {
  readonly settings: PsdMask
  /** Left out when the mask holds no pixels. */
  readonly plane?: Plane
}

export interface PictureMasks {
  /** The place of the layer, from which the places of the masks are counted. */
  readonly origin: Rectangle
  readonly mask: MaskPlane
  readonly drawn?: MaskPlane
}

export interface PsdPalette {
  /** Red, green, blue and alpha of 256 entries. */
  readonly colors: Uint8Array
  readonly transparent: boolean
}

/** Color samples of one row, from the channel rows to `output`. */
type ColorRow = (
  planes: readonly Uint8Array[],
  from: number,
  count: number,
  output: Uint8Array,
  to: number,
  step: number,
) => void

const bitmapRow: ColorRow = ([bits], from, count, output, to) => {
  if (!bits) return
  // A set bit is ink.
  for (let i = 0; i < count; i++)
    output[to + i] = ((bits[(from + i) >> 3] ?? 0) >> (7 - ((from + i) & 7))) & 1 ? 0 : 255
}

const gray8Row: ColorRow = ([gray], from, count, output, to, step) => {
  if (!gray) return
  if (step === 1) {
    output.set(gray.subarray(from, from + count), to)
    return
  }
  for (let i = 0; i < count; i++, to += step)
    output[to] = output[to + 1] = output[to + 2] = gray[from + i] ?? 0
}

const gray16Row: ColorRow = ([gray], from, count, output, to, step) => {
  if (!gray) return
  if (step === 2) {
    output.set(gray.subarray(2 * from, 2 * (from + count)), to)
    return
  }
  for (let i = 2 * from; i < 2 * (from + count); i += 2, to += step) {
    output[to] = output[to + 2] = output[to + 4] = gray[i] ?? 0
    output[to + 1] = output[to + 3] = output[to + 5] = gray[i + 1] ?? 0
  }
}

const rgb8Row: ColorRow = ([red, green, blue], from, count, output, to, step) => {
  if (!red || !green || !blue) return
  for (let i = from; i < from + count; i++, to += step) {
    output[to] = red[i] ?? 0
    output[to + 1] = green[i] ?? 0
    output[to + 2] = blue[i] ?? 0
  }
}

const rgb16Row: ColorRow = ([red, green, blue], from, count, output, to, step) => {
  if (!red || !green || !blue) return
  for (let i = 2 * from; i < 2 * (from + count); i += 2, to += step) {
    output[to] = red[i] ?? 0
    output[to + 1] = red[i + 1] ?? 0
    output[to + 2] = green[i] ?? 0
    output[to + 3] = green[i + 1] ?? 0
    output[to + 4] = blue[i] ?? 0
    output[to + 5] = blue[i + 1] ?? 0
  }
}

const paletteRow =
  ({ colors, transparent }: PsdPalette): ColorRow =>
  ([indexes], from, count, output, to, step) => {
    if (!indexes) return
    for (let i = from; i < from + count; i++, to += step) {
      const entry = 4 * (indexes[i] ?? 0)
      output[to] = colors[entry] ?? 0
      output[to + 1] = colors[entry + 1] ?? 0
      output[to + 2] = colors[entry + 2] ?? 0
      if (transparent) output[to + 3] = colors[entry + 3] ?? 0
    }
  }

/** The file stores the paper that stays free, so 0 is full ink. */
const cmyk8Row =
  (transform: CmykIccTransform | undefined): ColorRow =>
  ([cyan, magenta, yellow, black], from, count, output, to, step) => {
    if (!cyan || !magenta || !yellow || !black) return
    for (let i = from; i < from + count; i++, to += step) {
      const c = cyan[i] ?? 0
      const m = magenta[i] ?? 0
      const y = yellow[i] ?? 0
      const k = black[i] ?? 0
      if (transform) writeCmykIcc(transform, 255 - c, 255 - m, 255 - y, 255 - k, output, to)
      else {
        output[to] = Math.round((c * k) / 255)
        output[to + 1] = Math.round((m * k) / 255)
        output[to + 2] = Math.round((y * k) / 255)
      }
    }
  }

const read16 = (data: Uint8Array, at: number): number =>
  ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0)

const write16 = (output: Uint8Array, at: number, value: number): void => {
  output[at] = value >>> 8
  output[at + 1] = value
}

const cmyk16Row = (transform: CmykIccTransform | undefined): ColorRow => {
  const color = new Uint16Array(3)
  return ([cyan, magenta, yellow, black], from, count, output, to, step) => {
    if (!cyan || !magenta || !yellow || !black) return
    for (let i = 2 * from; i < 2 * (from + count); i += 2, to += step) {
      const c = read16(cyan, i)
      const m = read16(magenta, i)
      const y = read16(yellow, i)
      const k = read16(black, i)
      if (transform)
        writeCmykIcc16(transform, 65_535 - c, 65_535 - m, 65_535 - y, 65_535 - k, color, 0)
      else {
        color[0] = Math.round((c * k) / 65_535)
        color[1] = Math.round((m * k) / 65_535)
        color[2] = Math.round((y * k) / 65_535)
      }
      write16(output, to, color[0] ?? 0)
      write16(output, to + 2, color[1] ?? 0)
      write16(output, to + 4, color[2] ?? 0)
    }
  }
}

const limit = (value: number): number => (value > 0 ? (value < 1 ? value : 1) : 0)

const labInverse = (value: number): number =>
  value > 6 / 29 ? value ** 3 : (3 * 36 * (value - 4 / 29)) / 841

/** Lab with the D50 white of print, as sRGB from 0 to 1. The numbers are the Bradford matrix. */
function labToSrgb(lightness: number, a: number, b: number, output: Float64Array): void {
  const middle = (lightness + 16) / 116
  const x = 0.96422 * labInverse(middle + a / 500)
  const y = labInverse(middle)
  const z = 0.82521 * labInverse(middle - b / 200)
  output[0] = limit(linearToSrgb(3.1338561 * x - 1.6168667 * y - 0.4906146 * z))
  output[1] = limit(linearToSrgb(-0.9787684 * x + 1.9161415 * y + 0.033454 * z))
  output[2] = limit(linearToSrgb(0.0719453 * x - 0.2289914 * y + 1.4052427 * z))
}

const lab8Row = (): ColorRow => {
  const color = new Float64Array(3)
  return ([lightness, a, b], from, count, output, to, step) => {
    if (!lightness || !a || !b) return
    for (let i = from; i < from + count; i++, to += step) {
      labToSrgb((lightness[i] ?? 0) / 2.55, (a[i] ?? 0) - 128, (b[i] ?? 0) - 128, color)
      output[to] = Math.round(255 * (color[0] ?? 0))
      output[to + 1] = Math.round(255 * (color[1] ?? 0))
      output[to + 2] = Math.round(255 * (color[2] ?? 0))
    }
  }
}

const lab16Row = (): ColorRow => {
  const color = new Float64Array(3)
  return ([lightness, a, b], from, count, output, to, step) => {
    if (!lightness || !a || !b) return
    for (let i = 2 * from; i < 2 * (from + count); i += 2, to += step) {
      labToSrgb(
        read16(lightness, i) / 655.35,
        read16(a, i) / 256 - 128,
        read16(b, i) / 256 - 128,
        color,
      )
      write16(output, to, Math.round(65_535 * (color[0] ?? 0)))
      write16(output, to + 2, Math.round(65_535 * (color[1] ?? 0)))
      write16(output, to + 4, Math.round(65_535 * (color[2] ?? 0)))
    }
  }
}

const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength)

/** Samples of 32 bits are linear light. Without `encode` a color profile bends them later. */
const lightRow =
  (encode: boolean): ColorRow =>
  (planes, from, count, output, to, step) => {
    const channels = step < 6 ? 1 : 3
    for (let channel = 0; channel < channels; channel++) {
      const plane = planes[Math.min(channel, planes.length - 1)]
      if (!plane) return
      const view = viewOf(plane)
      for (let i = 0; i < count; i++) {
        const light = limit(view.getFloat32(4 * (from + i)))
        const value = Math.round(65_535 * (encode ? linearToSrgb(light) : light))
        write16(output, to + i * step + 2 * channel, value)
      }
    }
  }

const floatRow: ColorRow = (planes, from, count, output, to, step) => {
  const channels = step < 12 ? 1 : 3
  for (let channel = 0; channel < channels; channel++) {
    const plane = planes[Math.min(channel, planes.length - 1)]
    if (!plane) return
    for (let i = 0; i < count; i++) {
      const at = 4 * (from + i)
      const target = to + i * step + 4 * channel
      output[target] = plane[at] ?? 0
      output[target + 1] = plane[at + 1] ?? 0
      output[target + 2] = plane[at + 2] ?? 0
      output[target + 3] = plane[at + 3] ?? 0
    }
  }
}

/** Read and write one sample as a number from 0 to 1. For the paths that few files need. */
const sampleAt = (view: DataView, at: number, bytes: number): number =>
  bytes === 1
    ? view.getUint8(at) / 255
    : bytes === 2
      ? view.getUint16(at) / 65_535
      : view.getFloat32(at)

function setSample(view: DataView, at: number, bytes: number, value: number): void {
  if (bytes === 1) view.setUint8(at, Math.round(255 * limit(value)))
  else if (bytes === 2) view.setUint16(at, Math.round(65_535 * limit(value)))
  else view.setFloat32(at, value)
}

/**
 * Take the white out of the color of partly transparent pixels. `paper` is the stored value of
 * white, which is the middle for the two color axes of Lab.
 */
function removeWhite(
  plane: Uint8Array,
  alpha: Uint8Array,
  count: number,
  bytes: number,
  paper: number,
): void {
  if (bytes === 1) {
    const white = Math.round(255 * paper)
    for (let i = 0; i < count; i++) {
      const a = alpha[i] ?? 0
      if (a === 0 || a === 255) continue
      const value = Math.round(white + (((plane[i] ?? 0) - white) * 255) / a)
      plane[i] = value < 0 ? 0 : value > 255 ? 255 : value
    }
    return
  }
  const samples = viewOf(plane)
  const cover = viewOf(alpha)
  for (let at = 0; at < count * bytes; at += bytes) {
    const a = sampleAt(cover, at, bytes)
    if (a <= 0 || a >= 1) continue
    setSample(samples, at, bytes, paper + (sampleAt(samples, at, bytes) - paper) / a)
  }
}

const sampledRows = 64

/**
 * A color that is mixed with white has at least the light of that white. One darker color shows that
 * the program stored the color alone.
 */
export async function mayBeOnWhite(
  color: readonly Plane[],
  alpha: Plane,
  width: number,
  height: number,
  bytes: number,
  matchesLayer?: (
    row: number,
    channel: number,
    colors: Uint8Array,
    cover: Uint8Array,
  ) => Promise<boolean>,
): Promise<boolean> {
  const colors = new Uint8Array(width * bytes)
  const cover = new Uint8Array(width * bytes)
  const [colorView, coverView] = [viewOf(colors), viewOf(cover)]
  const rounding = 0.5 / (bytes === 1 ? 255 : 65_535)
  const step = Math.max(1, Math.floor(height / sampledRows))
  for (let row = Math.min(step >> 1, height - 1); row < height; row += step) {
    await alpha.read(row, 1, cover)
    for (const [channel, plane] of color.entries()) {
      await plane.read(row, 1, colors)
      let distinct = false
      for (let at = 0; at < colors.length; at += bytes) {
        const a = sampleAt(coverView, at, bytes)
        if (!(a > 0 && a < 1)) continue
        const value = sampleAt(colorView, at, bytes)
        if (value < 1 - a - 0.01) return false
        // Mixing with white would change this sample by more than rounding can hide.
        if (matchesLayer && (1 - value) * (1 - a) > rounding) distinct = true
      }
      if (distinct && matchesLayer) {
        if (await matchesLayer(row, channel, colors, cover)) return false
        matchesLayer = undefined
      }
    }
  }
  return true
}

const formats = {
  1: { 1: 'gray8', 3: 'rgb8', 4: 'rgba8' },
  2: { 1: 'gray16', 3: 'rgb16', 4: 'rgba16' },
  4: { 1: 'grayf32', 3: 'rgbf32', 4: 'rgbaf32' },
} as const

const bandBytes = 262_144

class PsdDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics: PixelColorSemantics
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: true,
    scaledDecode: false,
    progressive: false,
  })
  readonly #picture: PsdPicture
  readonly #depth: number
  readonly #row: ColorRow
  readonly #channels: number
  readonly #outputBytes: number

  constructor(
    picture: PsdPicture,
    depth: number,
    row: ColorRow,
    channels: 1 | 3 | 4,
    outputBytes: 1 | 2 | 4,
    colorSemantics: PixelColorSemantics,
  ) {
    this.#picture = picture
    this.#depth = depth
    this.#row = row
    this.#channels = channels
    this.#outputBytes = outputBytes
    this.width = picture.width
    this.height = picture.height
    this.pixelFormat = formats[outputBytes][channels]
    this.colorSemantics = colorSemantics
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const { width: fullWidth, height: fullHeight } = this
    const { x = 0, y = 0, signal, scaleDenominator = 1 } = request
    const { width = fullWidth - x, height = fullHeight - y } = request
    if (
      ![x, y, width, height].every(Number.isSafeInteger) ||
      Math.min(x, y) < 0 ||
      Math.min(width, height) < 1 ||
      x + width > fullWidth ||
      y + height > fullHeight ||
      scaleDenominator !== 1
    )
      throw invalidInput('The region is outside of the picture')
    const { color, alpha, masks, mode, onWhite } = this.#picture
    const depth = this.#depth
    const bytes = depth / 8
    const rowBytes = planeRowBytes({ width: fullWidth, height: fullHeight, depth })
    const step = this.#channels * this.#outputBytes
    const stride = width * step
    const band = Math.max(1, Math.min(64, height, Math.floor(bandBytes / (rowBytes + stride))))
    // The stored value without any color, on the two color axes of Lab.
    const neutral = bytes === 1 ? 128 / 255 : 32_768 / 65_535
    const planes = color.map(() => new Uint8Array(band * rowBytes))
    const cover = alpha || masks ? new Uint8Array(band * rowBytes) : undefined
    const weights = masks && new Float32Array(band * fullWidth)
    const others = masks?.drawn && new Float32Array(band * fullWidth)
    let spare: Uint8Array | undefined
    try {
      for (let start = 0; start < height; start += band) {
        throwIfAborted(signal)
        const rows = Math.min(band, height - start)
        const top = y + start
        for (const [index, plane] of color.entries()) {
          const target = planes[index]
          if (target) await plane.read(top, rows, target.subarray(0, rows * rowBytes))
          throwIfAborted(signal)
        }
        if (cover) {
          const covered = cover.subarray(0, rows * rowBytes)
          if (alpha) await alpha.read(top, rows, covered)
          throwIfAborted(signal)
          if (onWhite)
            for (const [index, plane] of planes.entries())
              removeWhite(
                plane,
                covered,
                rows * fullWidth,
                bytes,
                mode === 'lab' && index > 0 ? neutral : 1,
              )
          if (masks && weights) {
            await readMask(masks.mask, masks.origin, top, rows, fullWidth, bytes, weights)
            throwIfAborted(signal)
            if (masks.drawn && others) {
              await readMask(masks.drawn, masks.origin, top, rows, fullWidth, bytes, others)
              throwIfAborted(signal)
              joinMasks(weights, others, masks)
            } else weaken(weights, masks.mask.settings.density)
            applyMask(covered, weights, rows * fullWidth, bytes, !!alpha)
          }
        }
        const output = spare ?? new Uint8Array(band * stride)
        spare = undefined
        for (let row = 0; row < rows; row++) {
          const from = row * (depth === 1 ? 8 * rowBytes : fullWidth) + x
          this.#row(planes, from, width, output, row * stride, step)
          if (cover) this.#alphaRow(cover, from, width, output, row * stride, step)
        }
        let released = false
        yield {
          x: 0,
          y: start,
          width,
          height: rows,
          stride,
          format: this.pixelFormat,
          data: output.subarray(0, rows * stride),
          colorSemantics: this.colorSemantics,
          release: () => {
            if (released) return
            released = true
            spare = output
          },
        }
      }
    } finally {
      await Promise.all(
        [...color, alpha, masks?.mask.plane, masks?.drawn?.plane].map((plane) => plane?.close()),
      )
    }
  }

  #alphaRow(
    cover: Uint8Array,
    from: number,
    count: number,
    output: Uint8Array,
    to: number,
    step: number,
  ): void {
    const bytes = this.#depth / 8
    let target = to + step - this.#outputBytes
    if (bytes === 1) {
      for (let i = from; i < from + count; i++, target += step) output[target] = cover[i] ?? 0
      return
    }
    if (bytes === this.#outputBytes) {
      for (let at = from * bytes; at < (from + count) * bytes; at += bytes, target += step)
        for (let i = 0; i < bytes; i++) output[target + i] = cover[at + i] ?? 0
      return
    }
    const view = viewOf(cover)
    for (let i = from; i < from + count; i++, target += step)
      write16(output, target, Math.round(65_535 * limit(view.getFloat32(4 * i))))
  }
}

/** The values of a mask for some rows of the layer, from 0 to 1. */
async function readMask(
  { plane, settings }: MaskPlane,
  origin: Rectangle,
  top: number,
  rows: number,
  width: number,
  bytes: number,
  output: Float32Array,
): Promise<void> {
  const { place, outside } = settings
  output.fill(outside / 255)
  // The first row and column of the mask, counted from the corner of the layer.
  const maskTop = place.top - origin.top
  const maskLeft = place.left - origin.left
  const first = Math.max(top, maskTop)
  const last = Math.min(top + rows, maskTop + place.height)
  const left = Math.max(0, maskLeft)
  const right = Math.min(width, maskLeft + place.width)
  if (!plane || first >= last || left >= right) return
  const samples = new Uint8Array((last - first) * place.width * bytes)
  await plane.read(first - maskTop, last - first, samples)
  const view = viewOf(samples)
  for (let y = first; y < last; y++) {
    const from = (y - first) * place.width - maskLeft
    const to = (y - top) * width
    for (let x = left; x < right; x++) output[to + x] = sampleAt(view, (from + x) * bytes, bytes)
  }
}

/** A mask with less density lets some of the hidden part through. */
function weaken(weights: Float32Array, density: number): void {
  if (density === 255) return
  const share = density / 255
  for (let i = 0; i < weights.length; i++) weights[i] = 1 - share * (1 - (weights[i] ?? 0))
}

/**
 * The file holds the drawn mask, and the drawn mask multiplied with the path. That product is the
 * answer, unless one of the two has less density. Then the path alone is needed first.
 */
function joinMasks(both: Float32Array, drawn: Float32Array, { mask, drawn: other }: PictureMasks) {
  const pathDensity = mask.settings.density
  const drawnDensity = other?.settings.density ?? 255
  if (pathDensity === 255 && drawnDensity === 255) return
  for (let i = 0; i < both.length; i++) {
    const value = drawn[i] ?? 0
    if (value > 0) both[i] = Math.min(1, (both[i] ?? 0) / value)
  }
  weaken(both, pathDensity)
  weaken(drawn, drawnDensity)
  for (let i = 0; i < both.length; i++) both[i] = (both[i] ?? 0) * (drawn[i] ?? 0)
}

function applyMask(
  cover: Uint8Array,
  weights: Float32Array,
  count: number,
  bytes: number,
  hasAlpha: boolean,
): void {
  const view = viewOf(cover)
  for (let i = 0; i < count; i++) {
    const value = weights[i] ?? 0
    setSample(view, i * bytes, bytes, hasAlpha ? value * sampleAt(view, i * bytes, bytes) : value)
  }
}

const semantics = (
  family: 'gray' | 'rgb',
  alpha: boolean,
  kind: 'srgb' | 'linear' | 'unspecified',
  provenance: PixelColorSemantics['provenance'],
): PixelColorSemantics =>
  Object.freeze({
    family,
    primaries: kind === 'unspecified' ? 'unspecified' : 'srgb',
    transfer: Object.freeze({ kind }),
    matrix: 'identity',
    range: 'full',
    alpha: alpha ? 'straight' : 'none',
    provenance,
  })

export async function readPalette(source: ImageSource, file: PsdFile): Promise<PsdPalette> {
  const { offset, length } = file.modeData
  if (length < 768) throw invalidInput('This indexed PSD has no complete palette')
  const entry = await readResource(source, file, resource.transparentIndex, 64)
  const clear = entry && entry.length >= 2 ? read16(entry, 0) : -1
  const stored = await source.read(offset, 768)
  const colors = new Uint8Array(1024)
  for (let i = 0; i < 256; i++) {
    colors[4 * i] = stored[i] ?? 0
    colors[4 * i + 1] = stored[256 + i] ?? 0
    colors[4 * i + 2] = stored[512 + i] ?? 0
    colors[4 * i + 3] = i === clear ? 0 : 255
  }
  return { colors, transparent: clear >= 0 && clear < 256 }
}

/** Build the decoder of one picture, with its color turned into sRGB unless the caller keeps it. */
export async function createPictureDecoder(
  source: ImageSource,
  file: PsdFile,
  picture: PsdPicture,
  options: Readonly<DecoderOptions> = {},
): Promise<ImageDecoder> {
  const { mode } = picture
  const { depth } = file
  const needed = mode === 'channel' ? 1 : colorChannels[mode]
  if (!needed || picture.color.length !== needed)
    throw invalidInput('This PSD picture does not have the channels that its color needs')
  const alpha = !!picture.alpha || !!picture.masks
  const icc =
    mode === 'channel' || mode === 'duotone' || mode === 'lab' || mode === 'bitmap'
      ? undefined
      : await readResource(source, file, resource.icc, MAX_ICC_PROFILE_BYTES)
  const keep = options.preserveIcc === true && mode !== 'cmyk'
  const gray = mode === 'gray' || mode === 'duotone' || mode === 'channel'
  const family = gray || mode === 'bitmap' ? 'gray' : 'rgb'
  const make = (row: ColorRow, channels: 1 | 3 | 4, bytes: 1 | 2 | 4, color: PixelColorSemantics) =>
    new PsdDecoder(picture, depth, row, channels, bytes, color)
  const channels = alpha ? 4 : family === 'gray' ? 1 : 3
  const plain = semantics(
    channels === 1 ? 'gray' : 'rgb',
    alpha,
    'srgb',
    icc && keep ? 'unspecified' : 'assumed-default',
  )
  const converted = semantics('rgb', alpha, 'srgb', 'decoder-converted')

  if (mode === 'bitmap') return make(bitmapRow, 1, 1, plain)
  if (mode === 'indexed') {
    const palette = await readPalette(source, file)
    const { transparent } = palette
    const color = semantics('rgb', transparent, 'srgb', plain.provenance)
    const decoder = make(paletteRow(palette), transparent ? 4 : 3, 1, color)
    return icc && !keep ? new ColorManagedDecoder(decoder, parseRgbIccTransform(icc)) : decoder
  }
  if (depth === 32) {
    if (!gray && mode !== 'rgb')
      throw unsupportedOperation(`PSD files in ${mode} mode with 32 bits are not supported`)
    if (options.colorOutput === 'preserve')
      return make(
        floatRow,
        channels,
        4,
        semantics(
          plain.family === 'gray' ? 'gray' : 'rgb',
          alpha,
          icc ? 'unspecified' : 'linear',
          icc ? 'unspecified' : 'assumed-default',
        ),
      )
    const decoder = make(lightRow(!icc), channels, 2, converted)
    return icc ? managed16(decoder, icc, channels, gray) : decoder
  }
  if (mode === 'cmyk')
    return depth === 16
      ? make(cmyk16Row(icc && parseCmykIccTransform16(icc)), alpha ? 4 : 3, 2, converted)
      : make(cmyk8Row(icc && parseCmykIccTransform(icc)), alpha ? 4 : 3, 1, converted)
  if (mode === 'lab')
    return depth === 16
      ? make(lab16Row(), alpha ? 4 : 3, 2, converted)
      : make(lab8Row(), alpha ? 4 : 3, 1, converted)
  if (depth === 16) {
    const decoder = make(gray ? gray16Row : rgb16Row, channels, 2, plain)
    return icc && !keep ? managed16(decoder, icc, channels, gray) : decoder
  }
  const decoder = make(gray ? gray8Row : rgb8Row, channels, 1, plain)
  if (!icc || keep) return decoder
  if (!gray) return new ColorManagedDecoder(decoder, parseRgbIccTransform(icc))
  return alpha
    ? new ColorManagedDecoder(decoder, parseGrayIccAsRgbTransform(icc))
    : new GrayColorManagedDecoder(decoder, parseGrayIccTransform(icc))
}

function managed16(
  decoder: ImageDecoder,
  icc: Uint8Array,
  channels: number,
  gray: boolean,
): ImageDecoder {
  if (!gray)
    return new ColorManagedDecoder16(decoder, {
      kind: 'rgb',
      transform: parseRgbIccTransform16(icc),
    })
  const table = parseGrayIccTransform16(icc)
  return new ColorManagedDecoder16(decoder, { kind: channels === 1 ? 'gray' : 'rgb', table })
}
