import { invalidInput } from '../../errors.ts'
import type { RoiPoint } from '../roi.ts'
import { type AffineMatrix, type CoordinateFrame, mapPoint, registerFrames } from './frame.ts'

export interface Landmark {
  readonly from: RoiPoint
  readonly to: RoiPoint
  readonly role?: 'fit' | 'checkpoint' | 'disabled'
}

export interface LandmarkFit {
  readonly model: 'similarity' | 'affine'
  /** Require an orientation reversal, including in the similarity model. */
  readonly reflected: boolean
  readonly pairs: readonly Landmark[]
}

function positions(pairs: readonly Landmark[], side: 'from' | 'to') {
  const used = new Set<string>()
  let x = 0,
    y = 0,
    n = 0
  for (const pair of pairs) {
    const p = pair[side]
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y))
      throw invalidInput('Landmarks require finite paired coordinates')
    if (pair.role === 'disabled') continue
    const key = `${p.x},${p.y}`
    if (used.has(key)) throw invalidInput('Repeated landmark or non-independent checkpoint')
    used.add(key)
    if (pair.role === 'checkpoint') continue
    n++
    x += (p.x - x) / n
    y += (p.y - y) / n
  }
  let scale = 0
  for (const pair of pairs) {
    if (pair.role === 'disabled' || pair.role === 'checkpoint') continue
    const p = pair[side]
    scale = Math.max(scale, Math.abs(p.x - x), Math.abs(p.y - y))
  }
  if (!(scale > 0) || !Number.isFinite(scale))
    throw invalidInput('Landmarks need measurable separation')
  return { x, y, scale }
}

// Fit diagnostics enter the saved job bytes. Math.hypot can round the
// same arguments differently across engines. Scale before squaring.
function norm2(x: number, y: number) {
  const scale = Math.max(Math.abs(x), Math.abs(y))
  if (!scale) return 0
  const a = x / scale,
    b = y / scale
  return scale * Math.sqrt(a * a + b * b)
}

function residuals(pairs: readonly Landmark[], matrix: AffineMatrix, checkpoint: boolean) {
  let sum = 0,
    maximum = 0
  const errors = []
  for (const [index, pair] of pairs.entries()) {
    if (pair.role === 'disabled' || (pair.role === 'checkpoint') !== checkpoint) continue
    const p = mapPoint(matrix, pair.from)
    const dx = p.x - pair.to.x,
      dy = p.y - pair.to.y
    const distance = norm2(dx, dy)
    errors.push({ index, dx, dy, distance })
    maximum = Math.max(maximum, distance)
    sum += distance * distance
  }
  if (!Number.isFinite(sum)) throw invalidInput('Non-finite landmark residuals')
  return {
    count: errors.length,
    errors,
    rms: errors.length ? Math.sqrt(sum / errors.length) : null,
    maximum: errors.length ? maximum : null,
    unit: 'destination pixels' as const,
  }
}

export function fitRegistration(from: CoordinateFrame, to: CoordinateFrame, fit: LandmarkFit) {
  const { model, pairs, reflected } = fit
  if (
    (model !== 'affine' && model !== 'similarity') ||
    typeof reflected !== 'boolean' ||
    !Array.isArray(fit.pairs) ||
    pairs.length > 1024
  )
    throw invalidInput('Choose a model, reflection and up to 1024 pairs')
  for (const pair of pairs)
    if (!pair || !['fit', 'checkpoint', 'disabled'].includes(pair.role ?? 'fit'))
      throw invalidInput('Unknown landmark role')
  const training = pairs.filter((p: Landmark) => !p.role || p.role === 'fit')
  const minimum = model === 'similarity' ? 2 : 3
  if (training.length < minimum)
    throw invalidInput(`Need at least ${minimum} enabled fitting pairs`)
  const origin = positions(pairs, 'from'),
    target = positions(pairs, 'to')
  const sign = reflected ? -1 : 1
  let xx = 0,
    xy = 0,
    yy = 0,
    xu = 0,
    xv = 0,
    yu = 0,
    yv = 0
  for (const p of training) {
    const x = (p.from.x - origin.x) / origin.scale,
      y = (p.from.y - origin.y) / origin.scale
    const u = (p.to.x - target.x) / target.scale,
      v = (p.to.y - target.y) / target.scale
    xx += x * x
    xy += x * y
    yy += y * y
    xu += x * u
    xv += x * v
    yu += y * u
    yv += y * v
  }
  let a: number,
    b: number,
    d: number,
    e: number,
    condition = 1
  if (model === 'similarity') {
    a = (xu + sign * yv) / (xx + yy)
    d = (xv - sign * yu) / (xx + yy)
    b = -sign * d
    e = sign * a
  } else {
    // Two-column QR after eliminating translation. Project out the longer column,
    // then regress both responses on the perpendicular residual, avoiding X'X inversion.
    const swap = yy > xx
    const norm = swap ? yy : xx
    const projection = xy / norm
    const alongU = (swap ? yu : xu) / norm,
      alongV = (swap ? yv : xv) / norm
    let rr = 0,
      ru = 0,
      rv = 0
    for (const p of training) {
      const x = (p.from.x - origin.x) / origin.scale,
        y = (p.from.y - origin.y) / origin.scale
      const long = swap ? y : x
      const r = (swap ? x : y) - long * projection
      rr += r * r
      // Remove the long column from the responses too. Otherwise roundoff in
      // its dot product with r is amplified by 1 / rr for thin point sets.
      ru += r * ((p.to.x - target.x) / target.scale - long * alongU)
      rv += r * ((p.to.y - target.y) / target.scale - long * alongV)
    }
    condition = (xx + yy + norm2(xx - yy, 2 * xy)) / (2 * Math.sqrt(norm * rr))
    if (!Number.isFinite(condition) || condition > 1e7)
      throw invalidInput('Collinear or ill-conditioned landmarks: spread them over both axes')
    const u = ru / rr,
      v = rv / rr
    const s = alongU - projection * u,
      t = alongV - projection * v
    a = swap ? u : s
    b = swap ? s : u
    d = swap ? v : t
    e = swap ? t : v
    if (a * e - b * d < 0 !== reflected)
      throw invalidInput('Unexpected reflection: check pair order and reflected setting')
  }
  const scale = target.scale / origin.scale
  a *= scale
  b *= scale
  d *= scale
  e *= scale
  const matrix: AffineMatrix = [
    a,
    b,
    target.x - a * origin.x - b * origin.y,
    d,
    e,
    target.y - d * origin.x - e * origin.y,
  ]
  const registration = registerFrames(from, to, matrix, { kind: 'landmarks', reference: model })
  return {
    registration,
    model,
    reflected,
    condition,
    minimal: training.length === minimum,
    training: residuals(pairs, matrix, false),
    checkpoints: residuals(pairs, matrix, true),
  }
}
