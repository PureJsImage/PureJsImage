import { type Budget, bad, bound, Input, unsupported } from './core.ts'

interface Header {
  id: number
  type: number
  refs: number[]
  page: number
  length: number
}
export interface Segment extends Header {
  data: Uint8Array
}

function header(b: Budget, r: Input): Header {
  bound(--b.segments >= 0)
  const id = r.u32(),
    flags = r.byte(),
    first = r.byte()
  let count = first >> 5
  if (count === 7) {
    r.pos--
    count = r.u32() & 0x1fffffff
    r.take(Math.ceil((count + 1) / 8))
  } else if (count > 4) bad('a reserved reference count')
  b.references -= count
  bound(b.references >= 0)
  const refs: number[] = []
  for (let i = 0; i < count; i++) {
    const ref = id <= 256 ? r.byte() : id <= 65536 ? r.u16() : r.u32()
    if (ref >= id) bad('a forward segment reference')
    refs.push(ref)
  }
  const page = flags & 64 ? r.u32() : r.byte()
  return { id, type: flags & 63, refs, page, length: r.u32() }
}
function body(r: Input, h: Header): Segment {
  let length = h.length
  if (length === 0xffffffff) {
    if (h.type !== 38) bad('a missing segment length')
    const mmr = (r.data[r.pos + 17] ?? 0) & 1
    let i = r.pos + 18
    if (!mmr) i += (r.data[r.pos + 17] ?? 0) & 6 ? 2 : 8
    while (
      i + 6 <= r.data.length &&
      (r.data[i] !== (mmr ? 0 : 255) || r.data[i + 1] !== (mmr ? 0 : 172))
    )
      i++
    length = i + 6 - r.pos
  }
  return { ...h, data: r.take(length) }
}

export function segments(b: Budget, data: Uint8Array, globals = false) {
  const r = new Input(data)
  const standalone = !globals && data[0] === 151 && data[1] === 74
  let sequential = true
  if (standalone) {
    for (const byte of [151, 74, 66, 50, 13, 10, 26, 10])
      if (r.byte() !== byte) bad('a damaged file header')
    const flags = r.byte()
    if (flags & 252) unsupported('extended file flags')
    sequential = !!(flags & 1)
    if (!(flags & 2)) r.u32()
  }
  const pending: Header[] = [],
    result: Segment[] = []
  let end = false
  while (r.pos < data.length) {
    if (!standalone && data.length - r.pos <= 2 && [10, 13].includes(data[r.pos] ?? 0)) {
      r.pos++
      continue
    }
    const h = header(b, r)
    if (globals && h.page) bad('a page in the global stream')
    if (sequential) result.push(body(r, h))
    else pending.push(h)
    if (h.type === 51) {
      end = true
      break
    }
  }
  // A sequential file can stop after its last segment. The other layout needs the end of its headers.
  if (standalone && !sequential && !end) bad('no end of file segment')
  for (const h of pending) result.push(body(r, h))
  if (r.pos !== data.length) bad('trailing data')
  return result
}
