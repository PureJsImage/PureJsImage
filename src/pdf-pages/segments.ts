import type { Matrix } from '../readers/pdf/pages.ts'
import { bound, type Lexer } from '../readers/pdf/syntax.ts'
import type { Contour } from './map.ts'
import { type Path, point, type Room } from './path.ts'

const numbers = new Float64Array(6)
/** How many numbers each path operator has. */
const sizes = new Int8Array(256).fill(-1)
sizes[109] = 2 // m
sizes[108] = 2 // l
sizes[99] = 6 // c
sizes[118] = 4 // v
sizes[121] = 4 // y
sizes[104] = 0 // h

/**
 * Draw path operators until another one comes, and return how many. Maps have millions of them.
 * This does the same as the main loop of a page, with the same limits, in one small loop.
 * `lines` counts the lines that a map can still have.
 */
export function segments(
  lex: Lexer,
  path: Path,
  m: Matrix,
  flat: number,
  room: Room,
  lines: { left: number },
  contour?: Contour,
) {
  const { b, budget } = lex
  let count = 0
  for (; count < 4096; count++) {
    const start = lex.p,
      { bytes } = budget
    let n = 0
    lex.skip()
    for (; n < 6; n++) {
      const x = lex.number()
      if (x === undefined) break
      numbers[n] = x
      lex.skip()
    }
    const op = b[lex.p] ?? 0
    if (sizes[op] !== n || !lex.ends(lex.p + 1)) {
      // The main loop reads these numbers again.
      lex.p = start
      budget.bytes = bytes
      break
    }
    lex.p++
    budget.charge(1)
    const at = (i: number) => point(m, Number(numbers[i]), Number(numbers[i + 1]))
    if (contour && op === 108) {
      bound(--lines.left >= 0)
      if (contour.line(path, at(0))) path.take(room, 64)
      continue
    }
    budget.tokens -= n + 1
    lex.room -= 48 * (n + 1)
    bound(budget.tokens >= 0 && lex.room >= 0)
    if (op === 104) path.close()
    else if (op === 109) {
      path.take(room, 128)
      path.move(at(0))
    } else if (op === 108) {
      path.take(room, 64)
      path.line(at(0))
    } else if (op === 99) path.curve(at(0), at(2), at(4), flat, room)
    else if (op === 118) path.curve(path.current(), at(0), at(2), flat, room)
    else path.curve(at(0), at(2), at(2), flat, room)
  }
  return count
}
