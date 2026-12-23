import type { File } from '../readers/pdf/file.ts'
import { inline } from '../readers/pdf/pages.ts'
import { bound, Lexer, type Stream, type Value } from '../readers/pdf/syntax.ts'
import type { Room } from './path.ts'

// Each use can have a different matrix, color and clip. Save the operands and
// operators, including inline images, and run them in the current state.
export class Procedures {
  private cache = new Map<Stream, Value[]>()

  async read(file: File, source: Stream, room: Room) {
    let values = this.cache.get(source)
    if (values) {
      file.budget.tokens -= values.length
      bound(file.budget.tokens >= 0)
      return values
    }
    const bytes = await file.data(source, false, undefined, 1 << 20)
    const lex = new Lexer(bytes, file.budget)
    lex.room = room.left
    values = []
    for (;;) {
      lex.skip()
      if (lex.p >= bytes.length) break
      const v = lex.value()
      values.push(v)
      if (v && typeof v === 'object' && 'op' in v && v.op === 'BI') values.push(inline(lex, file))
      bound(values.length <= 65536)
    }
    room.take(room.left - lex.room + bytes.length + values.length * 32 + 128)
    this.cache.set(source, values)
    return values
  }
}
