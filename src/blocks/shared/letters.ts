import type { PathPoint } from '../../svg/path.ts'
import { createSvgWorkBudget, unionCoverage } from '../../svg/raster.ts'
import { strokeContours } from '../../svg/stroke.ts'

/**
 * Letters as strokes of a pen, because the library ships no font. Each is written as itself, then
 * its strokes: `-` for straight lines, `~` for a curve and `@` for a closed curve. Two base-32
 * digits are one point, across and down. A capital letter is 12 high and stands on row 12. A curve
 * goes through the middle between its inner points, and bends towards them.
 */
const table =
  'A-0c50ac-2888|B-000c~003070763606~0646868c4c0c|C~8380000c8c89|D-000c~0030808c3c0c|E-70000c7c-0666|' +
  'F-70000c-0666|G~8380000c8c86-8656|H-000c-808c-0686|I-0040-202c-0c4c|J~60686c0c09|K-000c-8008-358c|L-000c7c|' +
  'M-0c0058a0ac|N-0c008c80|O@00909c0c|P-000c~003080873707|Q@00909c0c-69ad|R-000c~003080863606-468c|' +
  'S~83800006868c0c09|T-0080-404c|U~00080c8c8880|V-004c80|W-003c629cc0|X-008c-800c|Y-004680-464c|Z-00800c8c|' +
  'a@04747c0c-747c|b-000c@04747c0c|c~7674040c7c7a|d-707c@04747c0c|e-0878~7874040c7c7a|f~5020242c-0454|' +
  'g@04747c0c~747c7g0g0e|h-000c~080474797c|i-040c-0001|j~343d3g0g-3031|k-000c-640a-287c|l~000a0c2c|' +
  'm-040c~080454595c~5854a4a9ac|n-040c~080474797c|o@04747c0c|p-040g@04747c0c|q-747g@04747c0c|r-040c~080454|' +
  's~66640408686c0c0a|t~21292c5c-0454|u~04080c7c78-747c|v-044c84|w-042c558ca4|x-047c-740c|y-044c-842g|z-04740c7c|' +
  '0@00808c0c-1a72|1-03404c|2~030080850c-0c8c|3~0200707636~36868c0c0a|4-6c600888|5-701006~0624848c0c0a|' +
  '6@05858c0c~700108|7-00803c|8@10707616@06868c0c|9@00808707~848b1c|' +
  '.-0b0c|,-1b0e|:-0506-0b0c|;-1516-1b0e|--0757|+-0888-444c|/-0d60|(~30040b3f|)~00343b0f|[-20000e2e|]-00202e0e|' +
  '?~0300606538-3b3c|!-0008-0b0c|%@00404505@67a7ac6c-1c90|=-0585-0989|<-64086c|>-04680c|_-0e8e|\'-0003|"-0003-3033|' +
  '~-071536667485|#-301c-705c-0484-0888|&~9c232060640' +
  '70c6c97|µ-040g~04080c7c78-747c|°@00404404|²~0100404306-0646|³~00404323~23434606|×-056b-650b|±-0484-4048-0c8c|Å-0c53ac-2989@30707333|ö@04747c0c-1011-6061|ü~04080c7c78-747c-1011-6061|ä@04747c0c-747c-1011-6061|ß~0c0300606506~06667c3c'

/** Other characters for the same letter. */
const same: Readonly<Record<string, string>> = { '\u03bc': 'µ', '\u2212': '-', '\u2013': '-' }

interface Letter {
  readonly width: number
  readonly strokes: readonly { readonly points: readonly PathPoint[]; readonly closed: boolean }[]
}

const capital = 12
/** Width of the pen, and the space between two letters. */
const pen = 1.5
const between = 3.5
const space = 4

/** Follow a curve. Each piece bends towards one inner point, between the middles beside it. */
function curve(points: readonly PathPoint[], closed: boolean): PathPoint[] {
  const middle = (a: PathPoint, b: PathPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const at = (i: number) => points[(i + points.length) % points.length] ?? { x: 0, y: 0 }
  const last = points.length - 1
  const made: PathPoint[] = closed ? [] : [at(0)]
  for (let i = closed ? 0 : 1; i < (closed ? points.length : last); i++) {
    const from = !closed && i === 1 ? at(0) : middle(at(i - 1), at(i))
    const to = !closed && i === last - 1 ? at(last) : middle(at(i), at(i + 1))
    const steps = 8
    for (let step = 1; step <= steps; step++) {
      const b = step / steps
      const a = 1 - b
      made.push({
        x: a * a * from.x + 2 * a * b * at(i).x + b * b * to.x,
        y: a * a * from.y + 2 * a * b * at(i).y + b * b * to.y,
      })
    }
  }
  return made
}

function readLetters() {
  const letters = new Map<string, Letter>([[' ', { width: space, strokes: [] }]])
  for (const entry of table.trim().split('|')) {
    const [name = ''] = entry
    let width = 0
    const strokes = Array.from(
      entry.slice(1).matchAll(/([-~@])([\da-v]+)/gu),
      ([, kind, digits = '']) => {
        const points = Array.from(digits.matchAll(/../gu), ([pair]) => ({
          x: Number.parseInt(pair[0] ?? '', 32),
          y: Number.parseInt(pair[1] ?? '', 32),
        }))
        width = Math.max(width, ...points.map(({ x }) => x))
        const closed = kind === '@'
        return { points: kind === '-' ? points : curve(points, closed), closed }
      },
    )
    if (name) letters.set(name, { width, strokes })
  }
  return letters
}
let known: ReadonlyMap<string, Letter> | undefined

export const letters = () => {
  known ??= readLetters()
  return known
}

export function letterOf(char: string) {
  return letters().get(same[char] ?? char)
}
export const advance = (letter: Letter, size: number) => ((letter.width + between) * size) / capital

/** Draw a letter once at this size. The margin includes the round ends of the strokes. */
export function glyph(letter: Letter, size: number) {
  const scale = size / capital
  const margin = Math.ceil((scale * pen) / 2)
  const shapes = letter.strokes.map(({ points, closed }) => ({
    evenOdd: false,
    contours: strokeContours(
      [points.map(({ x, y }) => ({ x: margin + x * scale, y: margin + y * scale }))],
      pen * scale,
      new Set(closed ? [0] : []),
      style,
    ),
  }))
  return unionCoverage(
    shapes,
    Math.ceil(letter.width * scale) + 2 * margin,
    lineHeight(size),
    createSvgWorkBudget(),
  )
}
export const lineHeight = (size: number) =>
  Math.ceil((size * 16) / capital) + 2 * Math.ceil((size * pen) / 2 / capital)
const style = {
  cap: 'round',
  join: 'round',
  miterLimit: 4,
  dash: new Float64Array(0),
  offset: 0,
} as const
