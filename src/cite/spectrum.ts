import type { RatioPlace } from '../analysis/measurements/places.ts'
import type { PeakRatioRequest } from '../analysis/measurements/request.ts'
import { draw, labels } from '../blocks/shared/label.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { encodeShown } from '../view/encode-shown.ts'
import { fits, modelSize, tokensOf } from '../view/model-sizes.ts'
import type { CitedPicture, PictureOptions } from './types.ts'

const width = 784,
  height = 392
const ink = 0x172747
const bands = [
  ['peakA', 'Peak A', 0x08669d, 0xbfe6fa],
  ['backgroundA', 'Background A', 0x267668, 0xc3f1dc],
  ['peakB', 'Peak B', 0xae4010, 0xffd6ad],
  ['backgroundB', 'Background B', 0x764298, 0xead4fc],
] as const
const short = (n: number) => String(Number(n.toPrecision(5)))

export function plotter(
  centers: readonly number[],
  request: PeakRatioRequest,
  platform: FormatPlatform,
  options: PictureOptions,
) {
  const size = modelSize(options)
  if (!fits(width, height, size))
    throw invalidInput('Allow a 784 x 392 plot or set spectra to false.')
  const label = labels()
  let low = Infinity,
    high = -Infinity
  for (const v of centers) {
    low = Math.min(low, v)
    high = Math.max(high, v)
  }
  const across = (v: number) =>
    80 + Math.round(678 * (high === low ? 0.5 : (v - low) / (high - low)))
  const unit = request.unit === 'cm⁻¹' ? '1/cm' : request.unit
  return async ({ x, y, ratio }: RatioPlace, counts: Float64Array): Promise<CitedPicture> => {
    const data = new Uint8Array(width * height * 3).fill(255)
    const tile = { x: 0, y: 0, width, height, channels: 3, stride: 3 * width, data }
    const text = (s: string, left: number, top: number, space: number, color = ink, font = 14) =>
      label(s, space, 29, font).paint(tile, left, top, color)
    text(`Column ${x}   Row ${y}      A / B = ${short(ratio ?? 0)}`, 18, 6, 620, ink, 17)
    text(request.unit === 'nm' ? 'Sample' : 'Counts', 674, 6, 98)
    let bottom = Infinity,
      top = -Infinity
    for (const value of counts)
      if (Number.isFinite(value)) {
        bottom = Math.min(bottom, value)
        top = Math.max(top, value)
      }
    if (bottom === top) {
      bottom--
      top++
    }
    for (let i = 0; i < bands.length; i++) {
      const band = bands[i]
      if (!band) continue
      const [key, name, color, fill] = band
      const { from, to } = request[key]
      const left = across(Math.max(low, from)),
        span = Math.max(3, across(Math.min(high, to)) - left + 1)
      draw(tile, { x: left, y: 98, width: span, height: 226 }, fill)
      draw(tile, { x: left, y: 82 + i * 4, width: span, height: 4 }, color)
      text(name, 18 + 192 * i, 37, 180, color)
      text(
        from === to ? short(from) : `${short(from)} to ${short(to)}`,
        18 + 192 * i,
        58,
        180,
        color,
        13,
      )
    }
    for (let i = 0; i <= 4; i++) {
      const row = 98 + Math.round((225 * i) / 4)
      text(short(top - ((top - bottom) * i) / 4), 6, row - 10, 68, ink, 12)
      draw(tile, { x: 80, y: row, width: 679, height: 1 }, 0xabbaca)
      text(short(low + ((high - low) * i) / 4), 48 + Math.round((678 * i) / 4), 332, 58, ink, 12)
    }
    text(`${request.spectralAxis} (${unit})`, 338, 360, 260)
    let px = 0,
      py = 0,
      connected = false
    for (let i = 0; i < counts.length; i++) {
      const v = counts[i] ?? Number.NaN
      if (!Number.isFinite(v)) {
        connected = false
        continue
      }
      const u = across(centers[i] ?? low),
        w = 98 + Math.round((225 * (top - v)) / (top - bottom))
      if (!connected) {
        px = u
        py = w
      }
      const steps = Math.max(1, Math.abs(u - px), Math.abs(w - py))
      for (let j = 0; j <= steps; j++) {
        const a = Math.round(px + ((u - px) * j) / steps),
          b = Math.round(py + ((w - py) * j) / steps)
        let at = 3 * (b * width + a)
        for (let r = 0; r < 2; r++, at += width * 3) {
          data[at] = data[at + 3] = 23
          data[at + 1] = data[at + 4] = 39
          data[at + 2] = data[at + 5] = 71
        }
      }
      px = u
      py = w
      connected = true
    }
    const image = await encodeShown(
      { data, format: 'rgb8', channels: 3 },
      tile,
      platform,
      options.format ?? 'png',
    )
    return {
      ...image,
      width,
      height,
      tokens: tokensOf(width, height, size),
      shows: 'Spectrum with both peaks and backgrounds. Gaps are missing samples.',
      place: { x: 80, y: 98, width: 679, height: 226 },
      position: [{ x: String(x), y: String(y) }],
      toFile: () => ({ x, y }),
      fromFile: (a, b) => (a === x && b === y ? { x: 419, y: 210 } : undefined),
    }
  }
}
