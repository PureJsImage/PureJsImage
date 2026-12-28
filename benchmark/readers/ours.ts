/**
 * Our side of compare.ts. It reads one JSON request per line, opens the file with the built package, reads the
 * same windows as the other reader and answers with the differences.
 */
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

type Inspect = typeof import('../../src/inspect/node.ts')
type Library = typeof import('../../src/index.ts')
type Images = ReturnType<Library['createImageLibrary']>
type Reader = import('../../src/scientific/reader.ts').ScientificReader
type Document = Awaited<ReturnType<Reader['open']>>
interface Tools {
  readonly inspect: Inspect
  readonly library: Library
  readonly images: Images
  /** With the experimental HEIC reader, which the library never loads by itself. */
  readonly heic: Images
  /** The reader that an inspection names. */
  readonly open: (path: string, reader: string) => Promise<Document | undefined>
}
type Session = Awaited<ReturnType<Inspect['openInspection']>>
type Dataset = Session['inspection']['datasets'][number]
type Samples =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array

export interface Window {
  readonly at: Readonly<Record<string, number>>
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly offset: number
}

/** One image of the other reader. `dims` and `shape` are in the order of a NumPy array. */
export interface OtherImage {
  readonly name: string | null
  readonly dims: readonly string[]
  readonly shape: readonly number[]
  readonly type: string
  readonly parts: readonly Window[]
  readonly frame?: number
  /** Rounding that is allowed because both sides calculated these samples. */
  readonly tolerance?: number
  /** EXIF orientation that the other reader has not applied. */
  readonly orientation?: number
  /** Bits of each stored sample. */
  readonly bits?: number
  /** One step of an 8-bit color in these samples. */
  readonly step?: number
  readonly scale?: unknown
  readonly offset?: unknown
  readonly unit?: unknown
  readonly missing?: unknown
  readonly units?: readonly string[]
  readonly origins?: readonly number[]
  readonly steps?: readonly number[]
  /** The numbers are lengths or voltages in `unit`, calculated by the other reader. */
  readonly physical?: boolean
  readonly transform?: readonly number[]
  readonly [fact: string]: unknown
}

export interface OtherAnswer {
  readonly format: string | null
  readonly reader?: string
  readonly none?: boolean
  readonly refused?: string
  /** How many more readers there are for this format. */
  readonly left?: number
  readonly lossy?: boolean
  /** The format whose limit counts, when it is not `format`. */
  readonly limit?: string
  readonly more?: number
  /** The file has a color profile or a gamma. Our pixels are sRGB then. */
  readonly colors?: boolean
  readonly images?: readonly OtherImage[]
  readonly facts?: Readonly<Record<string, unknown>>
}

export interface Difference {
  readonly what:
    | 'values'
    | 'order'
    | 'shape'
    | 'type'
    | 'size'
    | 'pages'
    | 'orientation'
    | 'scale'
    | 'missing'
    | 'unit'
    | 'axis'
    | 'place'
    | 'unreadable'
  readonly image?: string
  readonly ours?: unknown
  readonly other?: unknown
  /** Number of samples that differ, of `of`. */
  readonly count?: number
  readonly of?: number
  readonly max?: number
  readonly mean?: number
  readonly note?: string
}

export interface OurAnswer {
  readonly format?: string
  readonly reader?: string
  readonly refused?: string
  readonly code?: string
  readonly differences: readonly Difference[]
  /** Samples that were compared. */
  readonly samples: number
  /** Largest and mean difference over all samples of a photo. */
  readonly max: number
  readonly mean: number
  readonly notes: readonly string[]
}

const arrays = {
  uint8: Uint8Array,
  int8: Int8Array,
  uint16: Uint16Array,
  int16: Int16Array,
  uint32: Uint32Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
  int64: BigInt64Array,
  uint64: BigUint64Array,
} as const
type Type = keyof typeof arrays
const isType = (name: string): name is Type => name in arrays

function typed(name: Type, bytes: Uint8Array): Samples {
  const copy = new Uint8Array(bytes)
  return new arrays[name](copy.buffer)
}

/** Half floats are widened. Other names that NumPy has and we do not are refused. */
function anyType(type: string, bytes: Uint8Array): Samples {
  if (isType(type)) return typed(type, bytes)
  if (type !== 'float16') throw new Error(`Unknown sample type ${type}`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const found = new Float32Array(bytes.length / 2)
  for (let i = 0; i < found.length; i++) {
    const half = view.getUint16(i * 2, true)
    const power = (half >> 10) & 31
    const part = half & 1023
    const size =
      power === 31
        ? part
          ? NaN
          : Infinity
        : power
          ? (1 + part / 1024) * 2 ** (power - 15)
          : part * 2 ** -24
    found[i] = half >> 15 ? -size : size
  }
  return found
}

/** Read the samples of a file made by our `extract`. */
function npy(bytes: Uint8Array, type: string): Samples {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const start = bytes[6] === 1 ? 10 + view.getUint16(8, true) : 12 + view.getUint32(8, true)
  return anyType(type, bytes.subarray(start))
}

interface Tally {
  count: number
  of: number
  sum: number
  max: number
  first?: number
}

/** Compare one window. `tolerance` is an absolute limit for numbers that were calculated. */
export function tally(
  ours: ArrayLike<number | bigint>,
  other: ArrayLike<number | bigint>,
  into: Tally = { count: 0, of: 0, sum: 0, max: 0 },
  tolerance = 0,
): Tally {
  if (ours.length !== other.length)
    throw new Error(`${ours.length} samples do not fit ${other.length}`)
  for (let i = 0; i < ours.length; i++) {
    const a = ours[i]
    const b = other[i]
    if (a === b || (Number.isNaN(a) && Number.isNaN(b))) continue
    const gap = Math.abs(Number(a) - Number(b))
    if (gap <= tolerance && typeof a === typeof b) continue
    if (typeof a !== typeof b && BigInt(Number(a)) === BigInt(Number(b))) continue
    into.first ??= into.of + i
    into.count++
    const size = Number.isNaN(gap) ? Infinity : gap
    if (size !== Infinity) into.sum += size
    if (size > into.max) into.max = size
  }
  into.of += ours.length
  return into
}

/** Bring gray, gray with alpha, RGB and RGBA to the same number of channels. */
export function sameChannels(data: Samples, from: number, to: number, opaque: number): Samples {
  if (from === to) return data
  const pixels = data.length / from
  const made = new (data.constructor as new (length: number) => Samples)(pixels * to)
  for (let i = 0; i < pixels; i++)
    for (let c = 0; c < to; c++) {
      const alpha = c === 3
      const source = from > 2 ? c : alpha ? 1 : 0
      made[i * to + c] = alpha && from !== 2 && from !== 4 ? opaque : (data[i * from + source] ?? 0)
    }
  return made
}

const letters: Readonly<Record<string, string>> = {
  μ: 'µ',
  um: 'µm',
  micron: 'µm',
  microns: 'µm',
  micrometer: 'µm',
  metre: 'm',
  metres: 'm',
  meter: 'm',
  meters: 'm',
  angstrom: 'Å',
  Angstrom: 'Å',
  seconds: 's',
  sec: 's',
}
export const unitName = (unit: unknown): string => {
  const text = String(unit ?? '')
    .trim()
    .replaceAll('μ', 'µ')
  const inverse = /^1\s*\/\s*(.+)$/.exec(text)?.[1]
  if (inverse) return `1/${letters[inverse] ?? inverse}`
  if (/^(counts?|cnt)(\/s(ec)?)?$/i.test(text)) return text.includes('/') ? 'counts/s' : 'counts'
  return letters[text] ?? (/^(|none|<undefined>|px|pixels?|1|unknown)$/i.test(text) ? '' : text)
}
const powers: Readonly<Record<string, number>> = {
  km: 3,
  m: 0,
  cm: -2,
  mm: -3,
  µm: -6,
  nm: -9,
  Å: -10,
  pm: -12,
  fm: -15,
  '1/m': 0,
  '1/µm': 6,
  '1/nm': 9,
  '1/Å': 10,
}

const near = (a: number, b: number, limit = 1e-5) =>
  a === b || Math.abs(a - b) <= limit * Math.max(Math.abs(a), Math.abs(b))

/** Our dimensions of a dataset: its axes, and its components as one more. */
interface Dimension {
  readonly id: string
  readonly length: number
}
const component = 'component'
function ourDimensions({ axes, components }: Dataset): Dimension[] {
  const dims: Dimension[] = axes.map(({ id, length }) => ({ id, length }))
  if (components && components.length > 1) dims.push({ id: component, length: components.length })
  return dims
}

const aliases: Readonly<Record<string, readonly string[]>> = {
  sample: [component, 'channel', 'axis2'],
  band: [component, 'channel', 'band'],
  channel: ['channel', component],
  page: ['page', 'frame', 'time', 'z'],
  frame: ['frame', 'time'],
}
const sameName = (other: string, ours: string) =>
  other === ours ||
  other.replace(/^(dim|named):/, '').toLowerCase() === ours.toLowerCase() ||
  (aliases[other]?.includes(ours) ?? false)

/** One of our dimensions for each of the other reader. */
export type Fit = readonly (Dimension | undefined)[]

/** Every way to lay the dimensions of the other reader on ours. The most natural one comes first. */
export function fits(
  names: readonly string[],
  lengths: readonly number[],
  ours: readonly Dimension[],
): Fit[] {
  const wanted = lengths
    .map((length, i) => ({ length, name: names[i] ?? '', i }))
    .filter((d) => d.length > 1)
  const given = ours.filter(({ length }) => length > 1)
  if (wanted.length !== given.length) return []
  const found: { fit: Fit; cost: number }[] = []
  const chosen: Dimension[] = []
  const walk = () => {
    if (found.length > 500) return
    if (chosen.length === wanted.length) {
      const fit: (Dimension | undefined)[] = lengths.map(() => undefined)
      let cost = 0
      wanted.forEach(({ i, name }, at) => {
        const dimension = chosen[at]
        fit[i] = dimension
        if (!dimension) return
        if (!sameName(name, dimension.id)) cost += 1
        // Our first axis runs across, and the last one of an array does.
        cost += 0.01 * Math.abs(given.indexOf(dimension) - (given.length - 1 - at))
      })
      found.push({ fit, cost })
      return
    }
    const next = wanted[chosen.length]
    for (const dimension of given)
      if (dimension.length === next?.length && !chosen.includes(dimension)) {
        chosen.push(dimension)
        walk()
        chosen.pop()
      }
  }
  walk()
  return found.sort((a, b) => a.cost - b.cost).map(({ fit }) => fit)
}

class Dump {
  readonly #file: number
  constructor(path: string) {
    this.#file = openSync(path, 'r')
  }
  read({ width, height, offset }: Window, type: string, samples: number): Samples {
    const size = isType(type) ? arrays[type].BYTES_PER_ELEMENT : 2
    const bytes = new Uint8Array(width * height * samples * size)
    if (readSync(this.#file, bytes, 0, bytes.length, offset) !== bytes.length)
      throw new Error('The samples of the other reader are incomplete')
    return anyType(type, bytes)
  }
  close() {
    closeSync(this.#file)
  }
}

const isReader = (item: unknown, id: string): item is Reader =>
  typeof item === 'object' &&
  item !== null &&
  'open' in item &&
  'descriptor' in item &&
  typeof item.descriptor === 'object' &&
  item.descriptor !== null &&
  'id' in item.descriptor &&
  item.descriptor.id === id

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const codeOf = (error: unknown) =>
  typeof error === 'object' && error && 'code' in error ? String(error.code) : undefined

/** Something that explains a difference, found by trying it on one window. */
function hint(ours: Samples, other: Samples, width: number, height: number, n: number) {
  const same = (at: (x: number, y: number, c: number) => number) => {
    let good = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        for (let c = 0; c < n; c++) {
          const a = ours[(y * width + x) * n + c]
          const b = other[at(x, y, c)]
          if (a === b || (Number.isNaN(a) && Number.isNaN(b))) good++
        }
    return good > 0.999 * width * height * n
  }
  const flat = ours.every((value) => value === ours[0])
  if (flat) return `all of our samples are ${ours[0]}`
  if (same((x, y, c) => ((height - 1 - y) * width + x) * n + c)) return 'rows in reverse order'
  if (same((x, y, c) => (y * width + width - 1 - x) * n + c)) return 'columns in reverse order'
  if (same((x, y, c) => ((height - 1 - y) * width + width - 1 - x) * n + c))
    return 'turned by 180 degrees'
  if (width === height && same((x, y, c) => (x * width + y) * n + c)) return 'x and y are swapped'
  if (n > 2 && same((x, y, c) => (y * width + x) * n + (c < 3 ? 2 - c : c)))
    return 'red and blue are swapped'
  let ratio: number | undefined
  let shift: number | undefined
  for (let i = 0; i < ours.length; i++) {
    const a = Number(ours[i])
    const b = Number(other[i])
    if (ratio !== undefined && !near(a, b * ratio, 1e-6)) ratio = NaN
    if (shift !== undefined && Math.abs(a - b - shift) > 1e-6 * Math.abs(a)) shift = NaN
    if (ratio === undefined && b) ratio = a / b
    shift ??= a - b
  }
  if (ratio && !Number.isNaN(ratio)) return `ours is the other times ${ratio}`
  if (shift && !Number.isNaN(shift)) return `ours is the other plus ${shift}`
}

class Comparison {
  readonly differences: Difference[] = []
  readonly notes = new Set<string>()
  samples = 0
  sum = 0
  max = 0

  add(difference: Difference) {
    if (this.differences.length < 40) this.differences.push(difference)
  }

  values(image: string, found: Tally, extra: Partial<Difference> = {}) {
    this.samples += found.of
    this.sum += found.sum
    this.max = Math.max(this.max, found.max)
    if (!found.count) return
    this.add({
      what: 'values',
      image,
      count: found.count,
      of: found.of,
      max: found.max,
      mean: found.sum / found.of,
      ...extra,
    })
  }
}

// ---- photos ---------------------------------------------------------------------------------------------------

const colorChunks = new Set(['iCCP', 'gAMA', 'cHRM', 'sRGB', 'cICP'])

/** Take the chunks out of a PNG that say what its numbers look like. */
export function withoutColors(png: Uint8Array): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const kept = [png.subarray(0, 8)]
  for (let at = 8; at + 12 <= png.length; ) {
    const size = view.getUint32(at) + 12
    if (!colorChunks.has(String.fromCharCode(...png.subarray(at + 4, at + 8))))
      kept.push(png.subarray(at, at + size))
    at += size
  }
  return new Uint8Array(Buffer.concat(kept))
}

/**
 * The samples of a photo. `pixels()` turns the colors of a profile into sRGB. A PNG that keeps the profile has the
 * samples as they were stored.
 */
async function photoPixels(
  { library, images, heic }: Tools,
  path: string,
  frame: number | undefined,
  { colors, format }: OtherAnswer,
) {
  if (format === 'heif' || format === 'jpegxl') {
    const choice = { colorOutput: 'preserve', ...(frame === undefined ? {} : { frame }) } as const
    const image = await (format === 'heif' ? heic.open(path) : images.open(path, choice))
    const raw = await image.autoOrient().toRaw()
    const sampleType = /16$/.test(raw.format)
      ? ('uint16' as const)
      : /32/.test(raw.format)
        ? ('float32' as const)
        : ('uint8' as const)
    const { buffer, byteOffset, byteLength } = raw.data
    const bytes = Buffer.from(new Uint8Array(buffer, byteOffset, byteLength))
    // Both decoders of JPEG XL keep the bit depth of the file.
    const depth = format === 'jpegxl' ? raw.sampleBitDepths?.[0] : undefined
    const step = depth && sampleType === 'uint16' ? (2 ** depth - 1) / 255 : undefined
    return { ...raw, data: typed(sampleType, bytes), sampleType, step }
  }
  const choice = frame === undefined ? {} : { frame }
  if (!colors) return library.openImage(path, choice).pixels()
  const image = (await images.open(path, { ...choice, colorOutput: 'preserve' })).autoOrient()
  try {
    return await library.openImage(withoutColors(await image.keepIcc().png().toBuffer())).pixels()
  } catch {
    // A GIF cannot keep its profile, and a gray profile does not fit a picture in RGB.
    return library.openImage(path, choice).pixels()
  }
}

const opaqueOf: Readonly<Record<string, number>> = { uint8: 255, uint16: 65535, float32: 1 }

interface Photo {
  readonly image?: {
    readonly width: number
    readonly height: number
    readonly orientation?: number
  }
  readonly frames?: number
}

async function photo(
  tools: Tools,
  path: string,
  { image, frames = 1 }: Photo,
  other: OtherAnswer,
  dump: Dump,
  result: Comparison,
) {
  const facts = other.facts ?? {}
  // libjxl and libheif give the size of the upright picture.
  const turned =
    (other.format === 'jpegxl' || other.format === 'heif') && (image?.orientation ?? 1) > 4
  const [across, down] = turned ? [facts.height, facts.width] : [facts.width, facts.height]
  if (image && across && (image.width !== across || image.height !== down))
    result.add({
      what: 'size',
      ours: [image.width, image.height],
      other: [facts.width, facts.height],
    })
  if (facts.pages !== undefined && frames !== facts.pages)
    result.add({ what: 'pages', ours: frames, other: facts.pages })
  if (image && facts.orientation && (image.orientation ?? 1) !== facts.orientation)
    result.add({ what: 'orientation', ours: image.orientation ?? null, other: facts.orientation })
  if (facts.hdr) {
    result.add({
      what: 'values',
      note: 'HDR colors. Our pixels are tone mapped for a normal screen',
    })
    return
  }
  for (const theirs of other.images ?? []) {
    const down = theirs.dims.indexOf('y')
    const [height = 1, width = 1, n = 1] = theirs.shape.slice(down)
    // A stack of pages is one array for the other reader.
    if (down > 1) result.notes.add('An array with more axes than pages was not compared')
    if (down > 1) continue
    for (const part of theirs.parts.slice(0, 12)) {
      const number = Object.values(part.at)[0] ?? theirs.frame ?? Number(theirs.name ?? 0)
      if (number >= frames) continue
      const label = `frame ${number}`
      const whole = part.width === width && part.height === height
      const orientation = theirs.orientation ?? 1
      if (!whole && orientation > 1) continue
      const [across, along] = orientation > 4 ? [height, width] : [width, height]
      const window = upright(
        dump.read(part, theirs.type, n),
        part.width,
        part.height,
        n,
        orientation,
      )
      const compare = async (colors: boolean) => {
        const pixels = await photoPixels(tools, path, frames > 1 ? number : undefined, {
          ...other,
          colors,
        })
        if (pixels.width !== across || pixels.height !== along)
          return { shape: [pixels.width, pixels.height] }
        const channels = pixels.data.length / across / along
        const data = whole ? pixels.data : cut(pixels.data, across, channels, part)
        return {
          found: samePicture(
            { ...pixels, data },
            window,
            orientation > 4 ? [part.height, part.width] : [part.width, part.height],
            'step' in pixels && pixels.step ? { ...theirs, step: pixels.step } : theirs,
            other.lossy ?? false,
          ),
        }
      }
      const { found, shape } = await compare(other.colors ?? false)
      if (shape) result.add({ what: 'shape', image: label, ours: shape, other: [across, along] })
      if (!found) break
      if (found.hidden) result.notes.add('The colors of fully transparent pixels differ')
      if (found.types) {
        const [ours, theirs] = found.types
        result.add({ what: 'type', image: label, ours, other: theirs })
      }
      result.values(label, found, found.example)
    }
  }
}

const like = (data: Samples, length: number) =>
  new (data.constructor as new (length: number) => Samples)(length)

/** Turn a picture as its EXIF orientation says. */
export function upright(
  data: Samples,
  width: number,
  height: number,
  n: number,
  orientation: number,
): Samples {
  if (orientation < 2 || orientation > 8) return data
  const made = like(data, data.length)
  const [across, down] = orientation > 4 ? [height, width] : [width, height]
  for (let y = 0; y < down; y++)
    for (let x = 0; x < across; x++) {
      const u = [2, 3, 6, 7].includes(orientation) ? across - 1 - x : x
      const v = [3, 4, 7, 8].includes(orientation) ? down - 1 - y : y
      const from = orientation > 4 ? u * width + v : v * width + u
      for (let c = 0; c < n; c++) made[(y * across + x) * n + c] = data[from * n + c] ?? 0
    }
  return made
}

/** The part of a picture that the other reader gave. */
function cut(data: Samples, across: number, n: number, { x, y, width, height }: Window): Samples {
  const made = like(data, width * height * n)
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * across + x) * n
    made.set(data.subarray(start, start + width * n) as never, row * width * n)
  }
  return made
}

/** Compare two pictures of the same size. */
function samePicture(
  pixels: { readonly data: Samples; readonly sampleType: string },
  other: Samples,
  [width, height]: readonly [number, number],
  { type: given, tolerance, step, bits }: OtherImage,
  lossy: boolean,
) {
  const { sampleType } = pixels
  const type = given === 'float16' ? 'float32' : given
  const [ourTop, theirTop] = [opaqueOf[sampleType] ?? 1, opaqueOf[type] ?? 1]
  const count = width * height
  const n = other.length / count
  let ours = pixels.data
  let theirs = other
  let channels = ours.length / count
  if (channels !== n) {
    const both = Math.max(channels, n) === 3 && channels + n === 4 ? 3 : 4
    ours = sameChannels(ours, channels, both, ourTop)
    theirs = sameChannels(theirs, n, both, theirTop)
    channels = both
  }
  let hidden = 0
  if (channels === 4)
    for (let i = 0; i < ours.length; i += 4)
      if (!ours[i + 3] && !theirs[i + 3])
        for (let c = i; c < i + 3; c++)
          if (ours[c] !== theirs[c]) {
            hidden++
            ours[c] = theirs[c] = 0
          }
  // Pictures have their brightest value at the top of the type. Files can have fewer bits. Gray pictures with
  // 10 to 14 bits keep their numbers.
  const top = bits && (bits < 8 || n > 1) && 2 ** bits - 1 < theirTop ? 2 ** bits - 1 : theirTop
  if (top !== theirTop && type.startsWith('uint'))
    for (let i = 0; i < theirs.length; i++)
      theirs[i] = Math.round((Number(theirs[i]) * theirTop) / top)
  const same = sampleType === type
  const scale = ourTop / theirTop
  if (!same) theirs = Float64Array.from(theirs as ArrayLike<number>, (value) => value * scale)
  const found = tally(ours, theirs, undefined, same ? tolerance : scale < 1 ? 1 : 0)
  if (lossy && sampleType === 'uint16') {
    // Limits are in steps of 8-bit colors.
    found.max /= step ?? 257
    found.sum /= step ?? 257
  }
  const { first } = found
  const note = !same
    ? 'after scaling to our type'
    : found.count && !lossy
      ? hint(ours, theirs, width, height, channels)
      : undefined
  return {
    ...found,
    hidden,
    ...(same ? {} : { types: [sampleType, type] }),
    example: {
      ...(first === undefined ? {} : { ours: String(ours[first]), other: String(theirs[first]) }),
      ...(note ? { note } : {}),
    },
  }
}

// ---- measured data --------------------------------------------------------------------------------------------

/** Part of an array with one axis. */
async function series(document: Document, index: number, [start, length]: [number, number]) {
  const dataset = await document.openDataset(document.datasets[index]?.id ?? '')
  const { axes, sampleType } = dataset.descriptor
  const [axis] = axes
  if (!axis || !dataset.readSeries) throw new Error('We do not read this array with one axis')
  const parts: Uint8Array[] = []
  for await (const block of dataset.readSeries({
    axisId: axis.id,
    fixedIndices: [],
    start,
    length,
  })) {
    parts.push(block.data.slice())
    block.release?.()
  }
  const bytes = new Uint8Array(Buffer.concat(parts))
  const size = isType(sampleType) ? arrays[sampleType].BYTES_PER_ELEMENT : 2
  // Our readers give the most significant byte first.
  for (let i = 0; i < bytes.length; i += size) bytes.subarray(i, i + size).reverse()
  return { samples: anyType(sampleType, bytes), type: sampleType }
}

/** The numbers of one window in the order of the other reader. */
async function ourWindow(
  session: Session,
  document: Document | undefined,
  index: number,
  dataset: Dataset,
  theirs: OtherImage,
  fit: Fit,
  part: Window,
): Promise<{ samples: Samples; type: string }> {
  const color = theirs.dims.at(-1) === 'sample' && theirs.shape.length > 1
  const line = theirs.shape.length === 1
  if (dataset.axes.length === 1 && document && !color && Math.min(part.width, part.height) === 1)
    return series(document, index, part.height === 1 ? [part.x, part.width] : [part.y, part.height])
  const down = line ? undefined : fit[theirs.dims.length - (color ? 3 : 2)]
  const across = fit[theirs.dims.length - (color ? 2 : 1)]
  const at: Record<string, number> = {}
  let pick: number | undefined
  theirs.dims.slice(0, color ? -3 : -2).forEach((name, i) => {
    const dimension = fit[i]
    const position = part.at[name]
    if (!dimension || position === undefined) return
    if (dimension.id === component) pick = position
    else at[dimension.id] = position
  })
  const spare = dataset.axes.filter(
    ({ id }) => id !== across?.id && id !== down?.id && at[id] === undefined,
  )
  // One of the two axes can be the components, as for a spectrum in each pixel.
  if (across?.id === component || down?.id === component) throw new Error('components as an axis')
  const horizontal = across?.id ?? spare.find(({ length }) => length === 1)?.id
  const vertical = down?.id ?? spare.find(({ length, id }) => length === 1 && id !== horizontal)?.id
  const colorAxis = color ? fit[theirs.dims.length - 1] : undefined
  for (const { id, length } of spare)
    if (id !== horizontal && id !== vertical && id !== colorAxis?.id && length === 1) at[id] = 0
  const pair = dataset.axes.length > 1 && horizontal && vertical
  // Some readers give a plane only one way round.
  const turned = pair && dataset.plane?.[0] === vertical && dataset.plane[1] === horizontal
  const read = async (more: Record<string, number>) => {
    const { npy: bytes, sampleType } = await session.extract({
      dataset: index,
      at: { ...at, ...more },
      ...(pair ? { axes: turned ? [vertical, horizontal] : [horizontal, vertical] } : {}),
      region: turned
        ? { x: part.y, y: part.x, width: part.height, height: part.width }
        : { x: part.x, y: part.y, width: part.width, height: part.height },
    })
    const samples = npy(bytes, sampleType)
    const each = samples.length / (part.width * part.height)
    return {
      samples: turned ? upright(samples, part.height, part.width, each, 5) : samples,
      type: sampleType,
    }
  }
  const count = part.width * part.height
  if (colorAxis && colorAxis.id !== component) {
    const planes = []
    for (let c = 0; c < colorAxis.length; c++) planes.push(await read({ [colorAxis.id]: c }))
    const [first] = planes
    if (!first) throw new Error('no color')
    const made = new (first.samples.constructor as new (length: number) => Samples)(
      count * planes.length,
    )
    planes.forEach(({ samples }, c) => {
      for (let i = 0; i < count; i++) made[i * planes.length + c] = samples[i] ?? 0
    })
    return { samples: made, type: first.type }
  }
  const whole = await read({})
  const n = whole.samples.length / count
  if (pick === undefined || n === 1) return whole
  const made = new (whole.samples.constructor as new (length: number) => Samples)(count)
  for (let i = 0; i < count; i++) made[i] = whole.samples[i * n + pick] ?? 0
  return { samples: made, type: whole.type }
}

const reversed = 'the same numbers with the rows in reverse order'
const counted = 'the same rows in reverse order, as counts without a scale'
const unscaled = 'counts without a scale'

/** The numbers as the other reader counts them, when it stores counts with a scale and we give values. */
function asValues(samples: Samples, scale: number, offset: number): Float64Array {
  return Float64Array.from(samples as ArrayLike<number>, (value) => Number(value) * scale + offset)
}

const single = (value: unknown, otherwise: number) =>
  typeof value === 'number'
    ? value
    : Array.isArray(value) && typeof value[0] === 'number'
      ? value[0]
      : otherwise

interface Candidate {
  readonly index: number
  readonly dataset: Dataset
  readonly fit: Fit
}

async function tryWindow(
  session: Session,
  document: Document | undefined,
  theirs: OtherImage,
  dump: Dump,
  candidate: Candidate,
  part: Window,
) {
  const { index, dataset, fit } = candidate
  const n =
    theirs.dims.at(-1) === 'sample' && theirs.shape.length > 1 ? (theirs.shape.at(-1) ?? 1) : 1
  let other = dump.read(part, theirs.type, n)
  const window = await ourWindow(session, document, index, dataset, theirs, fit, part)
  let ours = window.samples
  const { type } = window
  const colors = ours.length / (part.width * part.height)
  if (colors + n === 7) {
    ours = sameChannels(ours, colors, 4, opaqueOf[type] ?? 1)
    other = sameChannels(other, n, 4, opaqueOf[theirs.type] ?? 1)
  }
  const conversion = dataset.components?.[0]?.conversion
  const scale = single(theirs.scale, 1)
  const offset = single(theirs.offset, 0)
  // One side gives the marker of a missing sample and the other NaN.
  const marked = [dataset.noData, dataset.otherNoData].flat().map(Number)
  if (!theirs.physical && marked.length && other instanceof Float64Array)
    for (let i = 0; i < other.length; i++)
      if (Number.isNaN(other[i]) && marked.includes(Number(ours[i]))) other[i] = Number(ours[i])
  if (theirs.physical) {
    // Compare lengths in metres and other values in their own unit.
    const ourUnit = unitName(conversion?.unit ?? dataset.components?.[0]?.unit)
    const theirUnit = unitName(theirs.unit)
    const factor =
      ourUnit in powers && theirUnit in powers
        ? 10 ** ((powers[ourUnit] ?? 0) - (powers[theirUnit] ?? 0))
        : 1
    const values = asValues(
      ours,
      (conversion?.scale ?? 1) * factor,
      (conversion?.offset ?? 0) * factor,
    )
    const markers = [dataset.noData].flat().map(Number)
    for (let i = 0; i < values.length; i++) if (markers.includes(Number(ours[i]))) values[i] = NaN
    let low = Infinity
    let high = -Infinity
    for (const value of other as Float64Array) {
      if (value < low) low = value
      if (value > high) high = value
    }
    const limit = 2e-6 * Math.max(high - low, Math.abs(high), Math.abs(low))
    let found = tally(values, other, undefined, limit)
    let how = 'values'
    if (found.count && ourUnit === 'counts' && !conversion) {
      // We give the stored counts. They are right when one factor explains all of them.
      const top = values.reduce(
        (best, v, i) => (Math.abs(v) > Math.abs(values[best] ?? 0) ? i : best),
        0,
      )
      const turned = upright(other, part.width, part.height, n, 4)
      for (const [theirs, how] of [
        [other, unscaled],
        [turned, counted],
      ] as const) {
        const counts = asValues(ours, Number(theirs[top]) / Number(ours[top] ?? 1), 0)
        const close = tally(counts, theirs, undefined, limit)
        if (!close.count)
          return { ours: counts as Samples, other: theirs, type, found: close, n, how }
      }
    }
    if (found.count && part.height > 1) {
      const turned = tally(values, upright(other, part.width, part.height, n, 4), undefined, limit)
      if (!turned.count) {
        found = turned
        how = reversed
      }
    }
    return {
      ours: values as Samples,
      other,
      type,
      found,
      n,
      how,
    }
  }
  const found = tally(ours, other)
  if (found.count && part.y === 0 && part.height > 1) {
    const turned = upright(other, part.width, part.height, n, 4)
    const close = tally(ours, turned)
    if (!close.count) return { ours, other: turned, type, found: close, n, how: reversed }
  }
  if (found.count && conversion && theirs.scale === undefined) {
    // The other reader gives values where we give counts and a scale.
    const values = asValues(ours, conversion.scale, conversion.offset ?? 0)
    let size = 1
    for (const value of other)
      if (Number.isFinite(value)) size = Math.max(size, Math.abs(Number(value)))
    const close = tally(values, other, undefined, 2e-6 * size)
    if (close.count < found.count)
      return {
        ours: values as Samples,
        other,
        type,
        found: close,
        n,
        how: 'scaled by their reader',
      }
  }
  if (found.count && (scale !== 1 || offset !== 0)) {
    const values = asValues(other, scale, offset)
    const size = Math.max(...[scale, offset].map(Math.abs))
    const close = tally(
      ours,
      values,
      undefined,
      type === 'float32' ? 1e-6 * size * 65536 : 1e-12 * size * 65536,
    )
    if (close.count < found.count)
      return { ours, other: values as Samples, type, found: close, n, how: 'scaled by our reader' }
  }
  return { ours, other, type, found, n, how: '' }
}

function compareFacts(
  theirs: OtherImage,
  { dataset, fit }: Candidate,
  how: string,
  type: string,
  result: Comparison,
) {
  const image = theirs.name ?? '0'
  const [first] = dataset.components ?? []
  const conversion = first?.conversion
  if (!theirs.physical && !how && type !== theirs.type)
    result.add({ what: 'type', image, ours: type, other: theirs.type })
  const scale = single(theirs.scale, 1)
  const offset = single(theirs.offset, 0)
  if (conversion && theirs.scale === undefined && !theirs.physical)
    result.notes.add('We give a scale, the other reader has no word for one')
  else if (
    !how &&
    !theirs.physical &&
    (!near(conversion?.scale ?? 1, scale) || !near(conversion?.offset ?? 0, offset))
  )
    result.add({
      what: 'scale',
      image,
      ours: conversion ? [conversion.scale, conversion.offset] : null,
      other: [scale, offset],
    })
  // A marker that is not a number needs no word about it.
  const missing = [theirs.missing]
    .flat()
    .filter((value) => value !== undefined && value !== null && !Number.isNaN(Number(value)))
  if (missing.length && !theirs.physical) {
    const ours = [dataset.noData, dataset.otherNoData].flat().filter((value) => value !== undefined)
    const same = missing.every((value) =>
      ours.some(
        (mine) => Object.is(Number(mine), Number(value)) || near(Number(mine), Number(value), 1e-6),
      ),
    )
    if (!same)
      result.add({ what: 'missing', image, ours: ours.length ? ours : null, other: missing })
  }
  const unit = unitName(theirs.unit)
  const ourUnit = unitName(conversion?.unit ?? first?.unit)
  if (how === counted || how === unscaled) return
  if (unit && ourUnit && unit !== ourUnit && !(unit in powers && ourUnit in powers))
    result.add({ what: 'unit', image, ours: ourUnit, other: unit })
  else if (unit && !ourUnit) result.notes.add(`We give no unit, the other reader gives ${unit}`)
  theirs.steps?.forEach((step, i) => {
    const axis = dataset.axes.find(({ id }) => id === fit[i]?.id)
    if (axis?.coordinates.type !== 'linear') return
    const theirUnit = unitName(theirs.units?.[i])
    const mine = unitName(axis.unit)
    const factor =
      theirUnit in powers && mine in powers
        ? 10 ** ((powers[mine] ?? 0) - (powers[theirUnit] ?? 0))
        : theirUnit === mine || !theirs.units
          ? 1
          : undefined
    if (factor === undefined) {
      if (theirUnit && mine)
        result.add({ what: 'axis', image: `${image} ${axis.id}`, ours: mine, other: theirUnit })
      return
    }
    const ours = axis.coordinates.step * factor
    if (!near(Math.abs(ours), Math.abs(step), 1e-4))
      result.add({ what: 'axis', image: `${image} ${axis.id}`, ours, other: step, note: 'step' })
  })
  const place = dataset.spatialReference?.pixelToWorld
  if (theirs.transform && place) {
    const half = dataset.spatialReference?.pixelRegistration === 'pixel-is-point' ? 0.5 : 0
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = place
    const corner = [a, b, c - half * (a + b), d, e, f - half * (d + e)]
    const size = Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e))
    const good = [corner, place].some((mine) =>
      mine.every((value, i) => Math.abs(value - (theirs.transform?.[i] ?? 0)) <= 1e-3 * size),
    )
    if (!good) result.add({ what: 'place', image, ours: place, other: theirs.transform })
  }
}

/** The parts of an image along its first axis, for files where each of our datasets is one band or one time. */
function bandsOf(image: OtherImage, datasets: number): OtherImage[] {
  const [name = '', ...dims] = image.dims
  const [count = 0, ...shape] = image.shape
  if (dims.length < 2 || (name !== 'band' && count !== datasets)) return []
  return Array.from({ length: count }, (_, band) => ({
    ...image,
    name: `${image.name ?? ''} ${name} ${band + 1}`.trim(),
    dims,
    shape,
    parts: image.parts.filter(({ at }) => at[name] === band),
  }))
}

const plainName = (name: string) => name.replace(/^\/+/, '')

async function measured(
  session: Session,
  document: Document | undefined,
  datasets: readonly Dataset[],
  other: OtherAnswer,
  dump: Dump,
  result: Comparison,
) {
  const used = new Set<number>()
  let matched = 0
  const without: OtherImage[] = []
  const layouts = (image: OtherImage) =>
    datasets.flatMap((dataset) => {
      const colors = dataset.components?.length ?? 1
      const last = image.shape.length - 1
      // One side can have an opaque alpha channel that the other leaves out.
      const alpha = image.dims[last] === 'sample' && (image.shape[last] ?? 0) + colors === 7
      const shape = alpha ? [...image.shape.slice(0, last), colors] : image.shape
      return fits(image.dims, shape, ourDimensions(dataset))
        .slice(0, 8)
        .map((fit): Candidate => ({ index: dataset.index, dataset, fit }))
    })
  const images = (other.images ?? []).flatMap((image) => {
    const bands = layouts(image).length ? [] : bandsOf(image, datasets.length)
    return bands.length ? bands : [image]
  })
  const names = document?.datasets.map(({ id }) => plainName(id)) ?? []
  const byName = images.some(({ name }) => name && names.includes(plainName(name)))
  for (const theirs of images) {
    const image = theirs.name ?? '0'
    const [part] = theirs.parts
    if (!part) continue
    let candidates = layouts(theirs)
    // Both sides name the arrays of an HDF5, NetCDF or Zarr file. Otherwise the shape decides.
    if (byName) candidates = candidates.filter(({ index }) => names[index] === plainName(image))
    // Datasets that were not used before come first, then those with a similar name.
    const word = plainName(image).split(/[^a-z0-9]/i)[0] ?? ''
    const order = ({ index }: Candidate) =>
      Number(used.has(index)) * 2 +
      Number(!(document?.datasets[index]?.name ?? '').startsWith(word))
    candidates.sort((a, b) => order(a) - order(b))
    let best: { candidate: Candidate; tried: Awaited<ReturnType<typeof tryWindow>> } | undefined
    let failure: unknown
    for (const candidate of candidates.slice(0, 200)) {
      try {
        const tried = await tryWindow(session, document, theirs, dump, candidate, part)
        // A dataset that belongs to an earlier array is no counterpart, unless it is equal.
        if (used.has(candidate.index) && tried.found.count) continue
        if (!best || tried.found.count < best.tried.found.count) best = { candidate, tried }
        if (!tried.found.count) break
      } catch (error) {
        failure ??= error
      }
    }
    if (!best) {
      if (failure) result.add({ what: 'unreadable', image, note: message(failure) })
      else without.push(theirs)
      continue
    }
    matched++
    const { candidate, tried } = best
    used.add(candidate.index)
    if (candidate.fit !== candidates.find(({ index }) => index === candidate.index)?.fit)
      result.notes.add(
        `Axes of ${image} fit in the order ${candidate.fit.map((d) => d?.id ?? '-').join(', ')}`,
      )
    const found: Tally = { count: 0, of: 0, sum: 0, max: 0 }
    let note = tried.found.count
      ? hint(tried.ours, tried.other, part.width, part.height, tried.n)
      : undefined
    let first: Partial<Difference> = {}
    for (const next of theirs.parts) {
      const got =
        next === part ? tried : await tryWindow(session, document, theirs, dump, candidate, next)
      const start = got.found.first
      if (start !== undefined && first.ours === undefined) {
        first = { ours: String(got.ours[start]), other: String(got.other[start]) }
        note ??= `first at sample ${start} of the window ${JSON.stringify(next)}`
      }
      found.count += got.found.count
      found.of += got.found.of
      found.sum += got.found.sum
      found.max = Math.max(found.max, got.found.max)
    }
    result.values(image, found, { ...first, ...(note ? { note } : {}) })
    if (tried.how === reversed || tried.how === counted)
      result.add({ what: 'order', image, note: tried.how })
    if (tried.how === 'scaled by our reader')
      result.notes.add('Our reader applies the scale of the file')
    compareFacts(theirs, candidate, tried.how, tried.type, result)
  }
  const shape = (image: OtherImage) =>
    image.dims.map((name, i) => `${name} ${image.shape[i]}`).join(', ')
  if (without.length && !matched)
    result.add({
      what: 'shape',
      ours: datasets.slice(0, 6).map((dataset) =>
        ourDimensions(dataset)
          .map(({ id, length }) => `${id} ${length}`)
          .join(', '),
      ),
      other: without.slice(0, 6).map(shape),
    })
  else if (without.length)
    result.notes.add(
      `${without.length} arrays of the other reader have no counterpart: ${without.slice(0, 3).map(shape).join(' | ')}`,
    )
  const left = datasets.filter(({ index }) => !used.has(index)).length
  if (matched && left)
    result.notes.add(`${left} of our ${datasets.length} datasets were not compared`)
}

// ---- one file ------------------------------------------------------------------------------------------------

export interface OurRequest {
  readonly path: string
  readonly dump: string
  readonly other: OtherAnswer
}

async function run(tools: Tools, { path, dump: dumpPath, other }: OurRequest): Promise<OurAnswer> {
  const result = new Comparison()
  const answer = (more: Partial<OurAnswer>): OurAnswer => ({
    ...more,
    differences: result.differences,
    samples: result.samples,
    max: result.max,
    mean: result.samples ? result.sum / result.samples : 0,
    notes: [...result.notes],
  })
  let session: Session | undefined
  let dump: Dump | undefined
  const known: { format?: string; reader?: string } = {}
  try {
    if (other.format === 'heif') {
      const { width, height, orientation } = await (await tools.heic.open(path)).metadata()
      const image = { width, height, ...(orientation ? { orientation } : {}) }
      dump = new Dump(dumpPath)
      await photo(tools, path, { image }, other, dump, result)
      return answer({ format: 'heif' })
    }
    session = await tools.inspect.openInspection(path)
    const { inspection } = session
    if (inspection.format) known.format = inspection.format
    if (inspection.reader) known.reader = inspection.reader.id.replace(/^purejsimage\//, '')
    const datasets = [...inspection.datasets]
    const document = inspection.reader
      ? await tools.open(path, inspection.reader.id).catch(() => undefined)
      : undefined
    const names = new Set((other.images ?? []).map(({ name }) => plainName(name ?? '')))
    const wanted = (document?.datasets ?? []).flatMap(({ id }, i) =>
      i >= datasets.length && names.has(plainName(id)) ? [i] : [],
    )
    for (let i = datasets.length; i < Math.min(inspection.datasetCount, 64); i++) wanted.push(i)
    for (const dataset of new Set(wanted.slice(0, 64)))
      datasets.push(...(await tools.inspect.inspect(path, { dataset })).datasets)
    const [first] = datasets
    if (!first)
      return answer({
        ...known,
        refused: inspection.message ?? inspection.status,
        code: inspection.code,
      })
    if (!other.images) {
      // Nothing to compare with. Read one plane, because an open header says little.
      const [only] = first.axes
      if (first.sampleType === undefined) await tools.library.openImage(path).pixels()
      else if (document && only && first.axes.length === 1)
        await series(document, first.index, [0, Math.min(only.length, 512)])
      else {
        // Without a plane of its own, take the last two axes.
        const [down, across] = first.axes.slice(-2)
        const made: [string, string] | undefined =
          first.plane || !down || !across ? undefined : [across.id, down.id]
        const plane: readonly string[] = first.plane ?? made ?? []
        const { width = across?.length ?? 1, height = down?.length ?? 1 } = first
        const at = Object.fromEntries(
          first.axes.filter(({ id }) => !plane.includes(id)).map(({ id }) => [id, 0]),
        )
        await session.extract({
          dataset: first.index,
          at,
          ...(made ? { axes: made } : {}),
          region: { x: 0, y: 0, width: Math.min(width, 512), height: Math.min(height, 512) },
        })
      }
      return answer(known)
    }
    dump = new Dump(dumpPath)
    if (first.sampleType === undefined)
      await photo(
        tools,
        path,
        {
          ...(inspection.image ? { image: inspection.image } : {}),
          ...(first.frames ? { frames: first.frames } : {}),
        },
        other,
        dump,
        result,
      )
    else await measured(session, document, datasets, other, dump, result)
    return answer(known)
  } catch (error) {
    const code = codeOf(error)
    return answer({ ...known, refused: message(error).slice(0, 300), ...(code ? { code } : {}) })
  } finally {
    dump?.close()
    await session?.close().catch(() => undefined)
  }
}

if (process.argv[1] === import.meta.filename) {
  const root = process.argv[2]
  if (!root) throw new Error('Give the folder of the built package')
  const from = <T>(path: string): Promise<T> => import(pathToFileURL(join(root, 'dist', path)).href)
  const library = await from<Library>('index.js')
  const { allCodecs } =
    await from<typeof import('../../src/codec-entries/all.ts')>('codec-entries/all.js')
  const { experimentalHeicCodec } = await from<
    typeof import('../../src/codec-entries/experimental/heic.ts')
  >('codec-entries/experimental/heic.js')
  const { createScientificPathContext } =
    await from<typeof import('../../src/scientific/node.ts')>('scientific/node.js')
  const tools: Tools = {
    inspect: await from<Inspect>('inspect/node.js'),
    library,
    images: library.createImageLibrary(allCodecs),
    heic: library.createImageLibrary([experimentalHeicCodec]),
    async open(path, id) {
      const name = id.replace(/^purejsimage\//, '')
      const file = name.startsWith('geo/')
        ? `geo/readers/${name.slice(4)}.js`
        : `scientific/readers/${name}.js`
      const context = createScientificPathContext
      if (name === 'zarr') {
        const { createZarrReader } =
          await from<typeof import('../../src/scientific/readers/zarr.ts')>(file)
        // The same arrays in the same order as in an inspection.
        const listed = createZarrReader({ arrayPaths: 'listed', coordinates: true })
        const root = ['zarr.json', '.zmetadata', '.zgroup', '.zarray']
          .map((entry) => join(path, entry))
          .find(existsSync)
        return root ? listed.open(await context(root)) : undefined
      }
      const exported: unknown[] = Object.values(await from<object>(file))
      const reader = exported.find((item): item is Reader => isReader(item, id))
      return reader?.open(await context(path))
    },
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const request: OurRequest = JSON.parse(line)
    const reply = await run(tools, request).catch((error: unknown) => ({
      refused: message(error).slice(0, 300),
      differences: [],
      samples: 0,
      max: 0,
      mean: 0,
      notes: [],
    }))
    process.stdout.write(
      `${JSON.stringify(reply, (_, value) => (typeof value === 'number' && !Number.isFinite(value) ? String(value) : value))}\n`,
    )
  }
}
