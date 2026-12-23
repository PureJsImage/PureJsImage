import type { Matrix } from '../readers/pdf/pages.ts'
import type { Value } from '../readers/pdf/syntax.ts'
import { Edges, point } from './path.ts'
import { numeric } from './state.ts'

// Four projections bound even a long curve without keeping its points.
// Two rectangles can also cut a hole in the page with the even-odd rule.
export class TextClip extends Edges {
  minSum = Infinity
  maxSum = -Infinity
  minDiff = Infinity
  maxDiff = -Infinity
  rectangles = 0
  hole: Edges | undefined

  clear() {
    this.left = this.top = this.minSum = this.minDiff = Infinity
    this.right = this.bottom = this.maxSum = this.maxDiff = -Infinity
    this.rectangles = 0
    this.hole = undefined
  }

  add(op: string, args: Value[], matrix: Matrix) {
    const rect = op === 're'
    const [a, b, c, d] = matrix
    if (!rect || ((b || c) && (a || d))) this.rectangles = Infinity
    else this.rectangles++
    const hole = this.rectangles === 2 ? new Edges() : undefined
    if (hole) this.hole = hole
    const box = hole ?? this
    for (let i = 0; i < (rect ? 4 : args.length / 2); i++) {
      const { x, y } = rect
        ? point(
            matrix,
            numeric(args[0]) + (i & 1 ? numeric(args[2]) : 0),
            numeric(args[1]) + (i & 2 ? numeric(args[3]) : 0),
          )
        : point(matrix, numeric(args[i * 2]), numeric(args[i * 2 + 1]))
      box.left = Math.min(box.left, x)
      box.right = Math.max(box.right, x)
      box.top = Math.min(box.top, y)
      box.bottom = Math.max(box.bottom, y)
      this.minSum = Math.min(this.minSum, x + y)
      this.maxSum = Math.max(this.maxSum, x + y)
      this.minDiff = Math.min(this.minDiff, x - y)
      this.maxDiff = Math.max(this.maxDiff, x - y)
    }
    if (
      hole &&
      (hole.left < this.left ||
        hole.top < this.top ||
        hole.right > this.right ||
        hole.bottom > this.bottom)
    ) {
      this.left = Math.min(this.left, hole.left)
      this.top = Math.min(this.top, hole.top)
      this.right = Math.max(this.right, hole.right)
      this.bottom = Math.max(this.bottom, hole.bottom)
      this.hole = undefined
    }
  }
  outside(l: number, t: number, r: number, b: number) {
    const h = this.hole
    return (
      l + t >= this.maxSum ||
      r + b <= this.minSum ||
      l - b >= this.maxDiff ||
      r - t <= this.minDiff ||
      (this.rectangles === 2 &&
        this.odd &&
        h &&
        l >= h.left &&
        r <= h.right &&
        t >= h.top &&
        b <= h.bottom)
    )
  }
}
