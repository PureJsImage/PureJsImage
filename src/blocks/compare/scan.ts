import { cellMeans, contrastOf, evenRest, lightOf, middle } from './light.ts'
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
  /** Above 0 the first picture was sharper. */
  readonly sharper: number
  readonly gray: 0 | 1 | 2
}

/**
 * Two scans of one page differ everywhere: paper, lamp, contrast, sharpness and a small shift. Take
 * all of that out of the first picture, and then look for places that still differ.
 */
export function compareScans(small: Small, mark: (place: number, x: number, y: number) => void) {
  const { width, height } = small
  const means = cellMeans(small, small.a, small.b)
  const contrast = contrastOf(small, means)
  const light = lightOf(small, means, contrast)
  const tints = tintsOf(small)
  const followed = follow(small, light, shiftOf(small, light))
  const { a, b, passes } = evenSharpness(followed, small.b.slice(), width, height)
  evenTones(small, a, b, tints.group)
  evenRest(small, a, b, tints.group)
  const { level, match } = findPlaces(a, b, width, height, tints.strength, mark)
  const present = means.share.map((share, i) => (share ? i + 1 : 0)).filter((i) => i > 0)
  const apart = present.map((i) => Number(means.second[i - 1]) - Number(means.first[i - 1]))
  const usual = middle(present.map((i) => Number(means.first[i - 1])))
  const lit = present.map((i) => Number(light.gain[i - 1]) * usual + Number(light.offset[i - 1]))
  return {
    level,
    match,
    light: { ...light, side: side * small.factor, across: small.across },
    everywhere: {
      brighter: middle(apart),
      contrast,
      warmer: tints.red - tints.blue,
      uneven: middle(lit, 0.95) - middle(lit, 0.05),
      sharper: passes,
      gray: tints.gray,
    },
  }
}
