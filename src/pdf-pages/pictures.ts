import { rgb, spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import { type Figure, info, type Matrix } from '../readers/pdf/pages.ts'
import {
  compressedRgb,
  decode,
  masked,
  packedBits,
  type Scale,
  withOpacity,
} from '../readers/pdf/pixels.ts'
import { reduceRows } from '../readers/pdf/reduced.ts'
import { canReadRows, openRows } from '../readers/pdf/rows.ts'
import { bad, bound, type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
import { inverse, type Room } from './path.ts'

interface Samples {
  width: number
  height: number
  pixels: Uint8Array
  alpha: Uint8Array | undefined
}
export interface Picture extends Samples {
  back: Matrix
  smooth: boolean
  stencil: boolean
  mask?: Picture
}

// Average source cells before transforming them. A packed scan needs no
// intermediate RGB bitmap. Weight colors by opacity to avoid white fringes.
async function shrink(
  file: File,
  src: Samples,
  w: number,
  h: number,
  edges: number,
  stride = 0,
  table?: Uint8Array,
  fractional = false,
) {
  const { width, height, pixels, alpha } = src
  // Keep the last samples in the last visible cell, even when the grid
  // includes a sample on the right or bottom edge of the picture.
  const columns = edges & 1 && width % w !== 0 ? w + 1 : w
  const rows = edges & 2 && height % h !== 0 ? h + 1 : h
  const out = new Uint8Array(w * h * 3),
    matte = alpha && new Uint8Array(w * h)
  for (let j = 0, p = 0; j < h; j++) {
    if (file.budget.turns.due) await file.budget.turns.next()
    const y0 = (j * height) / rows,
      y1 = ((j + 1) * height) / rows
    const top = Math.floor(y0),
      bottom = j + 1 === h ? height : fractional ? Math.ceil(y1) : Math.floor(y1)
    for (let i = 0; i < w; i++, p++) {
      const x0 = (i * width) / columns,
        x1 = ((i + 1) * width) / columns
      const left = Math.floor(x0),
        right = i + 1 === w ? width : fractional ? Math.ceil(x1) : Math.floor(x1)
      let r = 0,
        g = 0,
        b = 0,
        sum = 0
      for (let y = top; y < bottom; y++) {
        const dy = fractional ? Math.min(y + 1, y1) - Math.max(y, y0) : 1
        for (let x = left; x < right; x++) {
          const at = y * width + x
          const a = fractional
            ? dy * (Math.min(x + 1, x1) - Math.max(x, x0))
            : alpha
              ? Number(alpha[at])
              : 1
          sum += a
          const k = table
            ? 3 * ((Number(pixels[y * stride + (x >> 3)]) >> (7 - (x & 7))) & 1)
            : at * 3
          const data = table ?? pixels
          r += a * Number(data[k])
          g += a * Number(data[k + 1])
          b += a * Number(data[k + 2])
        }
      }
      if (matte) matte[p] = Math.round(sum / ((bottom - top) * (right - left)))
      out[p * 3] = r / sum
      out[p * 3 + 1] = g / sum
      out[p * 3 + 2] = b / sum
    }
  }
  return { pixels: out, alpha: matte, width: w, height: h }
}
// The height covered by one output pixel can be the entire image. Keep
// one source row and one row of sums even in that case.
async function averageRows(
  file: File,
  fig: Figure,
  w: number,
  h: number,
  edges: number,
  room: Room,
) {
  const { width, height } = fig
  const columns = edges & 1 && width % w !== 0 ? w + 1 : w
  bound(3 * width + 24 * w <= Math.min(room.left, 4 << 20))
  const samples = await openRows(file, fig, false)
  const sums = new Float64Array(3 * w)
  const pixels = new Uint8Array(w * h * 3)
  try {
    for (let j = 0, p = 0; j < h; j++) {
      const top = Math.floor((j * height) / h),
        bottom = Math.floor(((j + 1) * height) / h)
      sums.fill(0)
      for (let y = top; y < bottom; y++) {
        if (file.budget.turns.due) await file.budget.turns.next()
        const row = await samples.read(0, y, width, 1, file.budget.turns.signal)
        for (let i = 0, k = 0; i < w; i++) {
          const end = 3 * (i + 1 === w ? width : Math.floor(((i + 1) * width) / columns))
          let r = 0,
            g = 0,
            b = 0
          while (k < end) {
            r += Number(row[k++])
            g += Number(row[k++])
            b += Number(row[k++])
          }
          sums[i * 3] = Number(sums[i * 3]) + r
          sums[i * 3 + 1] = Number(sums[i * 3 + 1]) + g
          sums[i * 3 + 2] = Number(sums[i * 3 + 2]) + b
        }
      }
      for (let i = 0, left = 0; i < w; i++) {
        const right = i + 1 === w ? width : Math.floor(((i + 1) * width) / columns)
        const count = (bottom - top) * (right - left)
        for (let c = 0; c < 3; c++) pixels[p++] = Number(sums[3 * i + c]) / count
        left = right
      }
    }
  } finally {
    await samples.close()
  }
  return pixels
}
export async function loadPicture(
  file: File,
  source: Stream,
  resources: Dict,
  matrix: Matrix,
  room: Room,
  edges: number,
  opacityGrid = false,
): Promise<Picture> {
  const fig: Figure = {
    source,
    resources,
    matrix,
    ...info(file, source),
    page: 1,
    index: 0,
    color: [],
    clip: [0, 0, 1, 1],
    mode: 0,
    unsafe: false,
  }
  const { width, height, stencil, encoding } = fig
  const [a, b, c, d] = matrix
  const across = Math.hypot(a, b),
    down = Math.hypot(c, d)
  const w = Math.min(width, Math.max(1, Math.round(across))),
    h = Math.min(height, Math.max(1, Math.round(down)))
  const back = inverse(matrix) ?? bad()
  const smooth =
    file.get(source.dict.get('Interpolate')) === true ||
    (across < 4 * w && down < 4 * h && (across > w + 1 || down > h + 1))
  const large = width * height > 24000000
  if (large)
    bound(
      width * height <= 160000000 &&
        w * h <= 24000000 &&
        width >= w * 4 &&
        height >= h * 4 &&
        fig.bits === 8 &&
        !stencil,
    )
  room.take(w * h * 4)
  if (!large) file.budget.charge(width * height)
  const reducing = w < width || h < height
  if (reducing && fig.bits === 1 && !masked(fig)) {
    const bits = await packedBits(file, fig)
    if (bits) {
      const table = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
      if (stencil) for (let i = 0; i < 6; i++) table[i] = 255 - Number(table[i])
      const small = await shrink(
        file,
        { width, height, pixels: bits.data, alpha: undefined },
        w,
        h,
        edges,
        bits.row,
        table,
      )
      return { ...small, stencil, back, smooth }
    }
  }
  const inks = encoding === 'DCTDecode' ? await spaceOf(file, source.dict, resources) : undefined
  const soft = stream(file.get(source.dict.get('SMask')))
  const value = soft ?? file.get(source.dict.get('Mask'))
  const mask = stream(value)
  if (
    mask &&
    !mask.dict.has('Matte') &&
    (reducing ||
      inks?.kind === 'cmyk' ||
      file.get(mask.dict.get('Width')) !== width ||
      file.get(mask.dict.get('Height')) !== height ||
      (file.get(mask.dict.get('Interpolate')) === true) !==
        (file.get(source.dict.get('Interpolate')) === true))
  ) {
    // The mask has its own sample grid. Reducing it to the picture's grid
    // first would lose the silhouette of a high resolution stencil.
    if (mask.dict.has('SMask') || mask.dict.has('Mask')) bad()
    const dict = new Map(source.dict)
    dict.delete('SMask')
    dict.delete('Mask')
    room.left += w * h * 4
    const base = await loadPicture(file, { ...source, dict }, resources, matrix, room, edges)
    const opacity = await loadPicture(file, mask, resources, matrix, room, edges, !!soft)
    if (!soft && !opacity.stencil)
      for (let i = 0; i < opacity.pixels.length; i++)
        opacity.pixels[i] = 255 - Number(opacity.pixels[i])
    opacity.stencil = true
    base.mask = opacity
    return base
  }
  const rows = !masked(fig) && canReadRows(file, fig)
  const ratio = Math.min(width / w, height / h)
  if (large || (ratio >= 4 && !masked(fig) && (rows || inks?.kind === 'tint') && fig.bits === 8)) {
    bound(!masked(fig))
    if (rows) {
      const pixels = await averageRows(file, fig, w, h, edges, room)
      return { pixels, width: w, height: h, alpha: undefined, stencil, back, smooth }
    }
    if (inks?.channels !== 1) bad()
    const scale = ratio >= 8 ? 8 : 4
    bound(Math.ceil(width / scale) * Math.ceil(height / scale) * 3 <= room.left)
    if (large) file.budget.charge(width * height)
    const pixels = await compressedPicture(file, fig, scale)
    const small = {
      width: Math.ceil(width / scale),
      height: Math.ceil(height / scale),
      pixels,
      alpha: undefined,
    }
    return { ...(await shrink(file, small, w, h, edges)), stencil, back, smooth }
  }
  const compressed = encoding === 'DCTDecode' || encoding === 'JPXDecode'
  if (compressed && Array.isArray(value)) {
    bound(width * height * 8 <= room.left + 4 * w * h)
    const alpha = new Uint8Array(width * height).fill(255)
    for await (const pixels of compressedRgb(file, fig, 1, undefined, undefined, {
      ranges: file.nums(value),
      alpha,
    })) {
      const src = { width, height, pixels, alpha }
      return {
        ...(reducing ? await shrink(file, src, w, h, edges) : src),
        stencil,
        back,
        smooth,
      }
    }
    bad()
  }
  let scale: Scale = ratio >= 8 ? 8 : ratio >= 4 ? 4 : ratio >= 2 ? 2 : 1
  // A mask with diagonal edges needs the fraction of each sample covered
  // by the output pixel. Rounding twice leaves steps on printed stripes.
  const fractional = opacityGrid && rows && width * height <= 2_000_000 && fig.bits === 8
  if (fractional) scale = 1
  const space =
    inks ?? (!rows && compressed ? await spaceOf(file, source.dict, resources) : undefined)
  if (!rows && (!space || ['palette', 'tint', 'cmyk'].includes(space.kind))) scale = 1
  const sw = Math.ceil(width / scale),
    sh = Math.ceil(height / scale)
  bound(sw * sh * 3 <= room.left + 4 * w * h)
  const samples =
    rows && scale > 1
      ? {
          pixels: await reduceRows(
            await openRows(file, fig, false),
            fig,
            scale,
            file.workingBytes,
            file.budget.turns.signal,
          ),
          alpha: undefined,
        }
      : masked(fig)
        ? await withOpacity(file, fig, scale)
        : await decode(file, fig, false, scale)
  const src = { ...samples, width: sw, height: sh }
  return {
    ...(sw > w || sh > h
      ? await shrink(file, src, w, h, fractional ? 0 : edges, 0, undefined, fractional)
      : src),
    stencil,
    back,
    smooth,
  }
}

async function compressedPicture(file: File, fig: Figure, scale: Scale) {
  for await (const pixels of compressedRgb(file, fig, scale)) return pixels
  return bad()
}

function mix(data: Uint8Array, at: number, dx: number, dy: number, u: number, v: number) {
  return (
    (Number(data[at]) * (1 - u) + Number(data[at + dx]) * u) * (1 - v) +
    (Number(data[at + dy]) * (1 - u) + Number(data[at + dy + dx]) * u) * v
  )
}
// Premultiply once for the bilinear sampler.
export function prepare(pic: Picture) {
  const { pixels, alpha } = pic
  if (!alpha || !pic.smooth) return
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = Math.round((Number(pixels[i]) * Number(alpha[Math.floor(i / 3)])) / 255)
}
// Replicate each sample up to floor((i + 1) * zoom). Look just inside
// the far edge of each destination pixel to choose its source cell.
export function place(pic: Picture, m: Matrix): Picture {
  let back = inverse(m) ?? bad()
  if (pic.smooth && !back[1] && !back[2]) {
    const [a, b, c, d, x, y] = back
    back = [a, b, c, d, x - Math.abs(a) * 0.5, y + Math.abs(d) * 0.5]
  }
  if (!pic.smooth && !back[1] && !back[2]) {
    const [a, b, c, d, x, y] = back
    back = [a, b, c, d, x + Math.abs(a) * 0.49999999, y - Math.abs(d) * 0.49999999]
  }
  return { ...pic, back, ...(pic.mask ? { mask: place(pic.mask, m) } : {}) }
}
export function sample(pic: Picture, x: number, y: number, paint: number) {
  const base = sampleAt(pic, x, y, paint)
  if (!pic.mask) return base
  return (base & 0xffffff) | (sampleAt(pic.mask, x, y, 0) & 0xff000000)
}
function sampleAt(pic: Picture, x: number, y: number, paint: number) {
  const { width, height, pixels, alpha, stencil, smooth, back } = pic
  const u = Math.max(0, Math.min(width - 1, (x * back[0] + y * back[2] + back[4]) * width))
  const v = Math.max(0, Math.min(height - 1, (1 - x * back[1] - y * back[3] - back[5]) * height))
  const i = Math.floor(u),
    j = Math.floor(v),
    at = j * width + i,
    k = at * 3
  if (!smooth) {
    if (stencil) return (Number(pixels[k]) << 24) | paint
    return (
      ((alpha?.[at] ?? 255) << 24) |
      (Number(pixels[k]) << 16) |
      (Number(pixels[k + 1]) << 8) |
      Number(pixels[k + 2])
    )
  }
  const dx = i === width - 1 ? 0 : 1,
    dy = j === height - 1 ? 0 : width
  const r = mix(pixels, k, 3 * dx, 3 * dy, u - i, v - j)
  if (stencil) return (Math.round(r) << 24) | paint
  const opacity = alpha ? mix(alpha, at, dx, dy, u - i, v - j) : 255
  const factor = 255 / (opacity || 1)
  return (
    (Math.round(opacity) << 24) |
    (Math.round(r * factor) << 16) |
    (Math.round(mix(pixels, k + 1, 3 * dx, 3 * dy, u - i, v - j) * factor) << 8) |
    Math.round(mix(pixels, k + 2, 3 * dx, 3 * dy, u - i, v - j) * factor)
  )
}
