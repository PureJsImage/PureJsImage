import type { DisplayPolicy } from '../inspect/preview.ts'
import type { SheetPicture } from '../sheet/pairs.ts'
import { decide, unchanged } from './elsewhere.ts'
import { blur, features, featuresOf, type Gray, negativeOf, reduce } from './features.ts'
import { inverse, type Matrix, placements, point } from './fit.ts'
import { type Region, rescale, verify } from './verify.ts'

export interface Location {
  answer: 'yes'
  kind: 'shared' | 'copy' | 'variant'
  reason: string
  /**
   * Corners of the part in pixels of the whole, from the top left of the part. The first pixel has
   * its center at (0.5, 0.5). Corners can lie outside the whole.
   */
  corners: { x: number; y: number }[]
  /** Degrees clockwise, after the reflection. */
  turn: number
  /** Pixels of the whole for one pixel of the part. */
  scale: number
  /** Reflected left to right. */
  mirrored: boolean
  /** Dark and light are exchanged. */
  inverted: boolean
  /** Fraction of the compared blocks with detail that agree, from 0 to 1. */
  same: number
  /** Fraction of the part that lies inside the whole, from 0 to 1. */
  inside: number
  /** Fraction of the area of the part with matching detail, from 0 to 1. */
  share: number
  /** Matching rectangles in pixels of the part. They are approximate. */
  regions: Region[]
  /** Takes a point of the part to the whole, as `toWhole` does. */
  matrix: Matrix
  toWhole: (x: number, y: number) => { x: number; y: number }
  toPart: (x: number, y: number) => { x: number; y: number }
}
/** What the picture in `sheet` needs. */
interface WithSheet {
  /** With `sheet: true`: the part, its place in the whole, and the difference. */
  sheet?: SheetPicture
}
export type Result = (Location | { answer: 'no' | 'unclear'; reason: string }) &
  WithSheet & { readonly notes?: readonly string[] }
export interface Picture extends Gray {
  originalWidth?: number
  originalHeight?: number
  display?: DisplayPolicy
}

export function result(
  p: Picture,
  w: Picture,
  fit: Pick<ReturnType<typeof verify>, 'inside' | 'same' | 'share' | 'regions'> & { m: Matrix },
  inverted: boolean,
  variant = false,
): Location {
  const width = p.originalWidth ?? p.width,
    height = p.originalHeight ?? p.height
  const sx = width / p.width,
    sy = height / p.height
  const matrix = rescale(
    fit.m,
    sx,
    sy,
    (w.originalWidth ?? w.width) / w.width,
    (w.originalHeight ?? w.height) / w.height,
  )
  // An exact crop must compare equal down to the last pixel.
  if (!matrix.g && !matrix.h) {
    const round = (v: number, extent: number) =>
      Math.abs(v - Math.round(v)) * extent < 0.08 ? Math.round(v) || 0 : v
    matrix.a = round(matrix.a, width)
    matrix.b = round(matrix.b, height)
    matrix.c = round(matrix.c, width)
    matrix.d = round(matrix.d, height)
    matrix.tx = round(matrix.tx, 1)
    matrix.ty = round(matrix.ty, 1)
  }
  const { a, b, c, d } = matrix,
    mirrored = a * d - b * c < 0
  const back = inverse(matrix)
  const toWhole = (x: number, y: number) => point(matrix, x, y)
  const angle = (Math.atan2(mirrored ? -c : c, mirrored ? -a : a) * 180) / Math.PI
  return {
    answer: 'yes',
    kind: variant ? 'variant' : fit.same < 0.65 || fit.inside < 0.65 ? 'shared' : 'copy',
    reason: variant
      ? 'Many distinct details line up, but the pixels differ. These may be different versions or photos of the same subject.'
      : fit.same < 0.65 || fit.inside < 0.65
        ? 'The pictures share a region. Check the matching rectangles.'
        : 'The details agree at one position.',
    corners: [toWhole(0, 0), toWhole(width, 0), toWhole(width, height), toWhole(0, height)],
    turn: Math.round(angle * 100) / 100 || 0,
    scale: Math.hypot(a, c),
    mirrored,
    inverted,
    same: fit.same,
    inside: fit.inside,
    share: fit.share,
    regions: fit.regions.map((r) => ({
      x: r.x * sx,
      y: r.y * sy,
      width: r.width * sx,
      height: r.height * sy,
    })),
    matrix,
    toWhole,
    toPart: (x, y) => point(back, x, y),
  }
}

// Require a patch with eight votes. Without even one matching block,
// eight corners can still line up by chance on independent noise.
const possibleSupport = 8
const strongSupport = 36
// Chance alone rarely gives this many votes. Below it, look at the pixels before adjusting.
const doubtfulSupport = 16

function checkPosition(
  input: Gray,
  w: Gray,
  first: ReturnType<typeof placements>['first'],
  frame: Matrix,
) {
  // A few agreeing corners in a small part can leave a large error
  // at its edges. Keep perspective only when it also fits the pixels.
  const adjust = first.count < doubtfulSupport ? 'doubtful' : true
  let found = verify(input, w, first.m, adjust)
  if (first.m !== first.affine) {
    const flat = verify(input, w, first.affine, adjust)
    if (flat.quality >= found.quality) found = flat
  }
  // Brightness changes can pull refinement away from the corners.
  if (first.count >= strongSupport && found.same < 0.65) {
    const original = verify(input, w, first.affine, false)
    if (original.quality > found.quality) found = original
  }
  if (
    first.count >= possibleSupport &&
    found.same < 0.75 &&
    found.inside > 0.9 &&
    Math.abs(first.affine.tx - frame.tx) < w.width * 0.05 &&
    Math.abs(first.affine.ty) < w.height * 0.05 &&
    likely(input, w, frame)
  ) {
    const exact = verify(input, w, frame, false)
    if (exact.quality > found.quality && exact.same > found.same) found = exact
  }

  return found
}
export const tooLittle = {
  answer: 'unclear',
  reason: 'Too little distinct detail. Include a larger area with unique features.',
} as const
export const ambiguous = {
  answer: 'unclear',
  reason: 'Several places fit. Include more of the surrounding picture.',
} as const

export const repeating = {
  answer: 'unclear',
  reason:
    'The pattern repeats or the picture is plain. Several places fit. Include a distinctive area.',
} as const

type Fit = Parameters<typeof decide>[2]

/** The size that the part has in a view of the whole, if nobody changed it. */
export const sizeIn = (view: Gray, p: Picture, w: Picture) =>
  [
    ((p.originalWidth ?? p.width) * view.width) / (w.originalWidth ?? w.width),
    ((p.originalHeight ?? p.height) * view.height) / (w.originalHeight ?? w.height),
  ] as const

/** An answer with one of several places that fit equally well, by the pixels. */
type Match = Location | { answer: 'no' | 'unclear'; reason: string; tied?: Location }

/** `tried` gets the places that some details fit, when the answer is not yes. */
export function match(
  part: Picture,
  whole: Picture,
  tried?: (place: Location, quality: number) => void,
): Match {
  const p = reduce(part),
    w = reduce(whole)
  const done = (found: Fit, inverted: boolean, variant = false, near = p) =>
    result(
      {
        ...near,
        originalWidth: part.originalWidth ?? part.width,
        originalHeight: part.originalHeight ?? part.height,
      },
      {
        ...w,
        originalWidth: whole.originalWidth ?? whole.width,
        originalHeight: whole.originalHeight ?? whole.height,
      },
      found,
      inverted,
      variant,
    )
  /** One place, unless another one fits as well. */
  function settled(
    { best, other }: ReturnType<typeof decide>,
    inverted = false,
    near?: Gray,
  ): Match {
    const place = done(best, inverted, false, near)
    if (!other) return place
    tried?.(place, best.quality)
    tried?.(done(other, inverted, false, near), other.quality)
    return { ...ambiguous, tied: place }
  }
  if (Math.min(p.width, p.height, w.width, w.height) < 36) return tooLittle
  // A cut that kept its size is found by its pixels, also with few corners.
  const cut = unchanged(p, w, ...sizeIn(w, part, whole))
  if (cut) return settled(cut, false, cut.near)
  if (periodic(p) || periodic(w)) return repeating
  // Test full frame changes exactly before estimating a continuous map.
  const normal = { a: w.width / p.width, d: w.height / p.height, b: 0, c: 0, tx: 0, ty: 0 }
  const reflected = { ...normal, a: -normal.a, tx: w.width }
  const negative = negativeOf(p)
  for (const input of [p, negative]) {
    for (const m of [normal, reflected]) {
      if (!likely(input, w, m)) continue
      const fit = verify(input, w, m, false)
      if (fit.connected >= 5 && fit.same > 0.64 && fit.strong > fit.matched * 0.22) {
        if (features(p, 50).count < 3) return tooLittle
        if (fit.quality < 0.995 * fit.matched) {
          const fine = verify(input, w, m)
          if (fine.quality > fit.quality * 1.01 && fine.same >= fit.same)
            return done(fine, input === negative)
        }
        return done(fit, input === negative)
      }
      if (p.width === w.width && p.height === w.height) {
        const smooth = verify({ ...input, data: blur(input) }, { ...w, data: blur(w) }, m, false)
        if (
          smooth.connected >= 5 &&
          smooth.same > 0.8 &&
          smooth.strong >= 10 &&
          features(p, 50).count >= 3
        )
          return done(smooth, input === negative)
      }
    }
  }
  const a = featuresOf(p, 1250),
    b = featuresOf(w, 1250)
  if (Math.min(a.count, b.count) < 4) return tooLittle
  let possible = false
  for (const inverted of [false, true]) {
    const input = inverted ? negative : p
    const f = inverted ? featuresOf(input, 600) : a
    for (const mirror of [false, true]) {
      const candidates = placements(f, b, mirror)
      const { first } = candidates
      if (first.count < 3) continue
      // With few votes, check that the sizes of the corner neighborhoods
      // also predict the scale. Small crops get a second placement check.
      const small = 4 * p.width * p.height < w.width * w.height
      if (!small && first.count < possibleSupport && first.scales < 3) continue
      const many = first.count >= strongSupport
      const found = checkPosition(input, w, first, mirror ? reflected : normal)
      if (first.count >= (found.matched ? possibleSupport : 10)) possible = true
      const det = found.m.a * found.m.d - found.m.b * found.m.c
      if (!Number.isFinite(det) || Math.abs(det) < 0.0001) continue
      tried?.(done(found, inverted), found.quality)
      const patch =
        found.connected >= 6 &&
        (first.count >= possibleSupport || found.same >= 0.62) &&
        (first.count > 3 || (found.strong >= 10 && found.same >= 0.72)) &&
        (found.same >= 0.55 ||
          (found.connected >= Math.max(20, found.matched * 0.25) && found.strong >= 6))
      if (!many && !patch) {
        // A tiny crop may have only three independent corners. Check
        // the runner-up against the pixels before giving up on it.
        if (first.count >= 4 && small) {
          const other = candidates.second
          if (other && other.count >= 3) {
            const alt = verify(input, w, other.m)
            if (alt.connected >= 10 && alt.strong >= 10 && alt.same >= 0.85)
              return settled(decide(input, w, alt), inverted)
          }
        }
        continue
      }
      const variant =
        many && (!patch || (found.same < 0.65 && first.span > p.width * p.height * 0.3))
      let { second } = candidates
      if (second && second.count < Math.max(4, first.count * 0.25)) second = undefined
      if (second) {
        // Lines of text and grids also fit themselves upside down or reflected.
        const unusual = (mirror || found.m.a < 0) && found.same < 0.55
        if ((variant || unusual) && second.count >= first.count * 0.8) return ambiguous
      }
      if (variant) {
        const alt = second && verify(input, w, second.m)
        if (alt) tried?.(done(alt, inverted), alt.quality)
        if (
          alt &&
          alt.connected >= 6 &&
          alt.matched >= found.matched * 0.76 &&
          alt.same >= found.same * 0.8
        )
          return ambiguous
        return done(found, inverted, true)
      }
      return settled(decide(input, w, found, second && [second.m]), inverted)
    }
  }
  if (possible)
    return {
      answer: 'unclear',
      reason:
        'Some details line up, but too few nearby blocks agree. Include a larger distinctive region.',
    }
  return { answer: 'no', reason: 'No consistent group of matching details was found.' }
}

function likely(p: Gray, w: Gray, m: Matrix) {
  let a = 0,
    b = 0,
    aa = 0,
    bb = 0,
    ab = 0,
    n = 0
  for (let j = 0; j < 24; j++)
    for (let i = 0; i < 24; i++) {
      const x = Math.floor(((i + 0.5) * p.width) / 24),
        y = Math.floor(((j + 0.5) * p.height) / 24)
      const u = Math.floor(m.a * (x + 0.5) + m.tx),
        v = Math.floor(m.d * (y + 0.5))
      const q = Number(p.data[y * p.width + x]),
        r = Number(w.data[v * w.width + u])
      a += q
      b += r
      aa += q * q
      bb += r * r
      ab += q * r
      n++
    }
  return ab * n - a * b > 0.5 * Math.sqrt((aa * n - a * a) * (bb * n - b * b))
}

function periodic({ width, height, data }: Gray) {
  for (const stride of [1, width]) {
    const length = stride === 1 ? width : height
    for (let shift = 2; shift <= length / 2; shift++) {
      // Resizing can change samples at the outside edge of an otherwise exact repeat.
      let diff = 0
      for (let k = 0; k < 512 && diff <= 32; k++) {
        const offset = (Math.imul(k + 1, 2654435761) >>> 0) % data.length
        const pos = Math.floor(offset / stride) % length
        const other = pos >= shift ? pos - shift : pos + shift
        if (Math.min(pos, other) < 3 || Math.max(pos, other) >= length - 3) continue
        diff += Math.abs(Number(data[offset]) - Number(data[offset + (other - pos) * stride]))
      }
      if (diff <= 32) return true
    }
  }
  return false
}
