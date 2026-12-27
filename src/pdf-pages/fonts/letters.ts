import { throwIfAborted } from '../../abort.ts'
import type { Outline } from '../../text/outlines.ts'
import type { Turns } from '../../turns.ts'
import type { PageFont, PageGlyph } from '../font.ts'
import { Room } from '../path.ts'
import { agrees, bits, boxAgrees, capital, digit, known, looksLikeSign, scales } from './looks.ts'
import { family as plainName } from './metrics.ts'
import { gid, symbolText } from './names.ts'
import { alphabets, arial, type Family, families, highest, type Order, shifted } from './orders.ts'
import type { Painter } from './procedure.ts'
import type { Program } from './program.ts'
import { blank, outlineBytes, type Shape, shapeOf } from './shape.ts'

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
  const add = (key: number, id = 0, original?: number) => {
    if (id && face && id < face.count)
      entries.set(key, {
        numbers: original !== undefined ? [id, key, original] : id === key ? [id] : [id, key],
        shape: () => shape(id),
      })
  }
  const last = Math.min(highest, face?.count ?? 0)
  if (!composite) {
    for (let code = 33; code < 256; code++) add(code, face?.lookup?.(code, '', '', true))
    // Glyphs without a code still show the order. No code is negative.
    for (let i = 1; i < last; i++) add(-i, i)
  } else if (mapping)
    for (let cid = 1; cid < highest; cid++)
      add(cid, (mapping[cid * 2] ?? 0) * 256 + (mapping[cid * 2 + 1] ?? 0))
  else for (let i = 1; i < (face?.cids ? highest : last); i++) add(i, face?.cids ? face.cids[i] : i)
  for (const { key, id, name } of used.values()) {
    // A subset can renumber both codes and glyphs but keep the old number in a name like g53.
    // Test that order against the outlines too. A number alone says nothing about a letter.
    const original = name && face?.names?.get(name) === id ? gid(name) : undefined
    add(key, id, original)
    // The first glyph stands for codes without a letter. It is often empty.
    if (id === 0 && shape(0) === blank) entries.set(key, { numbers: [], shape: () => blank })
  }
  return entries
}

const extra = 96
/** A Type 3 font has a small program for each glyph. Its name can hold a number, as in a37 or g1F. */
async function programs(font: PageFont, { used }: Inside, painter: Painter) {
  const entries: Entries = new Map()
  const shown = used.size
  font.glyphs(Uint8Array.from({ length: 256 }, (_, i) => i))
  const size = Math.max(...[...used.keys()].map((glyph) => (glyph.issue ? 0 : glyph.width)))
  for (const [i, [{ procedure, issue }, { key, name }]] of [...used].entries()) {
    if (!procedure) continue
    // Glyphs that the page does not show help to prove an order. A part of them is enough.
    const shape = i < shown || (!issue && i <= extra) ? await painter(procedure, size) : undefined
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

/** Bits that prove an order without other evidence. A digit needs as much. */
const certain = 10
const plain = (drawn: Shape | undefined): drawn is Shape => !!drawn && drawn !== blank
const fits = (drawn: Shape, c: string, scale: number) =>
  agrees(drawn, c, scale) && (!/\d/.test(c) || digit(drawn, c))

/** Find letters from the order of the glyphs. The shapes must agree with the order. */
function derive(
  font: PageFont,
  { face, used, guessed }: Inside,
  entries: Entries,
  trusted: Set<Family>,
  room: Room,
) {
  // The capital letters of a font file take 0.5 to 0.9 of its size. Type 3 has no rule.
  const [smallest, largest] = face ? [0.5, 0.9] : [0, Infinity]
  const rules: Rule[] = []
  let family: Family | undefined
  // The glyph with each number, for each kind of number.
  const places = [0, 1, 2].map((by) => {
    const place = new Map<number, Entry>()
    for (const entry of entries.values()) {
      const n = entry.numbers[by]
      if (n !== undefined && !place.has(n)) place.set(n, entry)
    }
    return place
  })
  /** Keep the order that explains the most glyphs. At an unknown place, its letters must differ. */
  function choose(orders: readonly Family[], least: number, share: number, anywhere = false) {
    let best: Rule | undefined
    for (const [by, place] of places.entries()) {
      if (!place.size) continue
      for (const order of orders) {
        const pairs: [Shape, string][] = []
        // A program can close the gaps of the letters that it leaves out. Then all later letters
        // are wrong. A gap shows that it does not. Without a gap, the order must be complete.
        let gaps = 0,
          open = 0,
          end = '',
          low = smallest,
          high = largest
        for (let n = Math.max(1, order.from); n <= order.to; n++) {
          const c = order.letters(n)
          if (!c || c > '\x7e') continue
          const entry = place.get(n),
            drawn = entry?.shape()
          if (!entry || drawn === blank) {
            open++
            continue
          }
          // At an unknown place, the numbers before the first letter can belong to other signs.
          if (end || !anywhere) gaps += open
          open = 0
          end = c
          // A glyph that cannot be drawn is no gap.
          if (!drawn) continue
          pairs.push([drawn, c])
          if (share) continue
          // If no letter can be wrong, one size must suit all of them. Few places get past this.
          const [from, to] = scales(drawn, c)
          low = Math.max(low, from)
          high = Math.min(high, to)
          if (low > high * 1.000001) break
        }
        // Reading a letter takes a few nanoseconds, and comparing the letters takes much longer.
        room.spend((order.to - order.from) / 8 + pairs.length)
        if (low > high * 1.000001) continue
        if (!pairs.length || (!gaps && !/[~Zz9]/.test(end))) continue
        const scale = capital(pairs, smallest, largest)
        const most = gaps > 1 ? pairs.length * share : Math.min(gaps ? 0 : 1, pairs.length * share)
        let value = 0,
          wrong = 0
        for (const [drawn, c] of pairs) if (!boxAgrees(drawn, c, scale)) wrong++
        if (wrong > most) continue
        wrong = 0
        // Only one digit has the form of an 8, so its test against the other digits proves nothing.
        for (const [drawn, c] of pairs) {
          if (fits(drawn, c, scale))
            value += bits(drawn, scale, anywhere ? c : '') + (/[0-79]/.test(c) ? 2 : 0)
          else if (++wrong > most) break
        }
        value -= 6 * wrong
        if (value < least || wrong > most || (best && value <= best.value)) continue
        best = { by, letters: order.letters, scale, value }
        family = order
      }
    }
    if (best) rules.push(best)
    return best
  }
  // An order that another font of the page has proven needs fewer letters.
  if (
    !choose(families, certain, 1 / 12) &&
    !choose([...trusted], 5, 0) &&
    !choose(shifted, 20, 1 / 12, true)
  )
    for (const runs of alphabets) choose(runs, 22, 0, true)
  const { by, scale } = rules[0] ?? { by: 0, scale: 0 }
  // Signs come in more than one order. Two signs must agree and none may disagree.
  const above = (family?.signs ?? []).filter((order) => {
    let right = order === arial && /arial|timesnewroman/i.test(font.label ?? '') ? 2 : 0
    for (const { numbers, shape } of entries.values()) {
      const c = order(numbers[by] ?? Number.NaN)
      const drawn = c && looksLikeSign(c) && shape()
      if (!drawn || !plain(drawn)) continue
      if (!agrees(drawn, c, scale)) return false
      right++
    }
    return right > 1
  })
  // Too few letters can prove no order. Keep the guesses if the shapes allow all of them.
  const guesses: [Shape, string][] = []
  if (!rules.length)
    for (const { text = '', code } of guessed) {
      const drawn = entries.get(code)?.shape()
      if (plain(drawn)) guesses.push([drawn, text])
    }
  const size = capital(guesses, smallest, largest)
  const allowed = guesses.every(([drawn, c]) => fits(drawn, c, size))
  const letters = new Map<PageGlyph, string>()
  // Many glyphs without any ink are a hidden text layer. Its letters are not spaces.
  const hidden =
    used.size > 1 && ![...used.values()].some(({ key }) => plain(entries.get(key)?.shape()))
  for (const [glyph, { key }] of used) {
    const entry = entries.get(key),
      drawn = entry?.shape(),
      guess = guessed.has(glyph) ? glyph.text : undefined
    if (!entry || !drawn) continue
    if (!plain(drawn)) {
      // An empty glyph without a width is no space between words.
      if (!hidden || guess === ' ') letters.set(glyph, Math.abs(glyph.width) < 0.05 ? '' : ' ')
      continue
    }
    const choices = new Set<string>()
    for (const rule of rules) {
      const c = rule.letters(entry.numbers[rule.by] ?? Number.NaN)
      if (!c || c > '\x7f' || !fits(drawn, c, rule.scale)) continue
      if (rule.value >= certain || !/\d/.test(c)) choices.add(c)
    }
    if (!choices.size)
      for (const order of above) {
        const c = order(entry.numbers[by] ?? Number.NaN)
        if (c && c > '\x7f' && known(c) && agrees(drawn, c, scale)) choices.add(c)
      }
    if (!rules.length && guess && allowed) choices.add(guess)
    const [c] = choices
    if (c && choices.size === 1) letters.set(glyph, c)
  }
  return { letters, family }
}

/** The font file of Symbol from Microsoft always has the same 192 glyphs in the order of the codes. */
function pictures({ label = '' }: PageFont, { face, composite, used }: Inside) {
  const letters = new Map<PageGlyph, string>()
  const style = plainName(label)
  if (!composite || style !== 'symbol' || face?.count !== 192) return letters
  for (const [glyph, { id = 0 }] of used) {
    const text = id > 2 && symbolText(style, id + (id < 98 ? 29 : 63))
    if (text) letters.set(glyph, text)
  }
  return letters
}

function outlineOf({ face }: Inside, id: number | undefined) {
  try {
    return id ? face?.draw(id).outline : undefined
  } catch {
    // A damaged glyph has no twin.
    return
  }
}
interface Model {
  readonly font: PageFont
  readonly outline: Outline
  readonly text: string
}
/** The outlines of all letters on the page that the file names, by their number of points. */
function named(fonts: ReadonlySet<PageFont>, insides: WeakMap<PageFont, Inside>, room: Room) {
  const models = new Map<number, Model[]>()
  for (const font of fonts) {
    const inside = insides.get(font)
    for (const [glyph, { id }] of inside?.used ?? []) {
      const { text } = glyph
      if (!text || glyph.issue || inside?.guessed.has(glyph) || /[\p{C}\ufffd]/u.test(text))
        continue
      const outline = inside && outlineOf(inside, id)
      if (!outline?.length) continue
      room.take(outlineBytes(outline))
      const list = models.get(outline.length) ?? []
      list.push({ font, outline, text })
      models.set(outline.length, list)
    }
  }
  return models
}

/** Glyphs with the same outline are the same letter if almost all letters of the font have a twin. */
function twins(
  font: PageFont,
  inside: Inside,
  lost: ReadonlySet<PageGlyph>,
  models: ReadonlyMap<number, readonly Model[]>,
  room: Room,
) {
  const letters = new Map<PageGlyph, string>()
  let open = 0
  for (const glyph of lost) {
    const drawn = outlineOf(inside, inside.used.get(glyph)?.id)
    if (!drawn?.length) continue
    open++
    const list = models.get(drawn.length) ?? []
    room.spend(1 + list.length / 16)
    const found = new Set<string>()
    for (const model of list)
      if (model.font !== font && !found.has(model.text) && same(drawn, model.outline))
        found.add(model.text)
    const [text] = found
    if (text && found.size === 1) letters.set(glyph, text)
  }
  // Latin, Greek and Cyrillic share some shapes. A font in another script has few twins.
  return letters.size > 4 && letters.size >= open * 0.75 ? letters : new Map<PageGlyph, string>()
}
function same(a: Outline, b: Outline) {
  let left = 0
  for (let i = 0; i < a.length; i++) {
    // The points count from the origin of the glyph. Copies can start at another place.
    const shift = (a.x[i] ?? 0) - (b.x[i] ?? 0)
    if (!i) left = shift
    if (
      a.flags[i] !== b.flags[i] ||
      Math.abs(shift - left) > 0.002 ||
      Math.abs((a.y[i] ?? 0) - (b.y[i] ?? 0)) > 0.002
    )
      return false
  }
  return true
}

interface Open {
  readonly font: PageFont
  readonly glyph: PageGlyph
}
/** Ask the fonts of a page for the letters that the file does not name. */
export async function identify(
  open: ReadonlyMap<{ text: string }, Open>,
  fonts: ReadonlySet<PageFont>,
  insides: WeakMap<PageFont, Inside>,
  painter: Painter,
  warn: (message: string) => void,
  { steps, bytes }: Room,
  turns: Turns,
) {
  // Letters that are still open when this room is used up stay unknown.
  const room = new Room(steps, bytes)
  const lost = new Map<PageFont, Set<PageGlyph>>()
  for (const { font, glyph } of open.values())
    lost.set(font, (lost.get(font) ?? new Set()).add(glyph))
  const results = new Map<PageGlyph, { text: string; from?: string }>()
  const trusted = new Set<Family>()
  const waiting: [PageFont, Inside, Entries, ReadonlyMap<PageGlyph, string>, number][] = []
  const keep = (font: PageFont, letters: ReadonlyMap<PageGlyph, string>, from?: string) => {
    for (const [glyph, text] of letters)
      if (lost.get(font)?.delete(glyph)) results.set(glyph, { text, ...(from && { from }) })
  }
  const order = 'the glyph order of the font'
  for (const font of lost.keys()) {
    if (turns.due) await turns.next()
    const inside = insides.get(font)
    if (!inside) continue
    keep(font, pictures(font, inside), order)
    if (!lost.get(font)?.size) continue
    try {
      const entries = inside.face ? outlines(inside, room) : await programs(font, inside, painter)
      const { letters, family } = derive(font, inside, entries, trusted, room)
      if (family && families.includes(family)) trusted.add(family)
      if (family) keep(font, letters, order)
      else waiting.push([font, inside, entries, letters, trusted.size])
    } catch {
      throwIfAborted(turns.signal)
      // The letters of this font stay unknown. The page is still good.
    }
  }
  let models: ReturnType<typeof named> | undefined
  for (const [font, inside, entries, first, proven] of waiting) {
    if (turns.due) await turns.next()
    let letters = first
    try {
      // A later font can have proven an order that this font also follows.
      if (trusted.size > proven) {
        const again = derive(font, inside, entries, trusted, room)
        if (again.family) keep(font, again.letters, order)
        letters = again.letters
      }
      const open = lost.get(font)
      if (open?.size) {
        models ??= named(fonts, insides, room)
        keep(font, twins(font, inside, open, models, room), 'equal letters in another font')
      }
    } catch {
      // The room is used up. Keep what is known.
    }
    keep(font, letters)
  }
  for (const [letter, { font, glyph }] of open) {
    const { text = '�', from } = results.get(glyph) ?? {},
      label = font.label ?? 'unnamed'
    if (text === '�') warn(`Unknown letter in ${label}. Export with ToUnicode.`)
    else if (!from && text.trim())
      warn(`Check the character map in ${label}. Export with ToUnicode.`)
    else if (text.trim() && text !== letter.text)
      warn(`Letters of ${label} come from ${from}. Check a number in the drawing.`)
    letter.text = text
  }
}
