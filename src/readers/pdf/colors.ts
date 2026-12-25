import {
  adaptedSrgbMatrix,
  applyRgbIcc,
  type CmykIccTransform,
  linearToSrgb,
  parseCmykIccTransform,
  parseGrayIccTransform,
  parseRgbIccTransform,
  type RgbIccTransform,
  writeCmykIcc,
} from '../../codecs/icc.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import type { File } from './file.ts'
import { tintFunction } from './functions.ts'
import { ink, inkRows } from './ink.ts'
import {
  ascii,
  bad,
  bound,
  type Dict,
  dict,
  integer,
  name,
  type Stream,
  stream,
  type Value,
} from './syntax.ts'
import { type Rows, type TintColor, tintRows } from './tints.ts'

export function unsupported(kind = 'unknown'): never {
  throw unsupportedOperation(
    `Unsupported PDF color space ${kind}. Export the picture with a PDF program.`,
  )
}
const byte = (x: number) => Math.max(0, Math.min(255, Math.round(255 * x)))
const unit = (x: number) => Math.max(0, Math.min(1, x))
const pack = (out: Uint8Array) => (Number(out[0]) << 16) | (Number(out[1]) << 8) | Number(out[2])
const one = new Uint8Array(3)
export function paint(v: number[]) {
  if (v.length === 4) {
    const [c = 0, m = 0, y = 0, k = 0] = v
    ink(unit(c), unit(m), unit(y), unit(k), one, 0)
    return pack(one)
  }
  if (v.length === 1) return byte(v[0] ?? 0) * 65793
  if (v.length === 3) return (byte(v[0] ?? 0) << 16) | (byte(v[1] ?? 0) << 8) | byte(v[2] ?? 0)
  return unsupported()
}
/** A parsed ICC profile. The number of channels says which one. */
export interface Profile {
  gray?: Uint8Array
  rgb?: RgbIccTransform
  cmyk?: CmykIccTransform
}
function parseProfile(data: Uint8Array, channels: number): Profile {
  if (channels === 1) return { gray: parseGrayIccTransform(data) }
  if (channels === 3) return { rgb: parseRgbIccTransform(data) }
  return { cmyk: parseCmykIccTransform(data) }
}
export interface Space {
  channels: number
  kind: string
  label?: string
  tint?: TintColor
  palette?: Uint8Array
  profile?: Profile
  gamma?: number[]
  matrix?: number[]
  range?: number[]
  lab?: Float64Array
  /** What is wrong with these colors, for a note on the page. */
  issue?: string
}
/** Whether a color space is the same everywhere. Any other name stands for an entry of the page. */
export function sameOnEachPage(file: File, v: Value | undefined, depth = 0): boolean {
  const value = file.get(v)
  if (value === null) return true
  const [kind, a, b] = Array.isArray(value) ? value : [value]
  const id = name(file.get(kind)) ?? ''
  if (/^(?:Device(?:RGB|Gray|CMYK)|RGB|G|CMYK|ICCBased|CalGray|CalRGB|Lab)$/u.test(id)) return true
  if (depth > 5) return false
  if (id === 'Indexed' || id === 'I') return sameOnEachPage(file, a, depth + 1)
  return (id === 'Separation' || id === 'DeviceN') && sameOnEachPage(file, b, depth + 1)
}
// None paints no marks. A figure alone appears on white.
export function noInk(file: File, res: Dict, v: Value | undefined, depth = 0): boolean {
  if (depth >= 6) return false
  const cs = file.get(v)
  if (Array.isArray(cs)) {
    const kind = name(file.get(cs[0]))
    if (kind === 'Indexed' || kind === 'I') return noInk(file, res, cs[1], depth + 1)
    if (kind === 'Separation') return name(file.get(cs[1])) === 'None'
    if (kind === 'DeviceN') {
      const inks = file.get(cs[1])
      return (
        Array.isArray(inks) &&
        inks.length > 0 &&
        inks.length <= 32 &&
        inks.every((i) => name(file.get(i)) === 'None')
      )
    }
  } else if (cs && !sameOnEachPage(file, cs)) {
    const names = file.get(res.get('ColorSpace'))
    if (names instanceof Map) return noInk(file, res, names.get(name(cs) ?? ''), depth + 1)
  }
  return false
}

const profileChannels = new Map([
  ['GRAY', 1],
  ['RGB ', 3],
  ['CMYK', 4],
])
async function iccSpace(file: File, s: Stream, res: Dict, depth: number): Promise<Space> {
  const channels = integer(file.get(s.dict.get('N')))
  if (![1, 3, 4].includes(channels)) unsupported(`ICCBased with ${channels} channels`)
  const kind = channels === 1 ? 'gray' : channels === 3 ? 'rgb' : 'cmyk'
  try {
    return {
      channels,
      kind,
      profile: await file.profile(s, (data) => parseProfile(data, channels)),
    }
  } catch (error) {
    if (!(error instanceof ImageError) || error.code === 'LIMIT_EXCEEDED') throw error
    // ImageMagick adds an RGB profile to gray pictures. It says nothing about their colors.
    const header =
      error.code === 'INVALID_INPUT' ? await file.data(s).catch(() => undefined) : undefined
    const made = header && profileChannels.get(ascii(header, 16, 20))
    if (header && made && made !== channels && ascii(header, 36, 40) === 'acsp')
      return { channels, kind }
    // A figure has no notes, so it cannot say that its colors are not exact.
    if (!file.damage && error.code !== 'UNSUPPORTED_OPERATION')
      throw invalidInput(
        'The color profile of this figure is damaged. Draw the whole page to see it with plain colors.',
      )
    if (!file.damage) throw error
    // The file can name other colors for this case. If not, the channels say which device it is.
    const issue = 'Damaged or unknown color profile replaced. Check the colors.'
    const name = file.get(s.dict.get('Alternate'))
    let other: Space | undefined
    try {
      if (name) other = await color(file, name, res, depth + 1)
    } catch (e) {
      // The other colors can be damaged too, or name this profile again.
      if (!(e instanceof ImageError) || file.budget.bytes < 0) throw e
    }
    if (other?.channels !== channels || other.palette || other.tint)
      return { channels, kind, issue }
    return { ...other, issue }
  }
}
/** Spaces that look the same on each page are parsed once for a read. */
async function color(file: File, v: Value, res: Dict, depth = 0): Promise<Space> {
  bound(depth < 6)
  const value = file.get(v)
  if (!Array.isArray(value)) return parseSpace(file, value, res, depth)
  const known = file.spaces.get(value)
  if (known) return known
  const before = file.budget.bytes
  const space = await parseSpace(file, value, res, depth)
  // Tables of a function can be large. Keep only what the read can afford.
  const cost = before - file.budget.bytes
  if (cost <= file.spaceRoom && sameOnEachPage(file, value)) {
    file.spaceRoom -= cost
    file.spaces.set(value, space)
  }
  return space
}
async function parseSpace(file: File, value: Value, res: Dict, depth: number): Promise<Space> {
  const a = Array.isArray(value) ? value : [value]
  const kind = name(file.get(a[0])) ?? unsupported()
  const d = file.get(a[1])
  if (kind === 'DeviceRGB' || kind === 'RGB') return { channels: 3, kind: 'rgb' }
  if (kind === 'DeviceGray' || kind === 'G') return { channels: 1, kind: 'gray' }
  if (kind === 'DeviceCMYK' || kind === 'CMYK') return { channels: 4, kind: 'cmyk' }
  if (kind === 'ICCBased') return iccSpace(file, stream(d) ?? bad(), res, depth)
  if (kind === 'CalGray' || kind === 'CalRGB' || kind === 'Lab') {
    const params = dict(d)
    const white = file.nums(params.get('WhitePoint'), 3)
    if (white.some((n) => n <= 0) || white[1] !== 1) bad()
    if (kind === 'Lab') {
      const x = white[0] ?? bad(),
        z = white[2] ?? bad()
      return {
        lab: adaptedSrgbMatrix(Float64Array.of(x, 0, 0, 0, 1, 0, 0, 0, z), [x, 1, z]),
        channels: 3,
        kind,
        range: [0, 100, ...file.nums(params.get('Range') ?? [-100, 100, -100, 100], 4)],
      }
    }
    if (kind === 'CalGray') {
      const gamma = file.get(params.get('Gamma')) ?? 1
      if (typeof gamma !== 'number' || gamma <= 0) bad()
      return { channels: 1, kind, gamma: [gamma] }
    }
    const matrix = file.nums(params.get('Matrix') ?? [1, 0, 0, 0, 1, 0, 0, 0, 1], 9)
    for (let i = 0; i < 9; i++)
      matrix[i] = ((matrix[i] ?? 0) * ([0.95047, 1, 1.08883][i % 3] ?? 0)) / (white[i % 3] ?? 0)
    const gamma = file.nums(params.get('Gamma') ?? [1, 1, 1], 3)
    if (gamma.some((n) => n <= 0)) bad()
    return { channels: 3, kind, gamma, matrix }
  }
  if (kind === 'Indexed' || kind === 'I') {
    const base = await color(file, d, res, depth + 1)
    const size = integer(file.get(a[2])) + 1
    if (size > 256) bad()
    const lookup = file.get(a[3])
    const table =
      lookup instanceof Uint8Array
        ? await file.string(lookup)
        : await file.data(stream(lookup) ?? bad())
    return {
      channels: 1,
      kind: 'palette',
      palette: rgb(table, size, 1, 8, base),
      ...(base.issue && { issue: base.issue }),
    }
  }
  if (kind === 'Separation' || kind === 'DeviceN') {
    const fn = file.get(a[3])
    const params = stream(fn)?.dict ?? fn
    const type = params instanceof Map ? file.get(params.get('FunctionType')) : null
    const inks = kind === 'DeviceN' ? (Array.isArray(d) ? d : bad()) : [d]
    const channels = inks.length
    const description = Array.isArray(fn)
      ? 'array'
      : typeof type === 'number'
        ? `type ${type}`
        : 'of unknown type'
    const label = `${kind} with ${channels} ink${channels === 1 ? '' : 's'}, tint function ${description}`
    try {
      bound(channels <= 32)
      if (!channels) bad()
      const names = inks.map((v) => name(file.get(v)) ?? bad())
      if (kind === 'DeviceN' && names.includes('All')) bad()
      if (names.every((n) => n === 'None') || names[0] === 'All') {
        const none = names[0] === 'None'
        return {
          kind: 'tint',
          label,
          channels,
          tint: (input, out) => {
            out.fill(none ? 255 : byte(1 - Number(input[0])))
          },
        }
      }
      const base = await color(file, file.get(a[2]), res, depth + 1)
      if (base.tint || base.palette) unsupported(base.kind)
      const evaluate = await tintFunction(file, fn, channels, base.channels)
      const coordinates = new Float64Array(base.channels)
      const render = colorOf(base)
      return {
        kind: 'tint',
        label,
        channels,
        tint: (input, out) => {
          evaluate(input, coordinates)
          for (let i = 0; i < base.channels; i++)
            coordinates[i] = Math.max(
              base.range?.[2 * i] ?? 0,
              Math.min(base.range?.[2 * i + 1] ?? 1, Number(coordinates[i])),
            )
          render(coordinates, out)
        },
        ...(base.issue && { issue: base.issue }),
      }
    } catch (error) {
      if (error instanceof ImageError)
        throw new ImageError(error.code, `${label}. ${error.message}`)
      throw error
    }
  }
  const names = file.get(res.get('ColorSpace'))
  if (names instanceof Map && names.has(kind))
    return color(file, file.get(names.get(kind)), res, depth + 1)
  return unsupported(kind)
}
export async function spaceOf(file: File, d: Dict, res: Dict) {
  if (file.get(d.get('ImageMask')) === true) return { kind: 'gray', channels: 1 }
  const cs = file.get(d.get('ColorSpace'))
  if (!cs && file.filters(d).at(-1) === 'JPXDecode') return { kind: 'embedded', channels: 3 }
  const space = await color(file, cs, res)
  if (space.issue) file.damage?.(space.issue)
  // A matte must be removed in the original ink space before applying
  // the function. Doing it on RGB can show a different color.
  if (space.tint && stream(file.get(d.get('SMask')))?.dict.has('Matte'))
    unsupported(`${space.label} with a preblended mask`)
  return space
}
function unlab(t: number) {
  return t > 6 / 29 ? t * t * t : ((116 * t - 16) * 27) / 24389
}

/** Makes one sRGB pixel from the coordinates of a color. */
export function colorOf(space: Space): TintColor {
  const { channels, kind, palette, profile, gamma, matrix, lab } = space
  if (space.tint) return space.tint
  const at = (v: Float64Array, i: number) => v[i] ?? 0
  if (palette)
    return (v, out) => {
      const j = Math.min(palette.length - 3, Math.max(0, Math.round(at(v, 0))) * 3)
      for (let i = 0; i < 3; i++) out[i] = palette[j + i] ?? 0
    }
  if (channels === 1) {
    const { gray } = profile ?? {}
    return (v, out) => {
      const g = byte(gamma ? linearToSrgb(at(v, 0) ** (gamma[0] ?? 0)) : at(v, 0))
      out.fill(gray ? (gray[g] ?? 0) : g)
    }
  }
  if (profile?.cmyk) {
    const { cmyk } = profile
    return (v, out) =>
      writeCmykIcc(cmyk, byte(at(v, 0)), byte(at(v, 1)), byte(at(v, 2)), byte(at(v, 3)), out, 0)
  }
  if (kind === 'cmyk')
    return (v, out) => ink(unit(at(v, 0)), unit(at(v, 1)), unit(at(v, 2)), unit(at(v, 3)), out, 0)
  if (lab)
    return (v, out) => {
      const fy = (at(v, 0) + 16) / 116
      const X = unlab(fy + at(v, 1) / 500),
        Y = unlab(fy),
        Z = unlab(fy - at(v, 2) / 200)
      for (let i = 0; i < 3; i++)
        out[i] = byte(
          linearToSrgb(
            X * (lab[3 * i] ?? 0) + Y * (lab[3 * i + 1] ?? 0) + Z * (lab[3 * i + 2] ?? 0),
          ),
        )
    }
  if (matrix && gamma)
    return (v, out) => {
      const u = at(v, 0) ** (gamma[0] ?? 0),
        s = at(v, 1) ** (gamma[1] ?? 0),
        t = at(v, 2) ** (gamma[2] ?? 0)
      const X = (matrix[0] ?? 0) * u + (matrix[3] ?? 0) * s + (matrix[6] ?? 0) * t,
        Y = (matrix[1] ?? 0) * u + (matrix[4] ?? 0) * s + (matrix[7] ?? 0) * t,
        Z = (matrix[2] ?? 0) * u + (matrix[5] ?? 0) * s + (matrix[8] ?? 0) * t
      out[0] = byte(linearToSrgb(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z))
      out[1] = byte(linearToSrgb(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z))
      out[2] = byte(linearToSrgb(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z))
    }
  return (v, out) => {
    for (let i = 0; i < 3; i++) out[i] = byte(at(v, i))
    if (profile?.rgb) applyRgbIcc(out, profile.rgb)
  }
}

export function rgb(
  data: Uint8Array,
  width: number,
  height: number,
  bits: number,
  space: Space,
  decode?: number[],
  key?: number[],
  alpha?: Uint8Array,
) {
  return rowColors(width, bits, space, decode, key)(data, height, 0, width, alpha)
}

/**
 * Other programs show missing samples as white. No sample of an ink, a palette or a reversed range
 * is always white, so change the pixels after the first `known` bytes of the rows.
 */
export function whiten(
  pixels: Uint8Array,
  known: number,
  row: number,
  bitsPerPixel: number,
  left: number,
  width: number,
  alpha?: Uint8Array,
) {
  const y = Math.floor(Math.max(0, known) / row)
  const x = Math.floor(((Math.max(0, known) - y * row) * 8) / bitsPerPixel) - left
  const from = y * width + Math.max(0, Math.min(width, x))
  pixels.fill(255, from * 3)
  alpha?.fill(255, from)
}

/** Converts bands of samples that are `across` pixels wide. Choose the loop before the pixels. */
export function rowColors(
  across: number,
  bits: number,
  space: Space,
  decode?: number[],
  key?: number[],
): Rows {
  const { channels, kind, profile } = space
  if (![1, 2, 4, 8, 16].includes(bits))
    unsupported(`${space.label ?? kind} with ${bits} bits per sample`)
  const row = Math.ceil((across * channels * bits) / 8)
  const max = (1 << bits) - 1
  const table = decode ?? space.range
  const plain = !table && !key
  const low = new Float64Array(channels),
    step = new Float64Array(channels)
  for (let i = 0; i < channels; i++) {
    low[i] = table?.[2 * i] ?? 0
    step[i] = ((table?.[2 * i + 1] ?? (kind === 'palette' ? max : 1)) - (low[i] ?? 0)) / max
  }
  const start = (height: number, width: number, data: Uint8Array, target?: Uint8Array) => {
    if (data.length < row * height) bad()
    return target ?? new Uint8Array(width * height * 3)
  }
  if (kind === 'gray' && plain && !profile && bits <= 8)
    return (data, height, left, width, _, target) => {
      const out = start(height, width, data, target)
      const scale = Math.trunc(255 / max)
      for (let y = 0, p = 0; y < height; y++) {
        let bit = (y * row + (bits === 8 ? left : 0)) * 8 + (bits === 8 ? 0 : left * bits)
        for (let x = 0; x < width; x++, bit += bits) {
          const g = (((data[bit >>> 3] ?? 0) >>> (8 - bits - (bit & 7))) & max) * scale
          out[p++] = g
          out[p++] = g
          out[p++] = g
        }
      }
      return out
    }
  if (kind === 'cmyk' && !profile && !key && bits === 8) {
    const levels = new Float64Array(1024)
    for (let i = 0; i < 1024; i++)
      levels[i] = unit((low[i >> 8] ?? 0) + (i & 255) * (step[i >> 8] ?? 0))
    return (data, height, left, width, _, target) => {
      const out = start(height, width, data, target)
      for (let y = 0; y < height; y++)
        inkRows(
          data.subarray(y * row + left * 4),
          levels,
          out.subarray(y * width * 3, (y + 1) * width * 3),
        )
      return out
    }
  }
  // A profile for three channels works on whole rows of device colors.
  const { rgb: transform } = profile ?? {}
  const rows: Rows =
    kind === 'rgb' && plain && bits === 8
      ? (data, height, left, width, _, target) => {
          const out = start(height, width, data, target)
          for (let y = 0; y < height; y++) {
            const from = y * row + left * 3
            out.set(data.subarray(from, from + width * 3), y * width * 3)
          }
          return out
        }
      : tintRows(
          across,
          bits,
          channels,
          space.tint
            ? (i, n) => {
                const a = decode?.[2 * i] ?? 0,
                  b = decode?.[2 * i + 1] ?? 1
                return unit(a + (n / max) * (b - a))
              }
            : (i, n) => (low[i] ?? 0) + n * (step[i] ?? 0),
          key,
          colorOf(transform ? { channels, kind } : space),
        )
  if (!transform) return rows
  return (...band) => {
    const out = rows(...band)
    applyRgbIcc(out, transform)
    return out
  }
}
