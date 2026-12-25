import { unsupportedOperation } from '../errors.ts'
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
import { canReadRows, openRows, samples } from '../readers/pdf/rows.ts'
import { bad, bound, type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
import { inverse, type Room } from './path.ts'
import { cells, type Samples, shrink, shrinkBits, shrinkExactly } from './shrink.ts'

export interface Picture extends Samples {
  back: Matrix
  smooth: boolean
  stencil: boolean
  mask?: Picture
  /** What was damaged in the data or the colors. */
  damage?: string[]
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
  const columns = cells(w, width, edges & 1),
    rows = cells(h, height, 0)
  bound(3 * width + 24 * w <= Math.min(room.left, 4 << 20))
  // Plain gray samples, such as those of a mask, need one sum and no RGB copy.
  const { dict } = fig.source
  const space = await spaceOf(file, dict, fig.resources)
  const channels =
    space.kind === 'gray' && !space.profile && fig.bits === 8 && !fig.stencil && !dict.has('Decode')
      ? 1
      : 3
  const { signal } = file.budget.turns
  const plain = channels === 1 ? await samples(file, fig, true, undefined, true) : undefined
  const colors = plain ? undefined : await openRows(file, fig, false)
  const sums = new Float64Array(channels * w)
  const pixels = new Uint8Array(w * h * 3)
  try {
    for (let j = 0, p = 0; j < h; j++) {
      const top = Number(rows[j]),
        bottom = Number(rows[j + 1])
      sums.fill(0)
      for (let y = top; y < bottom; y++) {
        if (file.budget.turns.due) await file.budget.turns.next()
        const row =
          (await plain?.read(0, y, width, 1, undefined, signal)) ??
          (await colors?.read(0, y, width, 1, signal)) ??
          bad()
        addRow(row, columns, sums, channels)
      }
      for (let i = 0; i < w; i++) {
        const count = (bottom - top) * (Number(columns[i + 1]) - Number(columns[i]))
        for (let c = 0; c < 3; c++)
          pixels[p++] = Number(sums[channels * i + (channels === 1 ? 0 : c)]) / count
      }
    }
  } finally {
    await plain?.close()
    await colors?.close()
  }
  return pixels
}
function addRow(row: Uint8Array, columns: Int32Array, sums: Float64Array, channels: number) {
  for (let i = 0, k = 0; i + 1 < columns.length; i++) {
    const end = channels * Number(columns[i + 1])
    let r = 0,
      g = 0,
      b = 0
    if (channels === 1) {
      while (k < end) r += Number(row[k++])
      sums[i] = Number(sums[i]) + r
      continue
    }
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
  const reducing = w < width || h < height
  const scan = reducing && fig.bits === 1 && !masked(fig)
  const large = width * height > 24_000_000
  // A reduction by four reads a large picture in rows. A scan has only one bit for each pixel.
  if (
    large &&
    (width * height > 160_000_000 ||
      w * h > 24_000_000 ||
      (!scan && (width < w * 4 || height < h * 4 || fig.bits !== 8 || stencil)))
  )
    throw unsupportedOperation(
      `It has ${width} x ${height} pixels. Draw the page at a smaller width, or take the picture as a figure.`,
    )
  room.take(w * h * 4)
  if (scan) file.budget.charge(Math.ceil((width * height) / 8))
  else if (!large) file.budget.charge(width * height)
  if (scan) {
    const bits = await packedBits(file, fig)
    if (bits) {
      const table = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
      if (stencil) for (let i = 0; i < 6; i++) table[i] = 255 - Number(table[i])
      const small = await shrinkBits(file, { width, height, ...bits }, table, w, h, edges)
      return { ...small, stencil, back, smooth }
    }
    file.budget.charge(width * height)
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
    // Only a JPEG can be reduced while it is read.
    if (!inks)
      throw unsupportedOperation(
        `It has ${width} x ${height} pixels and is no JPEG, so it cannot be reduced while it is read.`,
      )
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
  const pixels =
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
  const src = { ...pixels, width: sw, height: sh }
  return {
    ...(sw > w || sh > h
      ? fractional
        ? await shrinkExactly(file, src, w, h)
        : await shrink(file, src, w, h, edges)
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
