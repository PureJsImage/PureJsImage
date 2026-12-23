import { cellMeans, contrastOf, evenRest, type LightMap, lightOf, middle } from './light.ts'
import { findPlaces } from './places.ts'
import { follow, shiftOf } from './shift.ts'
import { type Small, side } from './small.ts'
import { tintsOf } from './tints.ts'
import { evenSharpness, evenTones } from './tones.ts'

/** What differs everywhere between two pictures of the same thing. */
export interface Everywhere {
  /** Brightness of the second picture minus the first one. */
  readonly brighter: number
  /** Contrast of the second picture as a share of the first one. */
  readonly contrast: number
  /** Red minus blue of the second picture, compared with the first one. */
  readonly warmer: number
  /** How much the light changes over the picture. */
  readonly uneven: number
  /** How much of its neighbors the first picture needs to be as soft as the second one. */
  readonly sharper: number
  readonly gray: 0 | 1 | 2
}

/**
 * Two scans of one page differ everywhere: paper, lamp, contrast, sharpness and a small shift. Take
 * all of that out of the first picture, and then look for places that still differ. Nothing when the
 * two pictures do not fit each other.
 */
export function compareScans(
  small: Small,
  sparse: boolean,
  mark: (place: number, x: number, y: number) => void,
) {
  const { width, height } = small
  const means = cellMeans(small, small.a, small.b)
  const contrast = contrastOf(small, means)
  // The details of two different pages have nothing in common.
  if (contrast < 0.35 || contrast > 3) return
  const light = lightOf(small, means, contrast)
  const tints = tintsOf(small)
  const followed = follow(small, light, shiftOf(small, light))
  const { a, b, softened } = evenSharpness(followed, small.b.slice(), width, height)
  evenTones(small, a, b, tints.strong)
  evenRest(small, a, b, tints.group)
  const { level, match, mark: markFor, rejected } = findPlaces(a, b, small, tints.strength, mark)
  // On sparse pages the few busy windows can all lie on the edge of the paper.
  // Alignment already checked scattered marks across the page.
  if (!sparse && match > 0.7) return
  const present = means.share.map((share, i) => (share ? i + 1 : 0)).filter((i) => i > 0)
  const apart = present.map((i) => Number(means.second[i - 1]) - Number(means.first[i - 1]))
  const usual = middle(present.map((i) => Number(means.first[i - 1])))
  const lit = present.map((i) => Number(light.gain[i - 1]) * usual + Number(light.offset[i - 1]))
  return {
    level,
    rejected,
    // A mark in the picture with more contrast is weaker in the other one, and more so in shadows.
    mark: markFor(1.4 / Math.min(1, contrast)),
    light: {
      ...light,
      side: side * small.factor,
      across: small.across,
      tint: [tints.red, -(0.299 * tints.red + 0.114 * tints.blue) / 0.587, tints.blue],
      rest: 8 + 3 * level,
    } satisfies LightMap,
    everywhere: {
      brighter: middle(apart),
      contrast,
      warmer: tints.red - tints.blue,
      uneven: middle(lit, 0.95) - middle(lit, 0.05),
      sharper: softened,
      gray: tints.gray,
    },
  }
}
