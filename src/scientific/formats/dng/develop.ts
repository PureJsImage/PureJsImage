import { type AbortOptions, throwIfAborted } from '../../../abort.ts'
import type { ImageDecoder } from '../../../codec.ts'
import { linearToSrgb } from '../../../codecs/icc.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../../errors.ts'
import { Turns } from '../../../turns.ts'
import { exposure, meterStep } from './brightness.ts'
import { camera } from './color.ts'
import { type Dng, numbers, one } from './header.ts'
import { correct, correctShading, type Opcodes, opcodes } from './opcodes.ts'
import { bands } from './rows.ts'

function reflect(i: number, n: number) {
  if (n === 1) return 0
  return i < 0 ? -i : i >= n ? 2 * n - 2 - i : i
}
function at(rows: Float32Array[], y: number) {
  const line = rows[y % rows.length]
  if (!line) throw invalidInput('Missing DNG row.')
  return line
}

// Malvar, He and Cutler's 5 by 5 filters. Use same-color second differences
// to correct the interpolated green and the two color differences.
export function demosaic(
  rows: Float32Array[],
  y: number,
  h: number,
  pattern: readonly number[],
  out: Float32Array,
) {
  const a = at(rows, reflect(y - 2, h)),
    b = at(rows, reflect(y - 1, h)),
    m = at(rows, y),
    d = at(rows, reflect(y + 1, h)),
    e = at(rows, reflect(y + 2, h))
  const w = m.length
  for (let x = 0, i = 0; x < w; x++, i += 3) {
    const l = x === 0 ? 1 : x - 1,
      r = x === w - 1 ? w - 2 : x + 1
    const v = m[x] ?? 0
    const horizontal = (m[l] ?? 0) + (m[r] ?? 0),
      vertical = (b[x] ?? 0) + (d[x] ?? 0)
    const h2 = (m[reflect(x - 2, w)] ?? 0) + (m[reflect(x + 2, w)] ?? 0),
      v2 = (a[x] ?? 0) + (e[x] ?? 0)
    const corners = (b[l] ?? 0) + (b[r] ?? 0) + (d[l] ?? 0) + (d[r] ?? 0)
    const phase = (y & 1) * 2 + (x & 1),
      color = pattern[phase] ?? 0
    out[i + color] = v
    if (color === 1) {
      const across = pattern[phase ^ 1] ?? 0
      out[i + across] = (5 * v + 4 * horizontal - h2 - corners + 0.5 * v2) / 8
      out[i + 2 - across] = (5 * v + 4 * vertical - v2 - corners + 0.5 * h2) / 8
    } else {
      out[i + 1] = (4 * v + 2 * (horizontal + vertical) - h2 - v2) / 8
      out[i + 2 - color] = (6 * v + 2 * corners - 1.5 * (h2 + v2)) / 8
    }
  }
}

async function setup(d: Dng, warnings: string[]) {
  const { raw, info, channels: C } = d
  const mosaic = raw.photometric === 32803
  const width = d.right - d.left,
    height = d.bottom - d.top
  if (
    mosaic &&
    (width < 3 ||
      height < 3 ||
      info.cfaRepeat.join() !== '2,2' ||
      !['0,1,1,2', '2,1,1,0', '1,0,2,1', '1,2,0,1'].includes(info.cfa.join()) ||
      (await one(raw, 50711, 1)) !== 1 ||
      (await numbers(raw, 50710, [0, 1, 2])).join() !== '0,1,2')
  )
    throw unsupportedOperation(
      'DNG development needs a rectangular RGB Bayer pattern. Read the sensor values instead.',
    )
  const [ny = 0, nx = 0] = info.blackRepeat
  const black = info.blackLevel,
    white = info.whiteLevel
  const dx = await numbers(raw, 50715, [], width),
    dy = await numbers(raw, 50716, [], height)
  const table = await numbers(raw, 50712, [], 65536)
  if (
    !Number.isInteger(nx) ||
    !Number.isInteger(ny) ||
    nx < 1 ||
    ny < 1 ||
    black.length !== nx * ny * C ||
    ![1, C].includes(white.length) ||
    (dx.length && dx.length !== width) ||
    (dy.length && dy.length !== height) ||
    (table.length && d.float)
  )
    throw invalidInput('Invalid DNG black, white or linearization table.')
  const maxima = new Float64Array(C)
  for (let c = 0; c < C; c++) {
    let max = -Infinity
    for (let i = c; i < black.length; i += C) max = Math.max(max, black[i] ?? 0)
    for (const delta of [dx, dy]) {
      let peak = -Infinity
      for (const v of delta) peak = Math.max(peak, v)
      if (delta.length) max += peak
    }
    const range = (white[c] ?? white[0] ?? 0) - max
    if (!(range > 0)) throw invalidInput('DNG white must exceed black.')
    maxima[c] = 1 / range
  }
  const { matrix, neutral } = await camera(d, warnings)
  const ops = await opcodes(d, warnings)
  return { d, matrix, neutral, ops, width, height, mosaic, black, nx, ny, dx, dy, table, maxima }
}
type Settings = Awaited<ReturnType<typeof setup>>

function repair(ring: Float32Array[], y: number, h: number, C: number, step: number) {
  const row = at(ring, y)
  for (let x = 0; x < row.length; x++) {
    if (!Number.isNaN(row[x])) continue
    let sum = 0,
      n = 0
    for (let j = Math.max(0, y - step); j <= Math.min(h - 1, y + step); j++) {
      if ((j - y) % step) continue
      const other = at(ring, j)
      for (let i = x - step * C; i <= x + step * C; i += step * C) {
        const v = other[i]
        if (v !== undefined && Number.isFinite(v)) {
          sum += v
          n++
        }
      }
    }
    if (!n) throw invalidInput('No valid neighbor for a bad DNG pixel.')
    row[x] = sum / n
  }
}

async function* calibrated(s: Settings, options: AbortOptions) {
  const { d, width, height, ops, black, dx, dy, nx, ny, maxima, table, mosaic } = s
  const C = d.channels
  const lineSamples = width * C
  const fix = ops.bad !== undefined || ops.points.size > 0
  // Repair needs neighbors on both sides. Keep them at the same gain until
  // the last repair that reads them, then apply gain maps and polynomials.
  const step = mosaic ? 2 : 1
  const lag = fix ? 2 * step : 0
  const ring = Array.from({ length: 5 + lag }, () => new Float32Array(lineSamples))
  const region = { ...options, x: d.left, y: d.top, width, height }
  const turns = new Turns(options.signal)
  for await (const band of bands(d, region)) {
    let k = 0
    for (let j = 0; j < band.height; j++) {
      if (turns.due) await turns.next()
      const y = band.y + j - d.top
      const line = at(ring, y)
      const base = (y % ny) * nx * C
      const delta = dy[y] ?? 0
      for (let i = 0, x = 0; x < width; x++) {
        const level = delta + (dx[x] ?? 0)
        const pos = base + (x % nx) * C
        const bad = fix && ops.points.has((y + d.top) * d.width + x + d.left)
        for (let c = 0; c < C; c++) {
          const sample = band.out[k++] ?? 0
          const v = table.length ? (table[Math.min(sample, table.length - 1)] ?? 0) : sample
          line[i++] =
            bad || sample === ops.bad
              ? NaN
              : Math.min(1, Math.max(0, (v - level - (black[pos + c] ?? 0)) * (maxima[c] ?? 1)))
        }
      }
      if (fix && y >= step) repair(ring, y - step, height, C, step)
      if (y < lag) continue
      correct(at(ring, y - lag), y - lag, d, ops)
      yield ring
    }
  }
  if (fix)
    for (let y = Math.max(0, height - step); y < height; y++) repair(ring, y, height, C, step)
  for (let y = Math.max(0, height - lag); y < height; y++) {
    correct(at(ring, y), y, d, ops)
    yield ring
  }
}

function geometry(lens: Opcodes['warp'], width: number, height: number) {
  if (!lens) return
  const { a, b, c, e, p, q } = lens
  const cx = lens.x * width,
    cy = lens.y * height
  const radius = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy))
  // Bound radial displacement over squared radii in [0,1] with a derivative bound.
  let bound = 0
  for (let i = 0; i <= 256; i++) {
    const t = i / 256
    bound = Math.max(bound, Math.abs(a - 1 + t * (b + t * (c + t * e))))
  }
  bound += (Math.abs(b) + 2 * Math.abs(c) + 3 * Math.abs(e)) / 512 + 3 * (Math.abs(p) + Math.abs(q))
  const lag = Math.min(height - 1, Math.ceil(radius * bound) + 1)
  if ((2 * lag + 1) * width * 12 > 24 * 1024 * 1024)
    throw limitExceeded('DNG lens correction exceeds 24 MiB. Export a corrected preview.')
  return { ...lens, cx, cy, radius, lag }
}

function resample(
  rows: Float32Array[],
  out: Float32Array,
  y: number,
  s: Settings,
  lens: NonNullable<ReturnType<typeof geometry>>,
) {
  const { a, b, c, e, p, q, cx, cy, radius } = lens
  const v = (y + 0.5 - cy) / radius
  for (let x = 0; x < s.width; x++) {
    const u = (x + 0.5 - cx) / radius,
      t = u * u + v * v
    const k = a + t * (b + t * (c + t * e))
    const X = Math.min(
      s.width - 1,
      Math.max(0, cx - 0.5 + radius * (u * k + 2 * p * u * v + q * (t + 2 * u * u))),
    )
    const Y = Math.min(
      s.height - 1,
      Math.max(0, cy - 0.5 + radius * (v * k + 2 * q * u * v + p * (t + 2 * v * v))),
    )
    const j = Math.floor(Y),
      fy = Y - j,
      i = Math.floor(X),
      fx = X - i
    const lo = at(rows, j),
      hi = at(rows, Math.min(s.height - 1, j + 1))
    for (let ch = 0; ch < 3; ch++) {
      const left = i * 3 + ch,
        right = left + (i + 1 < s.width ? 3 : 0)
      out[x * 3 + ch] =
        ((lo[left] ?? 0) * (1 - fx) + (lo[right] ?? 0) * fx) * (1 - fy) +
        ((hi[left] ?? 0) * (1 - fx) + (hi[right] ?? 0) * fx) * fy
    }
  }
}
async function* rgb(s: Settings, options: AbortOptions, step: number) {
  const { width, height, mosaic, d } = s
  const lens = step === 1 ? geometry(s.ops.warp, width, height) : undefined
  const lag = lens?.lag ?? 0
  const rows = Array.from({ length: 2 * lag + 1 }, () => new Float32Array(width * 3))
  const warped = new Float32Array(width * 3)
  const input = calibrated(s, options)
  let ring: Float32Array[] = []
  const delay = mosaic ? 2 : 0
  try {
    for (let y = -delay; y < height + lag; y++) {
      if (y + delay < height) {
        const r = await input.next()
        if (r.done) throw invalidInput('Missing DNG samples.')
        ring = r.value
      }
      if (y < 0 || (step > 1 && (y + d.top - d.info.crop.y) % step)) continue
      if (y < height) {
        const out = at(rows, y)
        if (mosaic) demosaic(ring, y, height, d.info.cfa, out)
        else if (d.channels === 3) out.set(at(ring, y))
        else {
          const mono = at(ring, y)
          for (let x = 0; x < width; x++)
            out[x * 3] = out[x * 3 + 1] = out[x * 3 + 2] = mono[x] ?? 0
        }
        if (s.ops.shading?.beforeWarp) correctShading(out, y, s.ops.shading)
      }
      if (y >= lag) {
        if (lens) resample(rows, warped, y - lag, s, lens)
        const line = lens ? warped : at(rows, y)
        if (s.ops.shading && !s.ops.shading.beforeWarp) correctShading(line, y - lag, s.ops.shading)
        yield line
      }
    }
  } finally {
    await input.return()
  }
}

const curve = Uint8Array.from({ length: 65536 }, (_, i) =>
  Math.round(255 * linearToSrgb(i / 65535)),
)
function tone(v: number) {
  return v >= 1 ? 255 : v > 0 ? (curve[Math.round(v * 65535)] ?? 0) : 0
}

export async function* develop(d: Dng, options: AbortOptions, guide?: () => Promise<ImageDecoder>) {
  const s = await setup(d, [])
  if (guide) {
    const { width, height } = d.info.crop
    const gain = await exposure(
      guide,
      width,
      height,
      render(s, options, meterStep(height)),
      options,
    )
    for (let i = 0; i < s.matrix.length; i++) s.matrix[i] = (s.matrix[i] ?? 0) * gain
  }
  yield* render(s, options, 1)
}
async function* render(s: Settings, options: AbortOptions, step: number) {
  const { d } = s
  const { crop } = d.info
  const { width, height } = crop
  const [a = 0, b = 0, c = 0, e = 0, f = 0, g = 0, h = 0, i = 0, j = 0] = s.matrix
  // Clip at camera white before mixing channels. Otherwise saturated lights turn magenta.
  const [red = 1, green = 1, blue = 1] = s.neutral
  let y = Math.ceil((d.top - crop.y) / step) * step
  for await (const line of rgb(s, options, step)) {
    throwIfAborted(options.signal)
    if (y >= 0 && y < height) {
      const data = new Uint8Array(width * 3)
      for (let x = (crop.x - d.left) * 3, k = 0; k < data.length; x += 3, k += 3) {
        const r = Math.min(red, line[x] ?? 0),
          v = Math.min(green, line[x + 1] ?? 0),
          z = Math.min(blue, line[x + 2] ?? 0)
        data[k] = tone(a * r + b * v + c * z)
        data[k + 1] = tone(e * r + f * v + g * z)
        data[k + 2] = tone(h * r + i * v + j * z)
      }
      yield { x: 0, y, width, height: 1, stride: data.length, format: 'rgb8' as const, data }
    }
    y += step
  }
}
export async function developmentNote(d: Dng) {
  const warnings: string[] = []
  await setup(d, warnings)
  if (d.root.getTagInfo?.(50940)) warnings.push('Skipped the profile tone curve.')
  if (d.root.getTagInfo?.(50982)) warnings.push('Skipped the profile look table.')
  if (d.root.getTagInfo?.(50938)) warnings.push('Skipped the profile hue and saturation map.')
  if (d.root.getTagInfo?.(52525)) warnings.push('Skipped the profile gain table.')
  return [
    'Developed DNG raw samples with baseline exposure. Clipped to sRGB. Camera tone and local edits can differ.',
    ...warnings,
  ].join(' ')
}
