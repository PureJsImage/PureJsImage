import { inverse, type Matrix, point } from '../locate/fit.ts'
import { type Lined, lineUp, stranger, type View } from './pair.ts'
import type { Box, Place } from './places.ts'
import type { Planes } from './planes.ts'

/** A part of the picture that changed, in pixels of each picture. */
export interface Change {
  readonly old: Box
  readonly new: Box
  /** `color` when only the color changed there. */
  readonly kind: 'detail' | 'color'
  /** How clear the change is. Compression and scaling stay below 2. */
  readonly strength: number
}

/** How the new picture differs from the old one as a whole, while it shows the same thing. */
export interface Remarks {
  /** Pixels of the new picture for one pixel of the old one. Left out when it is 1. */
  scale?: number
  /** The share of the old picture that the new one still shows. */
  cut?: number
  /** The new picture shows this many times the area of the old one. */
  wider?: number
  /** Mean change of the brightness, from -255 to 255. */
  brighter?: number
  mirrored?: true
  /** Degrees clockwise. */
  turned?: number
}

export interface Judgement {
  readonly verdict: 'same' | 'edited' | 'other' | 'unclear'
  readonly reason?: string
  readonly remarks: Remarks
  readonly changes: readonly Change[]
  /** Leads from a pixel of the new picture to one of the old picture. */
  readonly matrix?: Matrix
  /** Both sides of the size at which the pictures were compared. */
  readonly at?: readonly [number, number]
}

/** A change is certain from here on, for a place that has nothing in common and for any other one. */
const [certainUnlike, certain] = [3.2, 4.2]
/** Below this a difference counts as noise from compression and scaling. */
const doubtful = 2
/** The same for colors, which another white balance changes, and for a page, whose letters can move. */
const doubtfulColor = 2.8

export const doubtfulPlace =
  'A small place looks different. It can be a change or a trace of compression.'

/** Levels of 255 between equal pixels: less is not worth a word, and more is a change. */
const [faint, visible] = [10, 18]

/** Another white balance moves the colors less. */
const otherColors = 20

const round = (v: number, by = 100) => Math.round(v * by) / by

function boxIn(m: Matrix, [x, y, width, height]: Box, [w, h]: readonly [number, number]): Box {
  const ends = [point(m, x, y), point(m, x + width, y), point(m, x, y + height)]
  ends.push(point(m, x + width, y + height))
  const left = Math.max(0, Math.floor(Math.min(...ends.map((p) => p.x)) + 0.01))
  const top = Math.max(0, Math.floor(Math.min(...ends.map((p) => p.y)) + 0.01))
  const right = Math.min(w, Math.ceil(Math.max(...ends.map((p) => p.x)) - 0.01))
  const bottom = Math.min(h, Math.ceil(Math.max(...ends.map((p) => p.y)) - 0.01))
  return [left, top, Math.max(1, right - left), Math.max(1, bottom - top)]
}

/** The part of a rectangle that lies inside another picture. */
function shareInside(m: Matrix, from: View, to: View) {
  const steps = 64
  let hits = 0
  for (let j = 0; j < steps; j++)
    for (let i = 0; i < steps; i++) {
      const { x, y } = point(m, ((i + 0.5) * from.width) / steps, ((j + 0.5) * from.height) / steps)
      if (x >= 0 && y >= 0 && x <= to.width && y <= to.height) hits++
    }
  return hits / steps ** 2
}

const isCertain = ({ peak, unlike, cells }: Place) =>
  peak >= certain || (peak >= certainUnlike && unlike >= 0.6 && cells >= 6)

/** Pictures that look the same on white paper can have other transparent parts. */
async function onBlack(old: View, next: View, judged: Judgement): Promise<Judgement> {
  const clear = [old, next].filter((view) => view.isClear?.()).length
  if (judged.verdict !== 'same' || !clear) return judged
  const dark = (view: View): View => ({ ...view, read: (w, h) => view.read(w, h, 0) })
  const [one, two] = [dark(old), dark(next)]
  const again = judge(one, two, await lineUp(one, two))
  if (again.verdict === 'same') return judged
  if (clear > 1 && again.verdict === 'edited') return again
  return {
    ...judged,
    verdict: 'unclear',
    reason: 'Both pictures look the same on white paper, but other parts of them are transparent.',
  }
}

/** Compression keeps a picture of one color within a few levels. */
const oneColor = 8
const [paler, recolored] = [4, 8]

/** How far the colors of two pictures with one color each are apart, or nothing for others. */
function apart(one: Planes, two: Planes) {
  const range = (values: Uint8Array) => {
    let [low, high] = [255, 0]
    for (const v of values) {
      if (v < low) low = v
      if (v > high) high = v
    }
    return [low, high] as const
  }
  let most = 0
  for (const plane of ['data', 'blue', 'red'] as const) {
    const [[a, b], [c, d]] = [range(one[plane]), range(two[plane])]
    if (b - a > oneColor || d - c > oneColor) return
    most = Math.max(most, Math.abs(a + b - c - d) / 2)
  }
  return most
}

/** Says what happened to a picture between two versions. */
export async function comparePictures(old: View, next: View): Promise<Judgement> {
  const judged = await onBlack(old, next, judge(old, next, await lineUp(old, next)))
  if (judged.verdict !== 'same' || !(old.measured || next.measured)) return judged
  return {
    ...judged,
    verdict: 'unclear',
    reason:
      'These are measured values. They look the same, but the values can differ. Compare the two files alone to get numbers.',
  }
}

export function judge(old: View, next: View, lined: Lined): Judgement {
  const { grid, source, oldGrid, alike, known: found, on, exact } = lined
  if (!on)
    return alike < stranger
      ? { verdict: 'other', remarks: {}, changes: [] }
      : {
          verdict: 'unclear',
          reason: 'The pictures have too little in common to say more. Look at both.',
          remarks: {},
          changes: [],
        }
  const { fit, result } = on
  // From the grid to each picture at its own size.
  const [small, large] = oldGrid ? [old, next] : [next, old]
  const toSmall: Matrix = {
    a: small.width / grid.width,
    b: 0,
    c: 0,
    d: small.height / grid.height,
    tx: 0,
    ty: 0,
  }
  const [rx, ry] = [large.width / source.width, large.height / source.height]
  const { a, b, c, d, tx, ty } = fit.matrix
  const toLarge: Matrix = { a: a * rx, b: b * rx, c: c * ry, d: d * ry, tx: tx * rx, ty: ty * ry }
  const [toOld, toNew] = oldGrid ? [toSmall, toLarge] : [toLarge, toSmall]
  const back = inverse(toNew)
  const matrix: Matrix = {
    a: toOld.a * back.a + toOld.b * back.c,
    b: toOld.a * back.b + toOld.b * back.d,
    c: toOld.c * back.a + toOld.d * back.c,
    d: toOld.c * back.b + toOld.d * back.d,
    tx: toOld.a * back.tx + toOld.b * back.ty + toOld.tx,
    ty: toOld.c * back.tx + toOld.d * back.ty + toOld.ty,
  }
  const at = [grid.width, grid.height] as const
  const { places, noise, changed, elsewhere } = result
  const { miss } = fit
  const facts = { remarks: {}, changes: [], matrix, at }
  if (miss > 0.5 && (changed > 0.35 || noise[0] > 4)) {
    // Every part differs. Two photos of one series can still lie on each other.
    return found || alike < 0.6
      ? { ...facts, verdict: 'other' }
      : {
          verdict: 'unclear',
          reason: 'The pictures have similar shapes but no detail in common. Look at both.',
          remarks: {},
          changes: [],
        }
  }
  const remarks: Remarks = {}
  const mirrored = matrix.a * matrix.d - matrix.b * matrix.c < 0
  const angle = (Math.atan2(matrix.c, mirrored ? -matrix.a : matrix.a) * 180) / Math.PI
  const quarter = Math.round(angle / 90) * 90
  const slant = angle - quarter
  if (mirrored) remarks.mirrored = true
  if (quarter % 360) remarks.turned = ((-quarter % 360) + 360) % 360
  const zoom = 1 / Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c))
  if (Math.abs(zoom - 1) > 0.005) remarks.scale = round(zoom, 1000)
  const kept = shareInside(inverse(matrix), old, next)
  const shown = shareInside(matrix, next, old)
  if (kept < 0.985) remarks.cut = round(kept)
  if (shown < 0.985) remarks.wider = round(1 / shown)
  if (kept < 0.6 && shown < 0.6)
    return {
      ...facts,
      verdict: 'other',
      reason: `Both show a part of the same scene, with ${Math.round(100 * kept)}% of the old picture in common.`,
    }
  const brighter = oldGrid ? -on.brighter : on.brighter
  if (Math.abs(brighter) >= 3) remarks.brighter = Math.round(brighter)
  const known = { ...facts, remarks }
  const said = places.filter(isCertain)
  const loud = Math.max(...noise)
  const noisy = (loud > 1.6 && (miss > 0.1 || elsewhere > 0.005)) || miss > 0.3
  if (exact) {
    const differ = exact.filter(({ levels }) => levels >= faint)
    if (!differ.length) return { ...known, verdict: 'same' }
    const sure = (exact[0]?.levels ?? 0) >= visible
    return {
      ...known,
      verdict: sure ? 'edited' : 'unclear',
      ...(sure ? {} : { reason: 'The pictures are equal but for a faint difference.' }),
      changes: differ.slice(0, 100).map(({ box, levels }) => ({
        old: boxIn(toOld, box, [old.width, old.height]),
        new: boxIn(toNew, box, [next.width, next.height]),
        kind: 'detail',
        strength: levels >= visible ? 10 : 3,
      })),
    }
  }
  const levels = apart(grid, source) ?? 0
  if (levels >= paler)
    return {
      ...known,
      verdict: levels >= recolored ? 'edited' : 'unclear',
      reason:
        levels >= recolored
          ? 'The picture has one color, and that is another one now.'
          : 'The picture has one color, and it changed a little.',
    }
  const slanted = Math.abs(slant) > 0.08
  // In a pair with much noise a real change stands out less.
  const clear = ({ peak, unlike, color }: Place) => {
    const usual = noise[color ? 1 : 0]
    return peak * Math.sqrt(usual) * (usual > 1.1 && unlike >= 0.3 ? 1.2 : 1)
  }
  const drawn = old.drawn || next.drawn
  const listed = (most: number, from = doubtfulColor) =>
    places
      .filter((place) => clear(place) >= (place.color || drawn ? doubtfulColor : from))
      .slice(0, most)
      .map(
        (place): Change => ({
          old: boxIn(toOld, place.box, [old.width, old.height]),
          new: boxIn(toNew, place.box, [next.width, next.height]),
          kind: place.color ? 'color' : 'detail',
          strength: round(place.peak, 10),
        }),
      )
  if (slanted && (noisy || said.length))
    return {
      ...known,
      verdict: 'unclear',
      reason: `The new picture is turned by ${round(Math.abs(slant), 10)} degrees. It may be another photo or scan of the same thing.`,
      changes: listed(5, doubtful),
    }
  if (noisy && (said.length > 5 || loud > 2.5 || elsewhere > 0.1))
    return {
      ...known,
      verdict: 'unclear',
      reason:
        'The pictures differ a little in many places. Coarse scaling does this, and so does a second photo of the same thing.',
      changes: listed(5, doubtful),
    }
  if (said.length && miss > 0.5)
    return {
      ...known,
      verdict: 'unclear',
      reason: 'Most edges of the two pictures do not lie on each other. Look at both.',
      changes: listed(5, doubtful),
    }
  if (said.length) return { ...known, verdict: 'edited', changes: listed(100) }
  if (kept < 0.6)
    return {
      ...known,
      verdict: 'edited',
      reason: `Only ${Math.round(100 * kept)}% of the old picture is left.`,
    }
  if (shown < 0.6)
    return {
      ...known,
      verdict: 'edited',
      reason: 'The new picture shows much more than the old one.',
    }
  if (on.tinted > otherColors)
    return { ...known, verdict: 'edited', reason: 'The colors of the whole picture changed.' }
  if (Math.abs(brighter) > 48)
    return {
      ...known,
      verdict: 'edited',
      reason: `The whole picture is much ${brighter > 0 ? 'brighter' : 'darker'}.`,
    }
  // A changed letter of 4 by 6 pixels differs as much as a trace of compression, so neither is sure.
  const weak = listed(5, doubtful)
  if (weak.length)
    return {
      ...known,
      verdict: 'unclear',
      reason: doubtfulPlace,
      changes: weak,
    }
  if (noisy)
    return {
      ...known,
      verdict: 'unclear',
      reason: 'The pictures lie on each other, but fine detail differs everywhere.',
      changes: [],
    }
  return { ...known, verdict: 'same' }
}
