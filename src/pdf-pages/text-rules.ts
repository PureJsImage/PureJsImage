import type { Matrix } from '../readers/pdf/pages.ts'
import { Budget, Lexer, type Value } from '../readers/pdf/syntax.ts'
import { point } from './path.ts'
import type { Word } from './words.ts'

/** A short list of straight rules can rule out a drawing. Anything else needs the usual checks. */
export class Rules {
  private readonly boxes: number[] = []
  private pen = 1
  private bytes = 16384
  private start: { x: number; y: number } | undefined
  private end: { x: number; y: number } | undefined

  add(op: string, args: Value[], matrix: Matrix): boolean {
    try {
      return this.step(op, args, matrix)
    } catch {
      // The text reader can pass an invalid path. Leave its diagnosis to the drawing.
      return false
    }
  }

  private step(op: string, args: Value[], matrix: Matrix): boolean {
    const [x, y, w, h] = args
    if (op === 'w' && typeof x === 'number') {
      this.pen = Math.max(this.pen, Math.abs(x))
      return true
    }
    if (op === 'd' || op === 'J' || op === 'j' || op === 'M' || op === 'i') return true
    if (op === 'g' || op === 'rg' || op === 'G' || op === 'RG')
      return (
        args.length === (op.length === 1 ? 1 : 3) &&
        typeof x === 'number' &&
        x >= 0 &&
        x <= 0.5 &&
        args.every((a) => a === x)
      )
    if (op === 'm' || op === 'l' || op === 're') {
      if (typeof x !== 'number' || typeof y !== 'number' || this.end) return false
      if (op === 'l') {
        if (!this.start) return false
        this.end = point(matrix, x, y)
      } else {
        if (this.start) return false
        this.start = point(matrix, x, y)
        if (op === 're') {
          if (typeof w !== 'number' || typeof h !== 'number' || matrix[1] || matrix[2]) return false
          this.end = point(matrix, x + w, y + h)
        }
      }
      return true
    }
    if (op !== 'S' && op !== 'f' && op !== 'n') return false
    if (this.start && this.end && op !== 'n') {
      if (this.boxes.length >= 1024) return false
      const a = this.start,
        b = this.end
      const pad =
        1 +
        (op === 'S'
          ? this.pen * Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
          : 0)
      this.boxes.push(
        Math.min(a.x, b.x) - pad,
        Math.min(a.y, b.y) - pad,
        Math.max(a.x, b.x) + pad,
        Math.max(a.y, b.y) + pad,
      )
    }
    this.start = this.end = undefined
    return true
  }
  /** Look only at the part already validated and charged by passPaths. */
  passed(bytes: Uint8Array, matrix: Matrix) {
    this.bytes -= bytes.length
    if (this.bytes < 0) return false
    try {
      const lex = new Lexer(bytes, new Budget())
      const args: Value[] = []
      while (lex.p < bytes.length) {
        const v = lex.value()
        if (typeof v === 'number') args.push(v)
        else {
          if (!v || typeof v !== 'object' || !('op' in v) || !this.add(v.op, args, matrix))
            return false
          args.length = 0
        }
      }
      return true
    } catch {
      return false
    }
  }
  touches(rows: Word[][]) {
    const boxes = this.boxes
    if (!boxes.length) return false
    let left = 100000
    for (const row of rows)
      for (const [text, x, y, w, h] of row) {
        const amount = /^[$€£¥]?[.,]?\d/u.test(text)
        for (let i = 0; i < boxes.length; i += 4) {
          if (--left < 0) return true
          const x0 = boxes[i] ?? 0,
            y0 = boxes[i + 1] ?? 0
          const x1 = boxes[i + 2] ?? 0,
            y1 = boxes[i + 3] ?? 0
          const wide = x1 - x0,
            high = y1 - y0
          // A short stroke beside the digits needs the same check as ink over them. In a wide
          // cell it can stand far away on the same line.
          const pad =
            amount && Math.max(wide, high) <= 1.5 * Math.max(w, h) ? 2 * Math.max(w, h) : 0
          if (x0 <= x + w + pad && y0 <= y + h + pad && x1 >= x - pad && y1 >= y - pad) return true
          if (
            amount &&
            Math.max(wide, high) <= 1.5 * Math.min(w, h) &&
            (wide > high ? y0 <= y + h && y1 >= y : x0 <= x + w && x1 >= x)
          )
            return true
        }
      }
    return false
  }
}
