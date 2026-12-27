import type { File } from '../readers/pdf/file.ts'
import { type Dict, name, stream, type Value } from '../readers/pdf/syntax.ts'
import type { Leaf } from './program.ts'

interface Stored {
  readonly file: File
  readonly root: Dict
  readonly leaves: readonly Leaf[]
}

/** The files behind opened pages, for `equalPages`. */
export const opened = new WeakMap<object, () => Stored | undefined>()

const keys = (list: string) => new Set(list.split(' '))
/** Entries of a stream that change nothing on the page. The names of fonts and pictures are free. */
const unseen = keys('LastModified Length Metadata PieceInfo StructParent StructParents')
/** The same for a link or a note: what a click does, times, and ways to other objects. */
const unseenNote = keys('A AA Dest LastModified M NM P Popup StructParent')
const none = keys('')
/** A page with more values, or deeper ones, is drawn instead. */
const mostValues = 200_000
const mostDepth = 100
const mostBytes = 256 << 20

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Programs give an embedded font a new prefix each time, such as `ABCDEF+`. */
const plain = (text?: string) => text?.replace(/^[A-Z]{6}\+/u, '')

/**
 * Says for a page of each file if they are stored with the same commands, fonts and pictures. Such
 * pages look the same without a drawing. It never says so when it is not certain.
 */
export function equalPages(one: object, two: object) {
  const [a, b] = [opened.get(one)?.(), opened.get(two)?.()]
  /** Objects that are equal in both files. */
  const known = new Set<string>()
  return async (from: number, page: number): Promise<boolean> => {
    const [old, next] = [a?.leaves[from - 1], b?.leaves[page - 1]]
    if (!a || !b || !old || !next) return false
    // An object can contain itself. It is equal when nothing inside it differs, so its result
    // counts for other pages only when the whole page is equal.
    const now = new Set<string>()
    let left = mostValues
    const same = async (
      x: Value | undefined,
      y: Value | undefined,
      depth = 0,
      skipped = none,
    ): Promise<boolean> => {
      if (--left < 0 || depth > mostDepth) return false
      if (x && y && typeof x === 'object' && typeof y === 'object' && 'ref' in x && 'ref' in y) {
        const key = `${x.ref} ${x.gen} ${y.ref} ${y.gen}`
        if (known.has(key) || now.has(key)) return true
        now.add(key)
      }
      const [v, w] = [a.file.get(x), b.file.get(y)]
      if (typeof v !== 'object' || typeof w !== 'object' || !v || !w) return v === w
      if (v instanceof Uint8Array || w instanceof Uint8Array)
        return (
          v instanceof Uint8Array &&
          w instanceof Uint8Array &&
          sameBytes(await a.file.string(v), await b.file.string(w))
        )
      if (Array.isArray(v) || Array.isArray(w)) {
        if (!Array.isArray(v) || !Array.isArray(w) || v.length !== w.length) return false
        for (const [i, item] of v.entries())
          if (!(await same(item, w[i], depth + 1, skipped))) return false
        return true
      }
      if (v instanceof Map || w instanceof Map) {
        if (!(v instanceof Map && w instanceof Map)) return false
        for (const key of new Set([...v.keys(), ...w.keys()]))
          if (!skipped.has(key) && !(await same(v.get(key), w.get(key), depth + 1))) return false
        return true
      }
      const [s, t] = [stream(v), stream(w)]
      if (!s || !t) return name(v) !== undefined && plain(name(v)) === plain(name(w))
      if (!(await same(s.dict, t.dict, depth + 1, unseen))) return false
      return sameBytes(
        await a.file.data(s, 'rows', undefined, mostBytes),
        await b.file.data(t, 'rows', undefined, mostBytes),
      )
    }
    const numbers = ({ size, matrix }: Leaf) => [...size, ...matrix].join()
    const entries = ({ node, res }: Leaf, root: Dict): Value[] => [
      ...['Contents', 'Group'].map((key) => node.get(key) ?? null),
      res,
      ...['OCProperties', 'AcroForm'].map((key) => root.get(key) ?? null),
    ]
    try {
      if (numbers(old) !== numbers(next)) return false
      if (!(await same(entries(old, a.root), entries(next, b.root)))) return false
      if (!(await same(old.node.get('Annots'), next.node.get('Annots'), 0, unseenNote)))
        return false
    } catch {
      // The drawing says what is wrong with the file.
      return false
    }
    for (const key of now) known.add(key)
    return true
  }
}
