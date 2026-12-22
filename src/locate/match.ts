import { features, type Gray, reduce } from './features.ts'
import { inverse, type Matrix, placements, point } from './fit.ts'
import { type Region, rescale, verify } from './verify.ts'

export interface Location {
  answer: 'yes'
  reason: string
  corners: { x: number; y: number }[]
  turn: number
  scale: number
  mirrored: boolean
  inverted: boolean
  same: number
  inside: number
  share: number
  regions: Region[]
  matrix: Matrix
  toWhole: (x: number, y: number) => { x: number; y: number }
  toPart: (x: number, y: number) => { x: number; y: number }
}
export type Result = Location | { answer: 'no' | 'unclear'; reason: string }
export interface Picture extends Gray {
  originalWidth?: number
  originalHeight?: number
}

function result(
  p: Picture,
  w: Picture,
  fit: ReturnType<typeof verify>,
  inverted: boolean,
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
  const { a, b, c, d } = matrix,
    mirrored = a * d - b * c < 0
  const back = inverse(matrix)
  const toWhole = (x: number, y: number) => point(matrix, x, y)
  const angle = (Math.atan2(mirrored ? -c : c, mirrored ? -a : a) * 180) / Math.PI
  return {
    answer: 'yes',
    reason:
      fit.same < 0.65 || fit.inside < 0.65
        ? 'The pictures share a region. Check the matching rectangles.'
        : 'The details agree at one position.',
    corners: [toWhole(0, 0), toWhole(width, 0), toWhole(width, height), toWhole(0, height)],
    turn: Math.round(angle * 100) / 100,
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

export function match(part: Picture, whole: Picture): Result {
  const p = reduce(part),
    w = reduce(whole)
  const a = features(p),
    b = features(w)
  const uncertain = {
    answer: 'unclear',
    reason: 'Too little distinct detail. Include a larger area with unique features.',
  } as const
  if (Math.min(a.count, b.count) < 5) return uncertain
  const done = (found: ReturnType<typeof verify>, inverted: boolean) =>
    result(
      {
        ...p,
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
    )
  const ambiguous = {
    answer: 'unclear',
    reason: 'Several places fit. Include more of the surrounding picture.',
  } as const
  if (periodic(p) || periodic(w)) return ambiguous
  // Test full frame changes exactly before estimating a continuous map.
  const normal = { a: w.width / p.width, d: w.height / p.height, b: 0, c: 0, tx: 0, ty: 0 }
  const negative = { ...p, data: new Uint8Array(p.data.length) }
  for (let i = 0; i < p.data.length; i++) negative.data[i] = 255 - Number(p.data[i])
  for (const input of [p, negative]) {
    for (const m of [normal, { ...normal, a: -normal.a, tx: w.width }]) {
      if (!likely(input, w, m)) continue
      const fit = verify(input, w, m, false)
      if (fit.matched >= 6 && fit.same > 0.68 && fit.strong > fit.matched * 0.28)
        return done(fit, input === negative)
    }
  }
  for (const inverted of [false, true]) {
    const input = inverted ? negative : p
    const f = inverted ? features(input) : a
    for (const mirror of [false, true]) {
      const { first, second } = placements(f, b, mirror)
      if (first.count < 4) continue
      const found = verify(input, w, first.m)
      if (
        found.matched < 6 ||
        (found.same < 0.55 &&
          (found.strong < 6 || found.strong < found.matched * 0.32 || found.share < 0.025)) ||
        (first.count < 8 && found.same < 0.62)
      )
        continue
      if (second && second.count >= Math.max(4, first.count * 0.25)) {
        const alt = verify(input, w, second.m)
        if (alt.matched >= found.matched * 0.76 && alt.same >= found.same * 0.8) return ambiguous
      }
      return done(found, inverted)
    }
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
      let diff = 0
      for (let k = 0; k < 512 && diff < 128; k++) {
        const offset = (Math.imul(k + 1, 2654435761) >>> 0) % data.length
        const pos = Math.floor(offset / stride) % length
        diff += Math.abs(
          Number(data[offset]) - Number(data[offset + (pos >= shift ? -shift : shift) * stride]),
        )
      }
      if (diff < 128) return true
    }
  }
  return false
}
