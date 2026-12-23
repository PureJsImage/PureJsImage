import type { PathPoint } from '../svg/path.ts'
import type { Path } from './path.ts'

// Long map contours can have many vertices in a single pixel. Keep the last
// endpoint, replacing it only when every intermediate point is within a
// eighth of a pixel of the new segment along its minor axis.
export class Contour {
  simplified = false
  private anchor: PathPoint | undefined
  private end: PathPoint | undefined
  private horizontal = false
  private low = 0
  private high = 0

  line(path: Path, p: PathPoint) {
    const last = path.current()
    const part = path.parts.at(-1)
    if (this.anchor && this.end === last && part && !path.closed.has(path.parts.length - 1)) {
      const dx = p.x - this.anchor.x,
        dy = p.y - this.anchor.y
      const u = this.horizontal ? dx : dy
      const prev = this.horizontal ? last.x - this.anchor.x : last.y - this.anchor.y
      const slope = (this.horizontal ? dy : dx) / u
      if (
        u * prev > 0 &&
        Math.abs(slope) <= 1 &&
        Math.abs(u) >= Math.abs(prev) &&
        slope >= this.low &&
        slope <= this.high
      ) {
        const margin = 0.125 / Math.abs(u)
        this.low = Math.max(this.low, slope - margin)
        this.high = Math.min(this.high, slope + margin)
        this.simplified = true
        part[part.length - 1] = this.end = p
        return
      }
    }
    const dx = p.x - last.x,
      dy = p.y - last.y
    this.horizontal = Math.abs(dx) >= Math.abs(dy)
    const u = this.horizontal ? dx : dy
    const slope = (this.horizontal ? dy : dx) / u
    const margin = 0.125 / Math.abs(u)
    this.low = slope - margin
    this.high = slope + margin
    this.anchor = last
    this.end = p
    path.line(p)
    return true
  }
}
