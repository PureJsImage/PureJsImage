import type { PageFont, PageGlyph } from '../font.ts'
import type { Room } from '../path.ts'
import { agrees, bits, capital, digit, known, looksLikeSign } from './looks.ts'
import { alphabets, arial, families, highest, type Order, shifted } from './orders.ts'
import type { Painter } from './procedure.ts'
import type { Program } from './program.ts'
import { blank, type Shape, shapeOf } from './shape.ts'

/** What a font keeps about its glyphs when the file does not say which letters they are. */
export interface Inside {
  readonly face: Program | undefined
  readonly composite: boolean
  /** The glyph number of each CID, two bytes each. */
  readonly mapping: Uint8Array | undefined
  /** The glyphs of the page, with the code or CID, the glyph number and the glyph name. */
  readonly used: Map<PageGlyph, { key: number; id: number | undefined; name: string }>
  /** Letters that only follow from the standard encoding, although the font has its own codes. */
  readonly guessed: Set<PageGlyph>
}
/** A glyph with the numbers that can tell its letter, and its shape if it has one. */
interface Entry {
  readonly numbers: readonly (number | undefined)[]
  readonly shape: () => Shape | undefined
}
type Entries = Map<number, Entry>
interface Rule {
  readonly by: number
  readonly letters: Order
  readonly scale: number
  readonly value: number
}
export interface Found {
  readonly how: string
  readonly letters: ReadonlyMap<PageGlyph, string>
}

/** Every glyph of an embedded font counts, also when this page does not show it. */
function outlines({ face, composite, mapping, used }: Inside, room: Room): Entries {
  const shapes = new Map<number, Shape | undefined>()
  function shape(id: number) {
    if (!shapes.has(id) && face)
      try {
        shapes.set(id, shapeOf(face.draw(id).outline, room))
      } catch {
        // One damaged glyph does not stop the others.
        shapes.set(id, undefined)
      }
    return shapes.get(id)
  }
  const entries = new Map<number, Entry>()
  const add = (key: number, id = 0) => {
    if (id && face && id < face.count)
      entries.set(key, { numbers: [id, key], shape: () => shape(id) })
  }
  const last = Math.min(highest, face?.count ?? 0)
  if (!composite)
    for (let code = 33; code < 256; code++) add(code, face?.lookup?.(code, '', '', true))
  else if (mapping)
    for (let cid = 1; cid < highest; cid++)
      add(cid, (mapping[cid * 2] ?? 0) * 256 + (mapping[cid * 2 + 1] ?? 0))
  else for (let i = 1; i < (face?.cids ? highest : last); i++) add(i, face?.cids ? face.cids[i] : i)
  for (const { key, id } of used.values()) add(key, id)
  return entries
}

/** A Type 3 font has a small program for each glyph. Its name can hold a number, as in a37 or g1F. */
async function programs(font: PageFont, { used }: Inside, painter: Painter) {
  const entries: Entries = new Map()
  const shown = used.size
  font.glyphs(Uint8Array.from({ length: 256 }, (_, i) => i))
  const size = Math.max(...[...used.keys()].map((glyph) => (glyph.issue ? 0 : glyph.width)))
  for (const [i, [{ procedure, issue }, { key, name }]] of [...used].entries()) {
    if (!procedure || (i >= shown && (issue || i > 96))) continue
    const shape = await painter(procedure, size)
    entries.set(key, {
      numbers: [
        key,
        Number(/^\D+(\d+)$/.exec(name)?.[1] ?? Number.NaN),
        Number.parseInt(/^g([\dA-F]+)$/i.exec(name)?.[1] ?? '', 16),
      ],
      shape: () => shape,
    })
  }
  return entries
}

/** Find letters from the order of the glyphs. The shapes must agree with the order. */
export async function derive(
  font: PageFont,
  inside: Inside,
  room: Room,
  painter: Painter,
): Promise<Found | undefined> {
  const entries = inside.face ? outlines(inside, room) : await programs(font, inside, painter)
  const list = [...entries.values()]
  const limits = inside.face ? [0.5, 0.9] : []
  const fits = (drawn: Shape, c: string, scale: number) =>
    agrees(drawn, c, scale) && (!/\d/.test(c) || digit(drawn, c, room))
  const rules: Rule[] = []
  /** Keep the order that explains the most glyphs. */
  function choose(orders: readonly { letters: Order }[], least: number, share: number) {
    let best: Rule | undefined,
      index = -1
    for (const [i, { letters }] of orders.entries())
      for (const by of [0, 1, 2]) {
        const pairs: [Shape, string][] = []
        for (const { numbers, shape } of list) {
          const c = letters(numbers[by] ?? Number.NaN)
          const drawn = c && c < '\x7f' && shape()
          if (drawn && drawn !== blank) pairs.push([drawn, c])
        }
        const scale = capital(pairs, ...limits)
        let value = 0,
          wrong = 0
        for (const [drawn, c] of pairs)
          if (fits(drawn, c, scale)) value += bits(drawn, scale) + (/\d/.test(c) ? 3 : 0)
          else wrong++
        value -= 6 * wrong
        if (value < least || wrong > pairs.length * share || (best && value <= best.value)) continue
        best = { by, letters, scale, value }
        index = i
      }
    if (best) rules.push(best)
    return index
  }
  let signs: readonly Order[] = []
  const family = choose(families, 12, 1 / 12)
  if (family >= 0) signs = families[family]?.signs ?? []
  else if (choose(shifted, 30, 1 / 12) < 0) for (const runs of alphabets) choose(runs, 24, 0)
  const { by, scale } = rules[0] ?? { by: 0, scale: 0 }
  // Signs come in more than one order. Two signs must agree and none may disagree.
  const above = signs.filter((order) => {
    let right = order === arial && /arial|timesnewroman/i.test(font.label ?? '') ? 2 : 0
    for (const { numbers, shape } of list) {
      const c = order(numbers[by] ?? Number.NaN)
      const drawn = c && looksLikeSign(c) && shape()
      if (!drawn || drawn === blank) continue
      if (!agrees(drawn, c, scale)) return false
      right++
    }
    return right > 1
  })
  const letters = new Map<PageGlyph, string>()
  // A font without any ink is a hidden text layer. Its letters are not spaces.
  const hidden = ![...inside.used.values()].some(({ key }) => entries.get(key)?.shape()?.top)
  for (const [glyph, { key }] of inside.used) {
    const entry = entries.get(key),
      drawn = entry?.shape()
    if (!entry || !drawn) continue
    if (drawn === blank) {
      if (!hidden) letters.set(glyph, ' ')
      continue
    }
    const choices = new Set<string>()
    for (const rule of rules) {
      const c = rule.letters(entry.numbers[rule.by] ?? Number.NaN)
      if (c && c < '\x7f' && fits(drawn, c, rule.scale)) choices.add(c)
    }
    if (!choices.size)
      for (const order of above) {
        const c = order(entry.numbers[by] ?? Number.NaN)
        if (c && c > '\x7f' && known(c) && agrees(drawn, c, scale)) choices.add(c)
      }
    const [c] = choices
    if (c && choices.size === 1) letters.set(glyph, c)
  }
  return { how: 'the glyph order of the font', letters }
}
