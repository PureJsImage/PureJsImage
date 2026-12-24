// Fonts with the built-in letters of the library, so that a test knows how each glyph looks.
import { strokes } from '../../src/pdf-pages/fonts/alphabet.ts'

const words = (...values: number[]) => values.flatMap((v) => [(v >> 8) & 255, v & 255])
const longs = (...values: number[]) => values.flatMap((v) => words(v >>> 16, v))

/** The outlines of a letter as lines between whole numbers. One em is 1000. */
export function contours(text: string) {
  const drawn = text ? strokes(text, 0.6, '') : undefined
  const parts: [number, number][][] = []
  if (!drawn) return parts
  const { x, y, flags, length } = drawn
  for (let from = 0; from < length; ) {
    let to = from
    while (to < length - 1 && !((flags[to] ?? 0) & 2)) to++
    const at = (i: number) => {
      const j = from + ((i - from) % (to - from + 1))
      return [x[j] ?? 0, y[j] ?? 0] as const
    }
    const part: [number, number][] = []
    // Text fonts put the ends of the pen on the baseline.
    const add = (px: number, py: number) =>
      part.push([Math.round(px * 1000), py < 0 && py > -0.06 ? 0 : Math.round(py * 1000)])
    for (let i = from; i <= to; i++) {
      if ((flags[i] ?? 0) & 1) {
        add(...at(i))
        continue
      }
      // Two control points of a cubic curve stand between two points of the letter.
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
      for (const t of [0.25, 0.5, 0.75]) {
        const s = 1 - t
        const mix = (k: 0 | 1) =>
          s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]
        add(mix(0), mix(1))
      }
      i++
    }
    parts.push(part)
    from = to + 1
  }
  return parts
}

function glyph(text: string) {
  const parts = text === 'point' ? [[[0, 0] as const]] : contours(text)
  if (!parts.length) return []
  const points = parts.flat()
  const xs = points.map(([x]) => x),
    ys = points.map(([, y]) => y)
  let end = -1
  const data = words(
    parts.length,
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
    ...parts.map((part) => {
      end += part.length
      return end
    }),
    0,
  )
  data.push(...points.map(() => 1))
  for (const list of [xs, ys]) {
    let last = 0
    for (const value of list) {
      data.push(...words(value - last))
      last = value
    }
  }
  if (data.length & 1) data.push(0)
  return data
}

/** One character map: the platform, its encoding, the first code, and a glyph for each code. */
type CodeMap = readonly [platform: number, encoding: number, first: number, ids: readonly number[]]
function characterMap(maps: readonly CodeMap[]) {
  const head = words(0, maps.length),
    body: number[] = []
  for (const [platform, encoding, first, ids] of maps) {
    head.push(...words(platform, encoding), ...longs(4 + maps.length * 8 + body.length))
    // Format 6 is a plain list of glyph numbers.
    body.push(...words(6, 10 + ids.length * 2, 0, first, ids.length, ...ids))
  }
  return [...head, ...body]
}

/** A TrueType font. An empty text is an empty glyph. */
export function letterFont(texts: readonly string[], maps: readonly CodeMap[] = []) {
  const glyf: number[] = [],
    loca: number[] = []
  for (const text of texts) {
    loca.push(glyf.length)
    glyf.push(...glyph(text))
  }
  loca.push(glyf.length)
  const count = texts.length
  const tables: Record<string, number[]> = {
    glyf,
    head: [
      ...longs(0x10000, 0x10000, 0, 0x5f0f3cf5),
      ...words(0, 1000),
      ...Array<number>(16).fill(0),
      ...words(0, -300, 1000, 1000, 0, 8, 2, 1, 0),
    ],
    hhea: [
      ...longs(0x10000),
      ...words(800, -200, 0, 600, 0, 0, 600, 1, 0, 0, 0, 0, 0, 0, 0, count),
    ],
    hmtx: texts.flatMap((text) =>
      words(600, Math.min(0, ...contours(text).map((part) => Math.min(...part.map(([x]) => x))))),
    ),
    loca: longs(...loca),
    maxp: [...longs(0x10000), ...words(count, 999, 99, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)],
  }
  if (maps.length) tables.cmap = characterMap(maps)
  const entries = Object.entries(tables)
  const head = [...longs(0x10000), ...words(entries.length, 64, 2, 32)]
  const body: number[] = []
  for (const [tag, data] of entries) {
    head.push(...Array.from(tag, (c) => c.charCodeAt(0)))
    head.push(...longs(0, 12 + entries.length * 16 + body.length, data.length))
    for (const byte of data) body.push(byte)
    while (body.length & 3) body.push(0)
  }
  return Uint8Array.from([...head, ...body])
}
