import { Room } from '../path.ts'
import { strokes } from './alphabet.ts'
import { type Shape, shapeOf } from './shape.ts'

// How letters look in almost every text font: the letters, their parts and openings, and where the
// bottom and the top lie when a capital H is 1 high.
type Look = readonly [
  letters: string,
  forms: string,
  low: number,
  bottom: number,
  short: number,
  top: number,
  narrow?: number,
  wide?: number,
]
const looks: readonly Look[] = [
  ['CEFGHIKLMNSTUVWXYZ', '10', -0.1, 0.07, 0.95, 1.07],
  ['ADO', '11', -0.1, 0.07, 0.95, 1.07],
  ['PR', '11 10', -0.1, 0.07, 0.95, 1.07],
  ['B', '12', -0.1, 0.07, 0.95, 1.07],
  ['J', '10', -0.38, 0.03, 0.95, 1.07],
  ['Q', '11 12 21', -0.38, 0, 0.95, 1.07],
  ['12357', '10', -0.1, 0.07, 0.92, 1.13],
  ['0', '11 12 21', -0.1, 0.07, 0.92, 1.13],
  ['469', '11', -0.1, 0.07, 0.92, 1.13],
  ['8', '12', -0.1, 0.07, 0.92, 1.13],
  ['cmnrsuvwxz', '10', -0.14, 0.03, 0.6, 0.88],
  ['aeo', '11', -0.06, 0.03, 0.6, 0.88],
  ['pq', '11', -0.46, -0.17, 0.6, 0.88],
  ['yµ', '10', -0.46, -0.17, 0.6, 0.88],
  ['g', '11 12', -0.46, -0.17, 0.6, 0.93],
  ['hkl', '10', -0.06, 0.03, 0.95, 1.17],
  ['bd', '11', -0.06, 0.03, 0.95, 1.17],
  ['f', '10', -0.46, 0.03, 0.95, 1.17],
  ['i', '20', -0.06, 0.03, 0.88, 1.17],
  ['j', '20', -0.46, -0.17, 0.88, 1.17],
  ['t', '10', -0.06, 0.03, 0.78, 1.07],
  ['!?', '20', -0.06, 0.03, 0.95, 1.15],
  ['"“”', '20', 0.45, 0.85, 0.92, 1.2],
  ["'‘’", '10', 0.45, 0.85, 0.92, 1.2],
  ['()[]{}', '10', -0.42, -0.05, 0.92, 1.2],
  ['/\\|', '10', -0.5, 0.03, 0.92, 1.5],
  ['.', '10', -0.06, 0.03, 0.05, 0.3],
  [',', '10', -0.32, -0.04, 0.03, 0.3],
  [':', '20', -0.06, 0.03, 0.5, 0.88],
  [';', '20', -0.32, -0.04, 0.5, 0.88],
  ['-', '10', 0.18, 0.55, 0.3, 0.65, 0.2, 0.95],
  ['_', '10', -0.45, -0.05, -0.38, 0],
  ['+<>×', '10', -0.2, 0.3, 0.55, 1.05],
  ['=', '20', 0.02, 0.42, 0.42, 0.86],
  ['~', '10', 0.15, 0.5, 0.38, 0.8],
  ['^', '10', 0.2, 0.75, 0.9, 1.2],
  ['*', '10 60 50', 0.3, 0.75, 0.92, 1.2],
  ['#', '11 41 44', -0.2, 0.03, 0.9, 1.2],
  ['$', '12 10 11', -0.3, -0.03, 0.98, 1.25],
  ['%', '32 22', -0.12, 0.07, 0.9, 1.15],
  ['&', '12 11 10', -0.06, 0.03, 0.9, 1.1],
  ['@', '11', -0.38, 0.03, 0.88, 1.15],
  ['`´', '10', 0.6, 0.95, 0.92, 1.28],
  ['–', '10', 0.18, 0.5, 0.3, 0.62, 0.4, 0.95],
  ['—', '10', 0.18, 0.5, 0.3, 0.62, 0.8, 1.8],
  ['•', '10', 0.02, 0.45, 0.45, 0.95, 0.25, 0.85],
  ['·', '10', 0.18, 0.48, 0.4, 0.68, 0.05, 0.3],
  ['…', '30', -0.06, 0.03, 0.05, 0.3],
  ['©', '21', -0.08, 0.2, 0.75, 1.15],
  ['®', '22 12', -0.08, 0.6, 0.75, 1.2],
  ['™', '20', 0.3, 0.7, 0.92, 1.2],
  ['°', '11', 0.38, 0.78, 0.9, 1.2],
  ['§', '11 12', -0.35, 0.03, 0.92, 1.15],
  ['¶', '10 11', -0.35, 0.03, 0.92, 1.15],
  ['±', '20 10', -0.1, 0.1, 0.7, 1.1],
  ['÷', '30', -0.05, 0.3, 0.55, 1],
  ['£€¥', '10 11', -0.06, 0.03, 0.92, 1.12],
  ['¢', '10 11', -0.28, 0.1, 0.75, 1.18],
  ['²³¹', '10', 0.3, 0.68, 0.92, 1.25],
  ['½¼¾', '10 20 30 31', -0.2, 0.03, 0.92, 1.18],
  ['ﬁ', '10 20 30', -0.46, 0.03, 0.95, 1.17],
  ['ﬂ', '10 20 11', -0.46, 0.03, 0.95, 1.17],
  ['ı', '10', -0.06, 0.03, 0.6, 0.88],
  ['«»', '20', -0.05, 0.25, 0.5, 0.85],
  ['‹›', '10', -0.05, 0.25, 0.5, 0.85],
  ['ÀÁÂÈÉÊÌÍÎÒÓÔÙÚÛÑÃÕÇŠŽÝÄÖÜËÏŸÅ', '20 21 22 30 31 10', -0.4, 0.03, 0.95, 1.6],
  ['àáâãäåçèéêëìíîïñòóôõöùúûüýÿšž', '10 20 21 22 30 31', -0.46, 0.03, 0.6, 1.3],
  ['ÆŒæœ', '11 12 10', -0.06, 0.03, 0.6, 1.07],
  ['ØøßÐ', '10 11 12 21', -0.46, 0.06, 0.6, 1.2],
]
const byLetter = new Map<string, Look>()
for (const look of looks) for (const c of look[0]) byLetter.set(c, look)
export const known = (c: string) => byLetter.has(c)
/** Accents are too different between fonts to prove anything. */
export const looksLikeSign = (c: string) =>
  c > '\x7f' && byLetter.has(c) && (!/\p{L}/u.test(c) || /[ﬁﬂ]/.test(c))

function boxFits(look: Look, shape: Shape, scale: number) {
  const [, , low, bottom, short, top, narrow = 0, wide = Infinity] = look
  const b = shape.bottom / scale,
    t = shape.top / scale,
    w = (shape.right - shape.left) / scale
  return b >= low && b <= bottom && t >= short && t <= top && w >= narrow && w <= wide
}
// The form needs a picture of the glyph. The box does not.
const fits = (look: Look, shape: Shape, scale: number) =>
  boxFits(look, shape, scale) && look[1].includes(shape.form)

/** The lowest and the highest capital H that suit a letter of this height. Low signs suit any. */
export function scales(shape: Shape, c: string): readonly [from: number, to: number] {
  const look = byLetter.get(c)
  return look && look[4] >= 0.55 ? [shape.top / look[5], shape.top / look[4]] : [0, Infinity]
}
/** The height of a capital H that suits most of the pairs. */
export function capital(pairs: readonly (readonly [Shape, string])[], low = 0, high = Infinity) {
  const ends: { at: number; step: number }[] = []
  for (const [shape, c] of pairs) {
    const look = byLetter.get(c)
    if (!look || look[4] < 0.55 || !(shape.top > 0)) continue
    const from = Math.max(low, shape.top / look[5]),
      to = Math.min(high, shape.top / look[4])
    if (from < to) ends.push({ at: from, step: 1 }, { at: to, step: -1 })
  }
  ends.sort((a, b) => a.at - b.at || b.step - a.step)
  let open = 0,
    most = 0,
    from = 0,
    to = 0
  for (const [i, { at, step }] of ends.entries()) {
    open += step
    if (open > most) {
      most = open
      from = at
      to = ends[i + 1]?.at ?? at
    }
  }
  return (from + to) / 2
}
/** A quick test before `agrees`. */
export function boxAgrees(shape: Shape, c: string, scale: number) {
  const look = byLetter.get(c)
  return look && boxFits(look, shape, scale)
}
export function agrees(shape: Shape, c: string, scale: number) {
  const look = byLetter.get(c)
  return look && fits(look, shape, scale)
}
const kinds = [/[A-Z]/, /[a-z]/, /\d/]
const kindOf = (c: string) => kinds.findIndex((kind) => kind.test(c))
const lookKinds = looks.map(([letters]) => kindOf(letters))
/**
 * How much it says that a shape agrees with one letter: 1 bit if half of all letters agree.
 * With a letter, only its own kind counts. That tells an A from other capitals.
 */
export function bits(shape: Shape, scale: number, c = '') {
  const kind = c && kindOf(c)
  let same = 0,
    all = 0
  for (const [i, look] of looks.entries()) {
    if (look[0] > '\x7f' || (c && lookKinds[i] !== kind)) continue
    all += look[0].length
    if (fits(look, shape, scale)) same += look[0].length
  }
  return Math.log2(all / Math.max(1, same))
}

const digits = new Map<string, Shape | undefined>()
/** A digit must also look more like itself than like another digit. */
export function digit(shape: Shape, c: string) {
  const width = Math.round(((shape.right - shape.left) / (shape.top - shape.bottom)) * 20) / 20
  if (!(width > 0 && width < 3)) return false
  let own = Infinity,
    other = Infinity
  for (const d of '0123456789') {
    if (!byLetter.get(d)?.[1].includes(shape.form)) continue
    for (const style of ['', 'bold', 'italic', 'bolditalic'])
      for (const serif of [false, true]) {
        const key = `${d}${width}${style}${serif}`
        const drawn = digits.has(key) ? undefined : strokes(d, width * 0.71 + 0.1, style, serif)
        if (drawn) digits.set(key, shapeOf(drawn, new Room()))
        const model = digits.get(key)
        if (!model) continue
        let distance = 0
        for (let i = 0; i < model.ink.length; i++)
          distance += Math.abs((model.ink[i] ?? 0) - (shape.ink[i] ?? 0))
        if (d === c) own = Math.min(own, distance)
        else other = Math.min(other, distance)
      }
  }
  return own <= other * 1.1
}
