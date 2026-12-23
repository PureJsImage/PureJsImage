import {
  adaptedSrgbMatrix,
  applyRgbIcc,
  linearToSrgb,
  parseCmykIccTransform,
  parseGrayIccTransform,
  parseRgbIccTransform,
  writeCmykIcc,
} from '../../codecs/icc.ts'
import { ImageError, unsupportedOperation } from '../../errors.ts'
import type { File } from './file.ts'
import { tintFunction } from './functions.ts'
import { bad, bound, type Dict, dict, integer, name, stream, type Value } from './syntax.ts'
import { type TintColor, tintRows } from './tints.ts'

export function unsupported(kind = 'unknown'): never {
  throw unsupportedOperation(
    `Unsupported PDF color space ${kind}. Export the picture with a PDF program.`,
  )
}
const byte = (x: number) => Math.max(0, Math.min(255, Math.round(255 * x)))
// End points measured with pdfimages on the sixteen combinations of solid inks.
const corners = Uint8Array.of(
  255,
  255,
  255,
  0,
  173,
  239,
  236,
  0,
  140,
  46,
  49,
  146,
  255,
  242,
  0,
  0,
  166,
  80,
  237,
  28,
  36,
  54,
  54,
  57,
  35,
  31,
  32,
  0,
  15,
  36,
  36,
  0,
  0,
  0,
  0,
  2,
  28,
  26,
  0,
  0,
  19,
  0,
  34,
  0,
  0,
  0,
  0,
  0,
)
function ink(c: number, m: number, y: number, k: number) {
  c = Math.max(0, Math.min(1, c))
  m = Math.max(0, Math.min(1, m))
  y = Math.max(0, Math.min(1, y))
  k = Math.max(0, Math.min(1, k))
  let r = 0,
    g = 0,
    b = 0
  for (let i = 0; i < 16; i++) {
    const factor =
      (i & 1 ? c : 1 - c) * (i & 2 ? m : 1 - m) * (i & 4 ? y : 1 - y) * (i & 8 ? k : 1 - k)
    r += factor * (corners[i * 3] ?? 0)
    g += factor * (corners[i * 3 + 1] ?? 0)
    b += factor * (corners[i * 3 + 2] ?? 0)
  }
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)
}
export function paint(v: number[]) {
  if (v.length === 4) return ink(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0)
  if (v.length === 1) return byte(v[0] ?? 0) * 65793
  if (v.length === 3) return (byte(v[0] ?? 0) << 16) | (byte(v[1] ?? 0) << 8) | byte(v[2] ?? 0)
  return unsupported()
}
export interface Space {
  channels: number
  kind: string
  label?: string
  tint?: TintColor
  palette?: Uint8Array
  profile?: Uint8Array
  gamma?: number[]
  matrix?: number[]
  range?: number[]
  lab?: Float64Array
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

async function color(file: File, v: Value, res: Dict, depth = 0): Promise<Space> {
  bound(depth < 6)
  const value = file.get(v)
  const a = Array.isArray(value) ? value : [value]
  const kind = name(file.get(a[0])) ?? unsupported()
  const d = file.get(a[1])
  if (kind === 'DeviceRGB' || kind === 'RGB') return { channels: 3, kind: 'rgb' }
  if (kind === 'DeviceGray' || kind === 'G') return { channels: 1, kind: 'gray' }
  if (kind === 'DeviceCMYK' || kind === 'CMYK') return { channels: 4, kind: 'cmyk' }
  if (kind === 'ICCBased') {
    const s = stream(d) ?? bad()
    const channels = integer(file.get(s.dict.get('N')))
    if (![1, 3, 4].includes(channels)) unsupported(`ICCBased with ${channels} channels`)
    return {
      channels,
      kind: channels === 1 ? 'gray' : channels === 3 ? 'rgb' : 'cmyk',
      profile: await file.data(s),
    }
  }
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
    return { channels: 1, kind: 'palette', palette: rgb(table, size, 1, 8, base) }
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
      const render = rowColors(1, 8, base)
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
          render(coordinates, 1, 0, 1, undefined, out)
        },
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
  // A matte must be removed in the original ink space before applying
  // the function. Doing it on RGB can show a different color.
  if (space.tint && stream(file.get(d.get('SMask')))?.dict.has('Matte'))
    unsupported(`${space.label} with a preblended mask`)
  return space
}
function unlab(t: number) {
  return t > 6 / 29 ? t * t * t : ((116 * t - 16) * 27) / 24389
}

export function rgb(
  data: Uint8Array | Float64Array,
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

export function rowColors(
  across: number,
  bits: number,
  space: Space,
  decode?: number[],
  key?: number[],
) {
  const { channels, kind, palette, profile, gamma, matrix, lab } = space
  if (![1, 2, 4, 8, 16].includes(bits))
    unsupported(`${space.label ?? kind} with ${bits} bits per sample`)
  if (space.tint) return tintRows(across, bits, channels, decode, key, space.tint)
  const row = Math.ceil((across * channels * bits) / 8)
  const max = (1 << bits) - 1
  const shift = 16 - bits
  const table = decode ?? space.range
  const low = new Float64Array(channels),
    step = new Float64Array(channels)
  for (let i = 0; i < channels; i++) {
    low[i] = table?.[2 * i] ?? 0
    step[i] = ((table?.[2 * i + 1] ?? (kind === 'palette' ? max : 1)) - (low[i] ?? 0)) / max
  }
  const profileRgb = profile && channels === 3 ? parseRgbIccTransform(profile) : undefined
  const cmyk = channels === 4 && profile ? parseCmykIccTransform(profile) : undefined
  const gray = channels === 1 && profile ? parseGrayIccTransform(profile) : undefined
  const v = new Float64Array(4)
  return (
    data: Uint8Array | Float64Array,
    height: number,
    left: number,
    width: number,
    alpha?: Uint8Array,
    target?: Uint8Array,
  ) => {
    if (data.length < row * height) bad()
    const tint = data instanceof Float64Array
    const out = target ?? new Uint8Array(width * height * 3)
    if (!tint && !table && !key && !profile) {
      if (bits === 8 && kind === 'rgb') {
        if (width === across) out.set(data.subarray(0, out.length))
        else
          for (let y = 0; y < height; y++) {
            const start = y * row + left * 3
            out.set(data.subarray(start, start + width * 3), y * width * 3)
          }
        return out
      }
      if (bits < 8 && kind === 'gray') {
        const scale = Math.trunc(255 / max)
        let p = 0
        for (let y = 0; y < height; y++) {
          let bit = y * row * 8 + left * bits
          for (let x = 0; x < width; x++, bit += bits) {
            const g = ((Number(data[bit >>> 3]) >>> (8 - bits - (bit & 7))) & max) * scale
            out[p++] = g
            out[p++] = g
            out[p++] = g
          }
        }
        return out
      }
      if (bits === 8 && kind === 'gray') {
        let p = 0
        for (let y = 0; y < height; y++) {
          for (let i = y * row + left, end = i + width; i < end; i++) {
            const g = data[i] ?? 0
            out[p++] = g
            out[p++] = g
            out[p++] = g
          }
        }
        return out
      }
    }
    let p = 0
    for (let y = 0; y < height; y++) {
      let bit = y * row * 8 + left * channels * bits
      for (let x = 0; x < width; x++) {
        let clear = !!key
        // Tint functions already return color coordinates, including signed Lab values.
        if (tint) {
          for (let i = 0; i < channels; i++) v[i] = data[(y * width + x) * channels + i] ?? 0
        } else
          for (let i = 0; i < channels; i++) {
            const at = bit >>> 3
            const pair = ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0)
            const n = (pair >>> (shift - (bit & 7))) & max
            bit += bits
            if (key && (n < (key[2 * i] ?? 0) || n > (key[2 * i + 1] ?? 0))) clear = false
            v[i] = (low[i] ?? 0) + n * (step[i] ?? 0)
          }
        const a = v[0] ?? 0,
          b = v[1] ?? 0,
          c = v[2] ?? 0
        let packed = 0
        if (clear && alpha) alpha[p / 3] = 0
        if (clear) packed = 0xffffff
        else if (palette) {
          const j = Math.min(palette.length - 3, Math.max(0, Math.round(a)) * 3)
          packed = ((palette[j] ?? 0) << 16) | ((palette[j + 1] ?? 0) << 8) | (palette[j + 2] ?? 0)
        } else if (channels === 1) {
          const g = gamma ? byte(linearToSrgb(a ** (gamma[0] ?? 0))) : byte(a)
          packed = (gray ? (gray[g] ?? 0) : g) * 65793
        } else if (cmyk) {
          writeCmykIcc(cmyk, byte(a), byte(b), byte(c), byte(v[3] ?? 0), out, p)
          p += 3
          continue
        } else if (kind === 'cmyk') packed = ink(a, b, c, v[3] ?? 0)
        else if (lab) {
          const fy = (a + 16) / 116
          const X = unlab(fy + b / 500),
            Y = unlab(fy),
            Z = unlab(fy - c / 200)
          for (let i = 0; i < 9; i += 3) {
            const value = X * (lab[i] ?? 0) + Y * (lab[i + 1] ?? 0) + Z * (lab[i + 2] ?? 0)
            packed = (packed << 8) | byte(linearToSrgb(value))
          }
        } else if (matrix && gamma) {
          const u = a ** (gamma[0] ?? 0),
            s = b ** (gamma[1] ?? 0),
            t = c ** (gamma[2] ?? 0)
          const X = (matrix[0] ?? 0) * u + (matrix[3] ?? 0) * s + (matrix[6] ?? 0) * t,
            Y = (matrix[1] ?? 0) * u + (matrix[4] ?? 0) * s + (matrix[7] ?? 0) * t,
            Z = (matrix[2] ?? 0) * u + (matrix[5] ?? 0) * s + (matrix[8] ?? 0) * t
          packed =
            (byte(linearToSrgb(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z)) << 16) |
            (byte(linearToSrgb(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z)) << 8) |
            byte(linearToSrgb(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z))
        } else packed = (byte(a) << 16) | (byte(b) << 8) | byte(c)
        out[p++] = packed >> 16
        out[p++] = packed >> 8
        out[p++] = packed
      }
    }
    if (profileRgb) applyRgbIcc(out, profileRgb)
    return out
  }
}
