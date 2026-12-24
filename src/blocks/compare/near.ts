import type { Area } from '../../engine/types.ts'

const most = 5
/** Pixels between two places that count as one. */
const apart = 24

/** The strongest differences that were taken for noise. A sheet shows them when nothing is listed. */
export class Near {
  readonly #found: { strength: number; area: Area }[] = []

  add(strength: number, x: number, y: number, width: number, height: number) {
    const found = this.#found
    if (!(strength > (found.length < most ? 0 : Number(found.at(-1)?.strength)))) return
    const same = found.findIndex(
      ({ area }) =>
        x < area.x + area.width + apart &&
        area.x < x + width + apart &&
        y < area.y + area.height + apart &&
        area.y < y + height + apart,
    )
    if (same >= 0) {
      if (Number(found[same]?.strength) >= strength) return
      found.splice(same, 1)
    }
    found.push({ strength, area: { x, y, width, height } })
    found.sort((a, b) => b.strength - a.strength)
    if (found.length > most) found.pop()
  }

  /** Strongest first, in pixels of a picture that is `factor` times larger. */
  list(factor: number): Area[] {
    return this.#found.map(({ area: { x, y, width, height } }) => ({
      x: x * factor,
      y: y * factor,
      width: width * factor,
      height: height * factor,
    }))
  }
}
