import { bad, name, stream, type Value } from '../readers/pdf/syntax.ts'
import type { Annotation } from './annotations.ts'
import { border, color, drawPath, frame, oval } from './border.ts'
import { appearance, fieldText, type Style } from './field-text.ts'
import { Path, point, rectangle } from './path.ts'
import { replacement, stringValue } from './pdf-string.ts'
import { list, numeric } from './state.ts'

type Point = { x: number; y: number }
function points(a: Annotation, v: Value | undefined) {
  const { room, file } = a.page
  const items = list(file.get(v))
  if (items.length < 4 || items.length % 2 || items.length > 65536) bad()
  room.take(items.length * 96)
  const result: Point[] = []
  for (let i = 0; i < items.length; i += 2) {
    const x = numeric(file.get(items[i])),
      y = numeric(file.get(items[i + 1]))
    if (Math.max(Math.abs(x), Math.abs(y)) > 1e8) bad()
    result.push({ x, y })
  }
  return result
}
function quads(a: Annotation, rgb: number) {
  const { d, type, state } = a
  const corners = points(a, d.get('QuadPoints'))
  if (corners.length % 4) bad()
  const p = (v: Point) => point(state.matrix, v.x, v.y)
  for (let i = 0; i < corners.length; i += 4) {
    const u = corners[i] ?? bad(),
      v = corners[i + 1] ?? bad(),
      s = corners[i + 2] ?? bad(),
      t = corners[i + 3] ?? bad()
    const dx = v.x - u.x,
      dy = v.y - u.y
    // Perimeter order starts at the baseline. Z order starts at the top.
    const z = dx * (t.x - s.x) + dy * (t.y - s.y) > 0
    const left = z ? s : u,
      right = z ? t : v,
      top = z ? u : t,
      end = z ? v : s
    const path = new Path()
    if (type === 'Highlight') {
      path.parts.push([p(left), p(right), p(end), p(top)])
      drawPath(a, path, undefined, rgb)
      continue
    }
    const h = Math.hypot(top.x - left.x, top.y - left.y)
    const len = Math.hypot(dx, dy)
    if (!h || !len) bad()
    const steps = type === 'Squiggly' ? Math.ceil((6 * len) / h) : 1
    if (steps > 8192) bad()
    a.page.room.take(64 * (steps + 1))
    state.width = h / 15
    for (let j = 0; j <= steps; j++) {
      const k = j / steps
      const f = type === 'StrikeOut' ? 0.5 : type === 'Underline' ? 1 / 7 : (j % 2) * 0.16
      const x = left.x + (right.x - left.x) * k,
        y = left.y + (right.y - left.y) * k
      const q = point(
        state.matrix,
        x + f * (top.x + (end.x - top.x) * k - x),
        y + f * (top.y + (end.y - top.y) * k - y),
      )
      if (j) path.line(q)
      else path.move(q)
    }
    drawPath(a, path, rgb)
  }
  a.warn(`${type} drawn from corners without a saved appearance`)
}

function ending(
  a: Annotation,
  key: string,
  tip: Point,
  next: Point,
  line: number | undefined,
  fill: number | undefined,
) {
  if (key === 'None') return
  const { state } = a
  const length = Math.hypot(next.x - tip.x, next.y - tip.y)
  if (!length) return
  const k = (3 * state.width) / length
  const dx = (next.x - tip.x) * k,
    dy = (next.y - tip.y) * k
  const p = (x: number, y: number) =>
    point(state.matrix, tip.x + x * dx - y * dy, tip.y + x * dy + y * dx)
  const path = new Path()
  const reverse = key.startsWith('R') ? -1 : 1
  const closed = key.includes('Closed')
  switch (key) {
    case 'Circle':
      return drawPath(a, oval(a, tip.x, tip.y, 3 * state.width), line, fill)
    case 'Square':
      path.parts.push([p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)])
      break
    case 'Diamond':
      path.parts.push([p(0, -1), p(1, 0), p(0, 1), p(-1, 0)])
      break
    case 'Slash':
    case 'Butt': {
      const slant = key === 'Slash' ? 0.55 : 0
      path.parts.push([p(slant, -1), p(-slant, 1)])
      return drawPath(a, path, line)
    }
    case 'OpenArrow':
    case 'ClosedArrow':
    case 'ROpenArrow':
    case 'RClosedArrow':
      path.parts.push([p(2 * reverse, -1), p(0, 0), p(2 * reverse, 1)])
      if (!closed) return drawPath(a, path, line)
      break
    default:
      return a.warn('Unknown line ending skipped.')
  }
  path.close()
  drawPath(a, path, line, fill)
}

const named = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

/** The text between the tags, read once from start to end. `&lt;b&gt;` gives the text `<b>`. */
function plain(text: string) {
  let out = ''
  const parts = /<(br\b|\/p\b)?[^<>]*>|&(?:(\w+)|#(\d+)|#x([\da-f]+));|[^<&]+|[<&]/giu
  for (const [part, line, name, decimal, hex] of text.matchAll(parts)) {
    const code = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined
    if (code !== undefined) out += code <= 0x10ffff ? String.fromCodePoint(code) : part
    else if (name) out += named.get(name.toLowerCase()) ?? part
    else if (line) out += '\n'
    else if (part.length === 1 || !part.startsWith('<')) out += part
  }
  return out.trim()
}

function rich(text: string, style: Style) {
  const size = /font-size:\s*([\d.]+)pt/iu.exec(text)
  if (size && Number(size[1]) > 0 && Number(size[1]) <= 10000) style.size = Number(size[1])
  const rgb = /\bcolor:\s*#([\da-f]{6})/iu.exec(text)
  if (rgb?.[1]) style.rgb = Number.parseInt(rgb[1], 16)
  const align = /text-align:\s*(center|right|left)/iu.exec(text)?.[1]?.toLowerCase()
  if (align) style.q = align === 'center' ? 1 : align === 'right' ? 2 : 0
  return plain(text)
}
export async function markup(a: Annotation) {
  const { page, d, type, state, x, y, w, h, warn } = a
  const { file } = page
  const get = (key: string) => file.get(d.get(key))
  const highlight = type === 'Highlight'
  const line = color(a, get('C'), highlight || type === 'Text' ? 0xffff00 : 0)
  const fill = color(a, get('IC'))
  state.ca = state.CA = Math.min(1, Math.max(0, numeric(get('CA') ?? 1)))
  state.clip = { shape: a.box, parent: undefined }
  if (['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].includes(type)) {
    if (line !== undefined) quads(a, line)
    return
  }
  if (type === 'FreeText') {
    const style = await appearance(a, get('DA'), get('Q'))
    const rc = get('RC'),
      source = stream(rc)
    let text = source
      ? replacement(await file.data(source, false, undefined, 8192))
      : await stringValue(page, rc)
    if (text) text = rich(text, style)
    if (!text) text = await stringValue(page, get('Contents'))
    const t = frame(a, style.rgb, color(a, get('C')))
    if (text)
      await fieldText(a, {
        style,
        resources: get('DR'),
        inset: 2 * t,
        lines: text.split(/\r\n?|\n/u).map((text) => ({ text })),
        multiline: true,
      })
    warn('FreeText drawn from the comment. Check its layout in a viewer.')
    return
  }
  if (type === 'Link' || type === 'Square' || type === 'Circle') {
    frame(a, line, fill, type === 'Circle')
    return
  }
  if (['Polygon', 'PolyLine', 'Line', 'Ink'].includes(type)) {
    border(a)
    if (type === 'Ink') state.join = 'round'
    const paths = type === 'Ink' ? list(get('InkList')) : [get(type === 'Line' ? 'L' : 'Vertices')]
    page.room.take(paths.length * 128)
    const path = new Path()
    for (const v of paths) {
      const vertices = points(a, v)
      path.parts.push(vertices.map((p) => point(state.matrix, p.x, p.y)))
      if (type === 'Polygon') path.close()
      if ((type === 'Line' || type === 'PolyLine') && d.has('LE')) {
        const ends = list(get('LE'))
        drawPath(a, path, line)
        state.dash = new Float64Array()
        ending(
          a,
          name(file.get(ends[0])) ?? 'None',
          vertices[0] ?? bad(),
          vertices[1] ?? bad(),
          line,
          fill,
        )
        ending(
          a,
          name(file.get(ends[1])) ?? 'None',
          vertices.at(-1) ?? bad(),
          vertices.at(-2) ?? bad(),
          line,
          fill,
        )
        return
      }
    }
    drawPath(a, path, line, type === 'Polygon' ? fill : undefined)
    return
  }
  if (type === 'Text' || type === 'Stamp') {
    const size = Math.min(w, h, 20),
      top = y + h
    state.width = size / 16
    drawPath(a, rectangle(state.matrix, x + 1, top - size + 1, size - 2, size - 2), 0, line)
    const path = new Path()
    for (let i = 1; i <= 3; i++) {
      path.move(point(state.matrix, x + 0.22 * size, top - (i * size) / 4))
      path.line(point(state.matrix, x + 0.78 * size, top - (i * size) / 4))
    }
    drawPath(a, path, type === 'Text' ? 0 : 0xffffff)
    warn(`${type} shown as a small sign. Check the annotation in a viewer.`)
    return
  }
  warn('Annotation without a normal appearance skipped. Check the original PDF.')
}
