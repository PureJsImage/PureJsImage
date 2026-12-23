import { paint } from '../readers/pdf/colors.ts'
import { bad, type Dict, Lexer, name, type Value } from '../readers/pdf/syntax.ts'
import type { Annotation } from './annotations.ts'
import type { PageGlyph } from './font.ts'
import { strokes } from './fonts/alphabet.ts'
import { rectangle } from './path.ts'
import { numeric, resource } from './state.ts'

export interface Row {
  x: number
  y: number
  spacing: number
  rgb: number
  glyphs: PageGlyph[]
}

export interface Style {
  font: string
  size: number
  rgb: number
  q: number
}

// DA is a short sequence of graphics settings. Never run it as page content.
export async function appearance(a: Annotation, da: Value, q: Value) {
  const { file } = a.page
  const style: Style = { font: 'Helv', size: 0, rgb: 0, q: numeric(q ?? 0) }
  if (!(da instanceof Uint8Array)) return style
  if (da.length > 4096) bad()
  const lex = new Lexer(await file.string(da), file.budget)
  const args: Value[] = []
  for (;;) {
    lex.skip()
    if (lex.p >= lex.b.length) break
    const v = lex.value()
    if (v && typeof v === 'object' && 'op' in v) {
      if (v.op === 'Tf') {
        style.font = name(args[0]) ?? bad()
        style.size = numeric(args[1])
      } else if (['g', 'rg', 'k'].includes(v.op)) style.rgb = paint(args.map(numeric))
      args.length = 0
    } else args.push(v)
  }
  if (style.size < 0 || style.size > 10000) bad()
  return style
}
const defaults = new Map<string, Dict>()
function standardFont(id: string) {
  const label =
    id === 'Cour'
      ? 'Courier'
      : id === 'TiRo'
        ? 'Times-Roman'
        : /^(?:Courier|Times|Helvetica)(?:-(?:Roman|Bold|Italic|Oblique|BoldItalic|BoldOblique))?$/u.test(
              id,
            )
          ? id
          : 'Helvetica'
  let d = defaults.get(label)
  if (!d) {
    d = new Map<string, Value>([
      ['Subtype', { name: 'Type1' }],
      ['BaseFont', { name: label }],
      ['Encoding', { name: 'WinAnsiEncoding' }],
    ])
    defaults.set(label, d)
  }
  return d
}

interface Line {
  text: string
  selected?: boolean
}
interface Layout {
  style: Style
  resources: Value
  lines: Line[]
  inset: number
  multiline?: boolean
  cells?: number
  list?: boolean
}
const special = '€_‚ƒ„…†‡ˆ‰Š‹Œ_Ž__‘’“”•–\u2014˜™š›œ_žŸ'
export async function fieldText(a: Annotation, layout: Layout) {
  const { x, y, w, h, state, page, warn } = a
  const { room, file } = page
  const { style, resources, inset, multiline, cells = 0, list } = layout
  const id = { name: style.font }
  const entry =
    (resources instanceof Map && resource(file, resources, 'Font', id)) ||
    resource(file, page.res, 'Font', id)
  const simple = entry instanceof Map && !entry.has('DescendantFonts')
  const font = (await page.font(simple ? entry : standardFont(id.name))) ?? bad()
  if (entry && !simple) warn('Field font replaced. Check the letters in a viewer.')
  state.font = font
  const width = w - 2 * inset,
    height = a.type === 'Widget' ? h : h - 2 * inset
  if (!(width > 0 && height > 0)) bad()
  const code = new Uint8Array(1)
  let widest = 0,
    maxGlyph = 0
  const lines = layout.lines.map(({ text, selected }) => {
    room.take(128 + text.length * 96)
    room.spend(text.length * (multiline && !style.size ? 26 : 1))
    const glyphs: PageGlyph[] = []
    let advance = 0
    for (const c of text) {
      const cp = c.codePointAt(0) ?? bad()
      const i = cp < 128 || (cp >= 160 && cp < 256) ? cp : special.indexOf(c) + 128
      code[0] = i
      let glyph = font.glyphs(code)[0] ?? bad()
      if (glyph.text !== c) {
        const outline = strokes(c, 0.6, 'helvetica') ?? strokes('□', 0.6, 'helvetica') ?? bad()
        room.take(320 + 17 * outline.length)
        glyph = {
          code: cp,
          bytes: 1,
          width: 0.6,
          text: c,
          outline,
          issue: 'Field letter replaced. Check the original PDF.',
        }
      }
      glyphs.push(glyph)
      advance += glyph.width
      maxGlyph = Math.max(maxGlyph, glyph.width)
    }
    widest = Math.max(widest, advance)
    return { glyphs, selected, advance }
  })
  function wrap(size: number) {
    const result: typeof lines = []
    for (const line of lines) {
      const { glyphs } = line
      if (!multiline || line.advance * size <= width) {
        result.push(line)
        continue
      }
      for (let start = 0; start < glyphs.length; ) {
        let end = start,
          space = -1,
          advance = 0,
          before = 0
        while (end < glyphs.length) {
          const g = glyphs[end] ?? bad()
          if (g.text === ' ') {
            space = end
            before = advance
          }
          if (end > start && (advance + g.width) * size > width) break
          advance += g.width
          end++
        }
        if (end < glyphs.length && space > start) {
          end = space
          advance = before
        }
        result.push({ glyphs: glyphs.slice(start, end), advance, selected: false })
        start = end
        while (glyphs[start]?.text === ' ') start++
      }
    }
    return result
  }
  let size = style.size
  if (!size) {
    if (multiline) {
      let low = 0,
        high = Math.min(height, 12)
      for (let i = 0; i < 12; i++) {
        const mid = (low + high) / 2
        if (wrap(mid).length * mid * 1.15 <= height && mid * maxGlyph <= width) low = mid
        else high = mid
      }
      size = low || high
    } else if (list) size = Math.min(12, height)
    else
      size = Math.min(
        height,
        cells ? width / cells / Math.max(0.01, maxGlyph) : width / Math.max(0.01, widest),
      )
  }
  state.size = size
  const align = style.q === 2 ? 1 : style.q === 1 ? 0.5 : 0
  const rows: Row[] = []
  const leading = list ? 1.1 * size : size
  let baseline = y + h / 2 - 0.4 * size
  if (multiline || list)
    baseline = y + h - inset - (list ? 0.9 : a.type === 'FreeText' ? 1 : 1.1) * size
  for (const { glyphs, advance, selected } of wrap(size)) {
    if (baseline + size < y) break
    if (selected && !page.reader) {
      const selection = rectangle(state.matrix, x, baseline - 0.2 * size, w, leading)
      page.add({ ...state, fill: { ...state.fill, rgb: 0 } }, selection.fill(room))
    }
    const rgb = selected ? 0xffffff : style.rgb
    if (cells) {
      const cell = w / cells
      let left = x + Math.floor((cells - glyphs.length) * align) * cell
      for (const g of glyphs) {
        rows.push({
          x: left + (cell - size * g.width) / 2,
          y: baseline,
          rgb,
          spacing: cell - size * g.width,
          glyphs: [g],
        })
        left += cell
      }
    } else
      rows.push({
        x: x + inset + align * (width - advance * size),
        y: baseline,
        spacing: 0,
        rgb,
        glyphs,
      })
    baseline -= leading
  }
  room.take(rows.length * 128)
  await page.show(state, rows)
}
