import sharp from 'sharp'
import {
  type ConversionCase,
  isPhotoType,
  keepsValues,
  type Output,
  sizes,
} from './conversion-cases.ts'
import type { Json, TestInput } from './engine.ts'
import { fits, npy, png, type Raster, type SampleType, sceneRaster, tiff } from './files.ts'
import { readNpy, readTiff, type Values } from './read-values.ts'

/** The source of a case, and the upright image that every output must show. */
export interface Source {
  readonly input: TestInput
  readonly open: Json
  readonly image: Raster
  /** Stored colors. Other samples are measurements that need a black and a white value. */
  readonly photo: boolean
  readonly item: ConversionCase
}

export interface Converted {
  readonly bytes: Uint8Array
  /** Codes of what the output lost. Left out when the converter does not report them. */
  readonly changes?: readonly string[]
  /** The values shown as black and white. Left out when the converter does not say. */
  readonly range?: readonly [black: number, white: number]
  /** The one channel that was asked for. Left out when the converter kept them all. */
  readonly component?: number
}

/** What the matrix needs from `convert`, or from a writer on its own. */
export interface Converter {
  readonly name: string
  /** Cases that it takes. */
  takes(item: ConversionCase): boolean
  /** A known defect or limit that this case meets. The test fails when the case passes. */
  known?(item: ConversionCase): string | undefined
  convert(source: Source, output: Output): Promise<Converted>
}

const markers: Readonly<Record<SampleType, number>> = {
  uint8: 0,
  uint16: 0,
  uint32: 0,
  int8: -128,
  int16: -32768,
  int32: -2147483648,
  int64: -(2 ** 52),
  float16: Number.NaN,
  float32: Number.NaN,
  float64: Number.NaN,
}

/** Samples in one rectangle of the image are missing. */
const holeOf =
  ({ width, height }: Raster) =>
  (x: number, y: number, around = 0) =>
    x >= Math.floor(width / 4) - around &&
    x < Math.floor(width / 2) + around &&
    y >= Math.floor(height / 4) - around &&
    y < Math.floor(height / 2) + around

/** Repeats its first 256 rows from a table, because computing 80 million samples takes minutes. */
function repeated(raster: Raster): Raster {
  const { width, height, channels } = raster
  const rows = Math.min(height, 256)
  const table = new Float64Array(width * rows * channels)
  for (let y = 0, i = 0; y < rows; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < channels; c++) table[i++] = raster.sample(x, y, c)
  const sample: Raster['sample'] = (x, y, c) => table[((y % 256) * width + x) * channels + c] ?? 0
  return { ...raster, sample }
}

export function sourceOf(item: ConversionCase): Source {
  const { type, channels, layout, extra } = item
  const [width, height] = sizes[item.size]
  const marker = markers[type]
  const scene = (turn = 0) => {
    const raster = sceneRaster(type, width, height, channels, turn)
    return item.size === 'large' ? repeated(raster) : raster
  }
  let stored = scene()
  if (extra === 'missing') {
    const [full, hole] = [stored, holeOf(stored)]
    stored = { ...full, sample: (x, y, c) => (hole(x, y) ? marker : full.sample(x, y, c)) }
  }
  const photo = layout === 'png' || (channels > 1 && channels < 5)
  const source = (name: string, data: Uint8Array, open: Json = {}, image = stored): Source => ({
    input: { name, data },
    open,
    image,
    photo,
    item,
  })
  if (layout === 'png') return source('case.png', png(stored).bytes)
  if (layout === 'fits') return source('case.fits', fits(stored))
  if (layout === 'npy') {
    if (extra !== 'stack') return source('case.npy', npy(stored), { axes: ['axis1', 'axis0'] })
    const planes = [0, 1, 2].map(scene)
    const open = { axes: ['axis2', 'axis1'], at: { axis0: 1 } }
    return source('case.npy', npy(stored, planes), open, planes[1])
  }
  const data = tiff(stored, {
    ...(layout === 'tiff rows' ? { rows: 7 } : {}),
    ...(layout.endsWith('tiles') ? { tile: 64, deflate: layout.includes('deflate') } : {}),
    ...(extra === 'turned' ? { orientation: 6 } : {}),
    ...(extra === 'missing' && !Number.isNaN(marker) ? { missing: marker } : {}),
  })
  if (extra !== 'turned') return source('case.tif', data)
  // Orientation 6: the first stored row is the right side of the picture.
  const sample: Raster['sample'] = (x, y, c) => stored.sample(y, height - 1 - x, c)
  return source('case.tif', data, {}, { ...stored, width: height, height: width, sample })
}

/** What each lossy output may differ, from 0 to 255: on average with its sign, and without it. */
const allowed: Readonly<
  Record<Exclude<Output, 'npy' | 'tiff' | 'cog'>, readonly [number, number]>
> = { png: [0.1, 0.6], jpeg: [0.6, 8], webp: [1, 8], avif: [0.6, 8], gif: [2, 12] }

/** Convert one case and compare the output with the source. The result is a list of problems. */
export async function checkConversion(converter: Converter, item: ConversionCase) {
  const source = sourceOf(item)
  const { output } = item
  const converted = await converter.convert(source, output)
  const lost = converted.changes
  const problems =
    lost === undefined
      ? []
      : requiredChanges(source, output)
          .filter((code) => !lost.includes(code))
          .map((code) => `changes does not have ${code}`)
  return [
    ...problems,
    ...(output === 'npy' || output === 'tiff' || output === 'cog'
      ? sameValues(source, converted, output === 'npy' ? readNpy : readTiff)
      : await samePicture(source, converted, output)),
  ]
}

function requiredChanges({ photo, item }: Source, output: Output) {
  const { type, channels, extra } = item
  const codes: string[] = []
  if (extra === 'turned') codes.push('TURNED')
  if (extra === 'stack') codes.push('PLANES_DROPPED')
  if (keepsValues(output)) return codes
  if (!photo && !isPhotoType(type)) codes.push('VALUES_TO_COLORS')
  if (photo && type === 'uint16' && ['jpeg', 'webp', 'gif'].includes(output))
    codes.push('PRECISION_REDUCED')
  if (photo && (channels === 2 || channels === 4) && output === 'jpeg')
    codes.push('ALPHA_FLATTENED')
  return codes
}

const wrongSize = ({ image }: Source, width: number, height: number) =>
  width === image.width && height === image.height
    ? []
    : [`the size is ${width} x ${height}, expected ${image.width} x ${image.height}`]

/** A file that keeps values has equal samples, equal markers and the same type. */
function sameValues(
  source: Source,
  { bytes, component }: Converted,
  read: (bytes: Uint8Array) => Values,
) {
  const got = read(bytes)
  const { image, item } = source
  const problems = wrongSize(source, got.width, got.height)
  if (problems.length) return problems
  const channels =
    component === undefined ? Array.from({ length: image.channels }, (_, c) => c) : [component]
  if (got.channels !== channels.length)
    return [`${got.channels} channels, expected ${channels.length}`]
  // No reader of ours gives half floats, so a wider type is right.
  const type = item.type === 'float16' ? 'float32' : item.type
  if (got.type !== type) problems.push(`the type is ${got.type}, expected ${type}`)
  let wrong = 0
  let first = ''
  let at = 0
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      for (const c of channels) {
        const [a = Number.NaN, b] = [got.data[at++], image.sample(x, y, c)]
        const want = type === 'float32' ? Math.fround(b) : b
        if (a === want || (Number.isNaN(a) && Number.isNaN(want))) continue
        if (!wrong++) first = `${a} at ${x}, ${y}, channel ${c}, expected ${want}`
      }
  if (wrong) problems.push(`${wrong} samples differ, first ${first}`)
  return problems
}

/** Decode with libvips to red, green, blue and alpha from 0 to 255. */
async function decode(bytes: Uint8Array) {
  const picture = sharp(bytes)
  const { format, depth } = await picture.metadata()
  const deep = depth === 'ushort'
  const { data, info } = await picture
    .toColourspace(deep ? 'rgb16' : 'srgb')
    .ensureAlpha()
    .raw({ depth: deep ? 'ushort' : 'uchar' })
    .toBuffer({ resolveWithObject: true })
  const samples = deep
    ? new Uint16Array(data.buffer, data.byteOffset, data.length / 2)
    : new Uint8Array(data)
  const { width, height } = info
  return { format, width, height, samples, scale: deep ? 1 / 257 : 1 }
}

/** The straight line from source values to gray levels, from the levels that are not cut off. */
function fittedRange(values: readonly number[], levels: readonly number[]) {
  let [n, sumV, sumL] = [0, 0, 0]
  const between = levels.map((level) => level > 3 && level < 252)
  for (const [i, inside] of between.entries())
    if (inside) [n, sumV, sumL] = [n + 1, sumV + (values[i] ?? 0), sumL + (levels[i] ?? 0)]
  if (n < values.length / 2) return
  const [meanV, meanL] = [sumV / n, sumL / n]
  let [both, square] = [0, 0]
  for (const [i, inside] of between.entries()) {
    if (!inside) continue
    const v = (values[i] ?? 0) - meanV
    both += v * ((levels[i] ?? 0) - meanL)
    square += v * v
  }
  const slope = both / square
  return [meanV - meanL / slope, meanV + (255 - meanL) / slope] as const
}

async function samePicture(
  source: Source,
  { bytes, range, component = 0 }: Converted,
  output: keyof typeof allowed,
): Promise<string[]> {
  const { image, photo, item } = source
  const { format, width, height, samples, scale } = await decode(bytes)
  const problems = wrongSize(source, width, height)
  if ((format === 'heif' ? 'avif' : format) !== output) problems.push(`the format is ${format}`)
  if (problems.length) return problems
  // Lossy codecs smear the edge of missing samples.
  const hole = item.extra === 'missing' ? holeOf(image) : () => false
  const around = output === 'png' ? 0 : 16
  const hasAlpha = photo && (item.channels === 2 || item.channels === 4)
  const channels = photo && item.channels > 2 ? [0, 1, 2] : [component]
  const full = item.type === 'uint16' ? 65535 : 255
  /** Levels from 0 to 255 for a photo, and source values for measurements. */
  let wanted: number[] = []
  const got: number[] = []
  let colored = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (hole(x, y, around)) continue
      const at = 4 * (y * width + x)
      const level = (c: number) => (samples[at + c] ?? 0) * scale
      // GIF pixels are transparent or not, and only the second kind has a color.
      if (output === 'gif' && level(3) === 0) continue
      const alpha = hasAlpha ? image.sample(x, y, item.channels - 1) / full : 1
      if (output !== 'jpeg' && output !== 'gif' && Math.abs(level(3) - 255 * alpha) > 1)
        return [`alpha is ${level(3)} at ${x}, ${y}, expected ${255 * alpha}`]
      for (const c of channels) {
        const value = image.sample(x, y, c)
        const shown = photo ? (value / full) * 255 : value
        wanted.push(hasAlpha && output === 'jpeg' ? shown * alpha + 255 * (1 - alpha) : shown)
        got.push(level(channels.length === 1 ? 0 : c))
      }
      if (
        channels.length === 1 &&
        Math.abs(level(0) - level(1)) + Math.abs(level(0) - level(2)) > 6
      )
        colored++
    }
  if (colored) problems.push(`${colored} pixels of a gray image have a color`)
  if (!photo) {
    // One pixel has no range of its own.
    const found = range ?? (item.size === 'one pixel' ? undefined : fittedRange(wanted, got))
    if (!found && item.size === 'one pixel') return problems
    if (!found) return [...problems, 'most of the picture is black or white']
    const [black, white] = found
    if (!(white > black)) return [...problems, `the values ${black} to ${white} are not a range`]
    wanted = wanted.map((v) => Math.max(0, Math.min(255, ((v - black) / (white - black)) * 255)))
  }
  const [average, size] = allowed[output]
  // Lossy WebP cannot store 36 of the 256 gray levels. A 16-bit gray of 117.3
  // is stored as 116, and a single pixel cannot average that.
  const signed = output === 'webp' && item.size === 'one pixel' ? 1.5 : average
  let [sum, total] = [0, 0]
  for (const [i, want] of wanted.entries()) {
    const error = (got[i] ?? 0) - want
    sum += error
    total += Math.abs(error)
  }
  const [bias, mean] = [sum / wanted.length, total / wanted.length]
  if (!(Math.abs(bias) <= signed)) problems.push(`the mean signed difference is ${bias.toFixed(3)}`)
  if (!(mean <= size)) problems.push(`the mean difference without the sign is ${mean.toFixed(3)}`)
  return problems
}
