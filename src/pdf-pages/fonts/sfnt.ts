import { bad, bound } from '../../readers/pdf/syntax.ts'
import { glyfFace, WorkBudget } from '../../text/outlines.ts'
import { cmap4, cmap12, lowerBound, required, Table } from '../../text/tables.ts'
import { compact } from './cff.ts'
import { gid, mac } from './names.ts'
import type { Program } from './program.ts'
import { type1 } from './type1.ts'

function mapping(table: Table, glyphs: number) {
  const format = table.u16(0)
  // Symbol and Wingdings subsets sometimes include six extra bytes in the length.
  if (format === 4) return cmap4(table, glyphs, Math.min(table.u16(2), table.length))
  if (format === 12) return cmap12(table, glyphs)
  if (format === 0) table.check(6, 256)
  if (format === 0) return (c: number) => (c >= 0 && c < 256 ? table.u8(6 + c) : 0)
  if (format === 6) {
    const first = table.u16(6),
      last = first + table.u16(8)
    table.check(10, 2 * (last - first))
    return (c: number) => (c >= first && c < last ? table.u16(10 + 2 * (c - first)) : 0)
  }
  return undefined
}

// A subset may retain only its PostScript names. Format 2 puts the
// custom names after the array of indices into the Macintosh name list.
function postNames(t: Table | undefined, count: number) {
  const names = new Map<string, number>()
  if (!t || t.length < 34 || t.u32(0) !== 0x20000 || t.u16(32) !== count || count > 8192)
    return names
  const custom: string[] = []
  let at = 34 + count * 2
  if (at > t.length) return names
  for (let id = 0; id < count; id++) {
    const index = t.u16(34 + id * 2)
    while (index >= 258 + custom.length && at < t.length && custom.length < count) {
      const length = t.u8(at++)
      if (at + length > t.length) return names
      custom.push(
        String.fromCharCode(...new Uint8Array(t.view.buffer, t.view.byteOffset + at, length)),
      )
      at += length
    }
    const n =
      index >= 258 ? custom[index - 258] : index >= 3 && index <= 97 ? mac[index + 29] : undefined
    if (n) names.set(n, id)
  }
  return names
}

function lookup(cmap: Table | undefined, count: number, post?: Table) {
  const names = postNames(post, count)
  const maps = new Map<number, (code: number) => number>()
  if (cmap) {
    const n = cmap.u16(2)
    bound(n <= 64)
    for (let i = 0; i < n; i++) {
      const key = cmap.u32(4 + i * 8)
      if (key >>> 16 !== 0 && ![0x10000, 0x30000, 0x30001, 0x3000a].includes(key)) continue
      try {
        const map = mapping(cmap.slice(cmap.u32(8 + i * 8)), count)
        if (map) maps.set(key >>> 16 ? key : 0, map)
      } catch {
        // Some subsets retain a broken secondary map.
      }
    }
  }
  const symbol = maps.get(0x30000),
    roman = maps.get(0x10000)
  const unicode = maps.get(0x3000a) ?? maps.get(0x30001) ?? maps.get(0)
  return {
    ...(unicode && { unicodeId: unicode }),
    ...(names.size && { post: names }),
    lookup(code: number, name: string, character: string, symbolic: boolean, named = false) {
      const explicit = gid(name)
      if (explicit !== undefined) return explicit
      const cp = character.codePointAt(0) ?? -1
      function direct(list: readonly (typeof symbol)[]) {
        for (const map of list) {
          if (!map) continue
          for (const base of [0, 0xf000, 0xf100, 0xf200]) {
            const id = map(base + code)
            if (id) return id
          }
        }
        return 0
      }
      // The codes of a symbolic font belong to its own map, also when the PDF names them. A
      // subset can count its codes from 1. The place of a name in another map is then wrong.
      const own = symbolic && named && direct([symbol, roman])
      if (own) return own
      if (!symbolic || named) {
        const id = unicode?.(cp) || roman?.(mac.indexOf(name))
        if (id) return id
        if (names.has(name)) return names.get(name) ?? 0
      }
      const id = direct([symbol, roman, unicode])
      if (id) return id
      return unicode?.(cp) || names.get(name) || (!maps.size ? code : 0)
    },
  }
}

// Bound each table by the next physical offset. PDF subsets often keep stale lengths.
function tables(t: Table) {
  const n = t.u16(4)
  bound(n <= 256)
  const offsets = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const at = 12 + 16 * i,
      start = t.u32(at + 8)
    if (start >= 12 + 16 * n && start < t.length) offsets.set(t.tag(at), start)
  }
  const result = new Map<string, Table>()
  for (const [key, start] of offsets) {
    let end = t.length
    for (const p of offsets.values()) if (p > start && p < end) end = p
    result.set(key, t.slice(start, end - start))
  }
  return result
}

export function program(bytes: Uint8Array, suppliedCjk = false): Program {
  bound(bytes.length <= (suppliedCjk && bytes.buffer instanceof ArrayBuffer ? 32 : 8) << 20)
  if (bytes[0] === 37 || bytes[0] === 128) return type1(bytes)
  const b =
    bytes.buffer instanceof ArrayBuffer
      ? new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      : new DataView(Uint8Array.from(bytes).buffer)
  const t = new Table(b)
  if (t.u8(0) === 1) return compact(t)
  if (t.u32(0) !== 65536 && t.tag(0) !== 'true' && t.tag(0) !== 'OTTO') bad()
  return fromTables(tables(t))
}

export function fromTables(all: Map<string, Table>): Program {
  const head = all.get('head')
  const units = head?.u16(18) ?? 1000
  const height = head && head.length >= 44 ? (head.i16(42) - head.i16(38)) / units : 0
  const metrics = all.get('hhea')?.u16(34) ?? 0
  const hmtx = all.get('hmtx')
  if (units < 16 || units > 16384) bad()
  const cff = all.get('CFF ')
  if (cff) {
    const face = compact(
      cff,
      metrics && hmtx ? (id) => hmtx.u16(Math.min(id, metrics - 1) * 4) / units : undefined,
    )
    return { ...face, height, ...lookup(all.get('cmap'), face.count) }
  }
  const maxp = required(all, 'maxp'),
    count = maxp.u16(4)
  const loca = required(all, 'loca'),
    glyf = required(all, 'glyf')
  const format = required(all, 'head').i16(50)
  if (!count || !metrics || !hmtx || metrics > count || (format !== 0 && format !== 1)) bad()
  const starts = new Uint32Array(count + 1)
  let ordered = true
  for (let i = 0; i <= count; i++) {
    const start = format ? loca.u32(i * 4) : loca.u16(i * 2) * 2
    if (start > glyf.length) bad()
    if (start < (starts[i - 1] ?? 0)) ordered = false
    starts[i] = start
  }
  const sorted = ordered ? undefined : starts.slice().sort()
  // Repeated offsets in a damaged table must not multiply the scan by the glyph count.
  let remaining = 32 << 20
  const face = glyfFace(
    (id) => {
      const start = starts[id] ?? bad()
      let end = starts[id + 1] ?? bad()
      if (sorted && start !== end)
        end = sorted[lowerBound(sorted.length, (i) => sorted[i] ?? 0, start + 1)] ?? glyf.length
      remaining -= end - start
      bound(remaining >= 0)
      return glyf.slice(start, end - start)
    },
    count,
    maxp,
    hmtx,
    metrics,
    units,
    1,
    0,
    0,
    // Older producers set the obsolete non-overlap flag.
    0xe000,
  )
  const budget = new WorkBudget()
  return {
    count,
    height,
    ...lookup(all.get('cmap'), count, all.get('post')),
    draw(id) {
      const outline = face.outline(id, budget)
      const box = face.bounds(face.metricIds[id] ?? id)
      const shift = box ? box.bearing - box.xMin : 0
      for (let i = 0; i < outline.length; i++) {
        outline.x[i] = ((outline.x[i] ?? 0) + shift) / units
        outline.y[i] = (outline.y[i] ?? 0) / units
      }
      return { outline, width: face.advance(id) / units }
    },
  }
}
