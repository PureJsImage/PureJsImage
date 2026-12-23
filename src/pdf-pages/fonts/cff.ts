import { bad, bound } from '../../readers/pdf/syntax.ts'
import { cffData } from '../../text/cff-data.ts'
import { emptyOutline, WorkBudget } from '../../text/outlines.ts'
import type { Table } from '../../text/tables.ts'
import { type2Glyph } from '../../text/type2.ts'
import { expertCodes, expertSet, expertSubset, sids, standard } from './names.ts'
import type { Program } from './program.ts'

export function compact(t: Table, advance?: (id: number) => number): Program {
  const budget = new WorkBudget()
  const ids = new Uint16Array(65536)
  const data = cffData(t, undefined, 1, budget, ids)
  const {
    programs: { count },
    top,
    strings,
    cid,
  } = data
  if (!count) bad()
  const charset = top.get(15)?.[0] ?? 0
  const names = new Map<string, number>()
  const cids = new Uint16Array(cid ? 65536 : 0)
  const codes: string[] = []
  const byId: string[] = []
  function label(sid: number) {
    if (sid < 391) return sids[sid] ?? bad()
    const entry = strings.get(sid - 391)
    bound(entry.length <= 256)
    return String.fromCharCode(
      ...new Uint8Array(entry.view.buffer, entry.view.byteOffset, entry.length),
    )
  }
  if (cid) {
    for (let i = 1; i < count; i++) cids[ids[i] ?? 0] = i
  } else {
    bound(count <= 8192)
    const charsetIds = charset === 1 ? expertSet : charset === 2 ? expertSubset : ids
    for (let i = 0; i < count; i++) {
      const n = label(charset === 0 ? i : (charsetIds[i] ?? bad()))
      names.set(n, i)
      byId.push(n)
    }
    let at = top.get(16)?.[0] ?? 0
    if (at === 0) Object.assign(codes, standard)
    else if (at === 1) Object.assign(codes, expertCodes)
    else {
      const format = t.u8(at++),
        n = t.u8(at++)
      if ((format & 127) > 1) bad()
      let id = 1
      for (let i = 0; i < n; i++) {
        const first = t.u8(at++),
          last = first + (format & 1 ? t.u8(at++) : 0)
        for (let code = first; code <= last; code++) codes[code] = byId[id++] ?? bad()
      }
      if (format & 128) {
        const extra = t.u8(at++)
        for (let i = 0; i < extra; i++) {
          codes[t.u8(at++)] = label(t.u16(at))
          at += 2
        }
      }
    }
  }
  return {
    count,
    names,
    encoding: codes,
    ...(cid ? { cids } : {}),
    draw(id) {
      const { length, delta } = type2Glyph(data, id, budget)
      const outline = emptyOutline(length)
      type2Glyph(data, id, budget, outline)
      const fd = data.font(id)
      const width =
        advance?.(id) ??
        fd.a * (delta === undefined ? (fd.widths?.[0] ?? 0) : (fd.widths?.[1] ?? 0) + delta)
      return { outline, width }
    },
  }
}
