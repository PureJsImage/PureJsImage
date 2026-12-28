import type { Area } from '../engine/types.ts'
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
import { canReadRows, openRows, samples } from '../readers/pdf/rows.ts'
import { bad, bound, type Dict, type Stream, stream } from '../readers/pdf/syntax.ts'
import { inTurns } from '../turns.ts'
import { inverse, type Room } from './path.ts'
import { backward, grid, needed, type Placement } from './placement.ts'
import { type Grid, type Samples, Shrinker, shrink, shrinkBits } from './shrink.ts'

export interface Picture extends Samples {
  /** The place among the samples, in columns and rows, for a place on the page. */
  back: Matrix
  /** Where the first cell begins, in pixels from the edge. Only for sides that got smaller. */
  first: readonly [columns: number | undefined, rows: number | undefined]
  smooth: boolean
  stencil: boolean
  /** The cells that are in memory, when the drawn part needs only some of them. */
  part?: Area
  mask?: Picture
  /** What was damaged in the data or the colors. */
  damage?: string[]
}
/** The cells of a smaller picture. A side that does not get smaller has none. */
export interface Fit {
  columns(size: number): Grid | undefined
  rows(size: number): Grid | undefined
  /** The sides of the picture on the page, in pixels. */
  across: number
  down: number
  /** The picture is not parallel to the page. */
  tilted: boolean
  /** The cells that the drawn part needs of a picture with this many samples. */
  part?(width: number, height: number): Area
}

/** A letter of a scanned font can occur a thousand times, so its place is rounded to 1/8 pixel. */
export function fitTo({ columns, rows }: Placement, letter: boolean): Fit {
  const step = letter ? 1 / 8 : 0
  return {
    columns: (size) => grid(columns, size, step),
    rows: (size) => grid(rows, size, step),
    across: Math.abs(columns.length),
    down: Math.abs(rows.length),
    tilted: false,
  }
}
/** The cells of a picture that a region of the page needs. `first` comes from its cells. */
function partOf(
  { turned, columns, rows }: Placement,
  { x, y, width, height }: Area,
  [w, h]: readonly [number, number],
  first: Picture['first'],
  spare: number,
): Area {
  const across = [x, x + width] as const,
    down = [y, y + height] as const
  const c = needed(columns, w, first[0], turned ? down : across, spare),
    r = needed(rows, h, first[1], turned ? across : down, spare)
  return { x: c.from, y: r.from, width: c.to - c.from, height: r.to - r.from }
}
/** Room for a second place of a picture that is a few pixels away. */
const spareCells = 8
/** The same for a region of the page that shows a part of the picture. */
export function fitPart(spot: Placement, region: Area): Fit {
  const fit = fitTo(spot, false)
  return {
    ...fit,
    part(width, height) {
      const columns = fit.columns(width),
        rows = fit.rows(height)
      const size = [columns?.count ?? width, rows?.count ?? height] as const
      return partOf(spot, region, size, firsts(columns, rows), spareCells)
    },
  }
}
/** Whether the cells in memory are enough for a place of the picture. */
export function covers(pic: Picture, spot: Placement, region: Area): boolean {
  const { part, width, height, first, mask } = pic
  if (mask && !covers(mask, spot, region)) return false
  if (!part) return true
  const { x, y, width: w, height: h } = partOf(spot, region, [width, height], first, 0)
  return x >= part.x && y >= part.y && x + w <= part.x + part.width && y + h <= part.y + part.height
}
/** Cells of about `1 / density` pixel that begin at the edge of the picture itself. */
export function fitOwn([a, b, c, d]: Matrix, density: number, tilted: boolean): Fit {
  const own = (length: number) => (size: number) => {
    const count = Math.max(1, Math.round(length * density))
    return count < size ? { count, start: 0, step: size / count } : undefined
  }
  const across = Math.hypot(a, b),
    down = Math.hypot(c, d)
  return { columns: own(across), rows: own(down), across, down, tilted }
}
const firsts = (columns: Grid | undefined, rows: Grid | undefined) =>
  [columns && columns.start / columns.step, rows && rows.start / rows.step] as const
const whole = (count: number): Grid => ({ count, start: 0, step: 1 })

/** Read a picture in rows and keep only a few of them, even if the picture is large. */
async function shrinkRows(file: File, fig: Figure, columns: Grid, rows: Grid, room: Room) {
  const { width, height } = fig
  bound(3 * width + 48 * columns.count <= Math.min(room.left, 4 << 20))
  // Plain gray samples, such as those of a mask, need one sum and no RGB copy.
  const { dict } = fig.source
  const space = await spaceOf(file, dict, fig.resources)
  const channels =
    space.kind === 'gray' && !space.profile && fig.bits === 8 && !fig.stencil && !dict.has('Decode')
      ? 1
      : 3
  const { turns } = file.budget
  const plain = channels === 1 ? await samples(file, fig, true, undefined, true) : undefined
  const colors = plain ? undefined : await openRows(file, fig, false)
  const small = new Shrinker(columns, rows, width, height, channels)
  const most = Math.max(1, Math.min(32, Math.floor((256 << 10) / (3 * width))))
  try {
    for (let y = 0; y < height; y += most) {
      if (turns.due) await turns.next()
      const count = Math.min(most, height - y)
      const band =
        (await plain?.read(0, y, width, count, undefined, turns.signal)) ??
        (await colors?.read(0, y, width, count, turns.signal)) ??
        bad()
      small.add(band, count, width)
    }
  } finally {
    await plain?.close()
    await colors?.close()
  }
  return small.pixels
}

/**
 * The same cells in a picture that the decoder made smaller. Each sample of a smaller JPEG is the
 * mean of a square. Those of JPEG 2000 lie on the first sample of each square.
 */
const scaled = ({ start, step, ...cells }: Grid, scale: Scale, jpx: boolean): Grid => ({
  ...cells,
  start: start / scale + (jpx ? (1 - 1 / scale) / 2 : 0),
  step: step / scale,
})
/** The same for JPEG and JPEG 2000. The decoder can give a picture 2, 4 or 8 times smaller. */
async function shrinkCompressed(
  file: File,
  fig: Figure,
  columns: Grid,
  rows: Grid,
  scale: Scale,
  room: Room,
) {
  const width = Math.ceil(fig.width / scale)
  bound(3 * width * 32 + 48 * columns.count <= room.left)
  const jpx = fig.encoding === 'JPXDecode'
  const size = (n: number) => (jpx ? Math.ceil(n / scale) : n / scale)
  const small = new Shrinker(
    scaled(columns, scale, jpx),
    scaled(rows, scale, jpx),
    size(fig.width),
    size(fig.height),
    3,
  )
  for await (const band of compressedRgb(file, fig, scale, undefined, 32))
    small.add(band, band.length / (3 * width), width)
  return small.pixels
}

/** Some samples of a JPEG or JPEG 2000. All of its rows are read, so damage shows as usual. */
async function cropCompressed(file: File, fig: Figure, { x, y, width, height }: Area) {
  const pixels = new Uint8Array(3 * width * height)
  const row = 3 * fig.width
  let at = -y
  for await (const band of compressedRgb(file, fig, 1, undefined, 32))
    for (let p = 0; p < band.length; p += row, at++)
      if (at >= 0 && at < height)
        pixels.set(band.subarray(p + 3 * x, p + 3 * (x + width)), 3 * width * at)
  return pixels
}

/**
 * The same with a mask of one bit for each sample, as scans with a layer of text have. The result is
 * undefined for another mask. A hidden sample is white, as in `withOpacity`.
 */
async function cropMasked(file: File, fig: Figure, mask: Stream, soft: boolean, part: Area) {
  const spec = { ...fig, ...info(file, mask), source: mask }
  if (spec.bits !== 1 || mask.dict.has('Matte') || masked({ ...spec, stencil: false })) return
  // This limit is that of the whole picture, too.
  bound(7 * fig.width * fig.height <= file.workingBytes)
  const pixels = await cropCompressed(file, fig, part)
  const bits = await packedBits(file, spec)
  if (!bits || bits.known !== undefined) return
  const levels = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
  const { x, y, width, height } = part
  const alpha = new Uint8Array(width * height)
  for (let j = 0, at = 0; j < height; j++)
    for (let i = x; i < x + width; i++, at++) {
      const set = Number(bits.data[(y + j) * bits.row + (i >> 3)]) & (128 >> (i & 7))
      const value = Number(levels[set ? 3 : 0])
      const seen = soft ? value : 255 - value
      alpha[at] = seen
      if (!seen) pixels.fill(255, 3 * at, 3 * at + 3)
    }
  return { pixels, alpha }
}

export async function loadPicture(
  file: File,
  source: Stream,
  resources: Dict,
  fit: Fit,
  room: Room,
): Promise<Picture> {
  const fig: Figure = {
    source,
    resources,
    matrix: [1, 0, 0, 1, 0, 0],
    ...info(file, source),
    page: 1,
    index: 0,
    color: [],
    clip: [0, 0, 1, 1],
    mode: 0,
    unsafe: false,
  }
  const { width, height, stencil, encoding } = fig
  const smaller = [fit.columns(width), fit.rows(height)] as const
  const [allColumns = whole(width), allRows = whole(height)] = smaller
  const w = allColumns.count,
    h = allRows.count
  // Only these cells are made. The sizes and limits are those of the whole picture.
  const part = fit.part?.(width, height)
  const columns = part ? { ...allColumns, skip: part.x, count: part.width } : allColumns
  const rows = part ? { ...allRows, skip: part.y, count: part.height } : allRows
  const reducing = !!smaller[0] || !!smaller[1]
  const kind = {
    stencil,
    smooth: file.get(source.dict.get('Interpolate')) === true,
    back: [1, 0, 0, 1, 0, 0] as const,
    first: firsts(...smaller),
  }
  const made = { width: w, height: h, ...(part && { part }) }
  const scan = reducing && fig.bits === 1 && !masked(fig)
  const large = width * height > 24_000_000
  const ratio = Math.min(columns.step, rows.step)
  // A reduction by four reads a large picture in rows. A scan has only one bit for each pixel.
  if (
    large &&
    (width * height > 160_000_000 ||
      w * h > 24_000_000 ||
      (!scan && (ratio < 4 || fig.bits !== 8 || stencil)))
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
      const steps = shrinkBits({ width, height, ...bits }, table, columns, rows)
      return { ...(await inTurns(steps, file.budget.turns)), ...kind, ...made }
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
    const base = await loadPicture(file, { ...source, dict }, resources, fit, room)
    const opacity = await loadPicture(file, mask, resources, fit, room)
    if (!soft && !opacity.stencil)
      for (let i = 0; i < opacity.pixels.length; i++)
        opacity.pixels[i] = 255 - Number(opacity.pixels[i])
    opacity.stencil = true
    base.mask = opacity
    return base
  }
  const small = { ...made, alpha: undefined, ...kind }
  const streamed = !masked(fig) && canReadRows(file, fig)
  if (large && masked(fig)) bound(false)
  if (reducing && streamed)
    return { ...small, pixels: await shrinkRows(file, fig, columns, rows, room) }
  // Only a JPEG can be reduced while it is read.
  if (large && !inks)
    throw unsupportedOperation(
      `It has ${width} x ${height} pixels and is no JPEG, so it cannot be reduced while it is read.`,
    )
  const compressed = encoding === 'DCTDecode' || encoding === 'JPXDecode'
  if (compressed && Array.isArray(value)) {
    bound(width * height * 8 <= room.left + 4 * w * h)
    const alpha = new Uint8Array(width * height).fill(255)
    for await (const pixels of compressedRgb(file, fig, 1, undefined, undefined, {
      ranges: file.nums(value),
      alpha,
    })) {
      const src = { width, height, pixels, alpha }
      return { ...(reducing ? shrink(src, allColumns, allRows) : src), ...kind }
    }
    bad()
  }
  let scale: Scale = 1
  if (compressed) {
    const { kind } = inks ?? (await spaceOf(file, source.dict, resources))
    // The mean of inks is not the mean of their colors. In large steps it is close enough.
    const mixes = kind !== 'palette' && kind !== 'tint' && kind !== 'cmyk'
    const tint = kind === 'tint' && ratio >= 4 && inks && fig.bits === 8 && !masked(fig)
    // A cell of exactly one smaller sample would mix two of them if it begins within one.
    const spare = ratio / 1.02
    if (mixes || tint || large) scale = spare >= 8 ? 8 : spare >= 4 ? 4 : spare >= 2 ? 2 : 1
  }
  if (large) file.budget.charge(width * height)
  if (compressed && reducing && !masked(fig))
    return { ...small, pixels: await shrinkCompressed(file, fig, columns, rows, scale, room) }
  if (part && compressed && !reducing) {
    const seen = mask
      ? await cropMasked(file, fig, mask, !!soft, part)
      : { pixels: await cropCompressed(file, fig, part) }
    if (seen) return { ...small, ...seen }
  }
  const sw = Math.ceil(width / scale),
    sh = Math.ceil(height / scale)
  bound(sw * sh * 3 <= room.left + 4 * w * h)
  const found = masked(fig)
    ? await withOpacity(file, fig, scale)
    : await decode(file, fig, false, scale)
  const src = { ...found, width: sw, height: sh }
  if (!reducing) return { ...src, ...kind }
  const jpx = encoding === 'JPXDecode'
  return { ...shrink(src, scaled(allColumns, scale, jpx), scaled(allRows, scale, jpx)), ...kind }
}

/** The picture `master` with the cells of another place. */
export function refit(master: Picture, fit: Fit): Picture {
  const { width, height, mask } = master
  const columns = fit.columns(width),
    rows = fit.rows(height)
  return {
    ...master,
    ...(columns || rows
      ? shrink(master, columns ?? whole(width), rows ?? whole(height))
      : { pixels: master.alpha ? master.pixels.slice() : master.pixels }),
    first: firsts(columns, rows),
    ...(mask && { mask: refit(mask, fit) }),
  }
}

/** Choose between blocks and smooth steps for a picture that is not smaller than its samples. */
export function finish(pic: Picture, fit: Fit) {
  const { pixels, alpha, width, height, mask } = pic
  const [columns, rows] = pic.first
  const { across, down, tilted } = fit
  pic.smooth ||=
    (columns !== undefined || across < 4 * width) &&
    (rows !== undefined || down < 4 * height) &&
    (tilted ? across > width + 1 || down > height + 1 : columns === undefined || rows === undefined)
  if (mask) finish(mask, fit)
  // Premultiply once for the bilinear sampler.
  if (!alpha || !pic.smooth) return
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = Math.round((Number(pixels[i]) * Number(alpha[Math.floor(i / 3)])) / 255)
}

export function place(pic: Picture, m: Matrix, spot: Placement | undefined): Picture {
  const { width, height, first, mask } = pic
  let back: Matrix
  if (spot) {
    const u = backward(spot.columns, width, first[0]),
      v = backward(spot.rows, height, first[1])
    back = spot.turned ? [0, v.k, u.k, 0, u.o, v.o] : [u.k, 0, 0, v.k, u.o, v.o]
  } else {
    // The rows of a picture run down, and its unit square runs up.
    const [a, b, c, d, e, f] = inverse(m) ?? bad()
    back = [a * width, -b * height, c * width, -d * height, e * width, (1 - f) * height]
  }
  return { ...pic, back, ...(mask && { mask: place(mask, m, spot) }) }
}
