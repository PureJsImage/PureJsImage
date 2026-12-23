import { middle } from './light.ts'

/** A solid square, and how much darker or lighter it is than what was there, out of 255. */
export interface Mark {
  /** Pixels of this picture. */
  readonly side: number
  readonly levels: number
  /** Pixels at the edge of the picture that are not checked. */
  readonly edge?: number
}

/** Places that are tried, and the share of them where a mark has to show. */
const tries = 160
const share = 0.97
/** More than ink on most paper. A mark that needs more is no help to anybody. */
const mostLevels = 160
const step = 5

/** Spreads the tries over a list, always in the same way. */
export const spot = (i: number, length: number) => Math.floor(((i * 0.618034) % 1) * length)

/**
 * The smallest mark that would be listed at nearly every place. `shows` says whether a mark with
 * this side and this difference shows at one of the places, or nothing when no mark fits there.
 * Nothing at all when the two pictures differ too much, or have too few places to try.
 */
export function smallestMark(
  sides: readonly number[],
  shows: (place: number, side: number, levels: number) => boolean | undefined,
  spare: number,
): Mark | undefined {
  for (const side of sides) {
    const needed: number[] = []
    for (let place = 0; place < tries; place++) {
      let low = 0
      let high = Math.floor(mostLevels / step) + 1
      const possible = shows(place, side, high * step)
      if (possible === undefined) continue
      if (!possible) {
        needed.push(Number.POSITIVE_INFINITY)
        continue
      }
      while (high - low > 1) {
        const next = (low + high) >> 1
        if (shows(place, side, next * step)) high = next
        else low = next
      }
      needed.push(high * step)
    }
    if (needed.length < tries / 4) return
    const levels = Math.ceil((spare * middle(needed, share)) / 10) * 10
    if (levels <= mostLevels) return { side, levels }
  }
  return
}
