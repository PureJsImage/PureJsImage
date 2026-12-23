import { paint } from '../readers/pdf/colors.ts'
import { bad, name, type Value } from '../readers/pdf/syntax.ts'
import type { Annotation } from './annotations.ts'
import { Path, point, rectangle } from './path.ts'
import { lineStyle, numeric } from './state.ts'

export function color(a: Annotation, v: Value | undefined, fallback?: number) {
  const value = a.page.file.get(v)
  if (value === null) return fallback
  const parts = a.page.file.nums(value)
  return parts.length ? paint(parts) : undefined
}

export function border(a: Annotation) {
  const {
    d,
    page: { file },
    state,
  } = a
  const bs = file.get(d.get('BS')),
    b = file.get(d.get('Border'))
  const style = bs instanceof Map ? name(file.get(bs.get('S'))) : undefined
  state.width = numeric(
    (bs instanceof Map ? file.get(bs.get('W')) : Array.isArray(b) ? file.get(b[2]) : null) ?? 1,
  )
  if (state.width < 0 || state.width > 10000) bad()
  const dash =
    bs instanceof Map
      ? style === 'D'
        ? (bs.get('D') ?? [3])
        : null
      : Array.isArray(b)
        ? b[3]
        : null
  if (dash) lineStyle(state, 'd', [dash, 0], file)
  return style
}

export function oval(a: Annotation, cx: number, cy: number, r: number, s = r) {
  const { matrix } = a.state
  const path = new Path()
  const p = (x: number, y: number) => point(matrix, cx + x * r, cy + y * s)
  path.move(p(1, 0))
  const k = 0.55228475
  for (let i = 0, x = 1, y = 0; i < 4; i++) {
    path.curve(p(x - y * k, y + x * k), p(x * k - y, y * k + x), p(-y, x), 0.2, a.page.room)
    const t = x
    x = -y
    y = t
  }
  path.close()
  return path
}
export function drawPath(a: Annotation, path: Path, line?: number, fill?: number) {
  const { page, state } = a
  if (page.reader) return
  if (fill !== undefined) {
    state.fill.rgb = fill
    page.add(state, path.fill(page.room))
  }
  if (line !== undefined && state.width) {
    state.stroke.rgb = line
    page.add(state, path.stroke(page.room, state), true)
  }
}
export function frame(a: Annotation, line?: number, fill?: number, round = false) {
  const { state, x, y, w, h } = a
  const style = border(a)
  const t = line === undefined ? 0 : Math.min(w, h, state.width)
  const shape = (inset: number) =>
    round
      ? oval(a, x + w / 2, y + h / 2, w / 2 - inset, h / 2 - inset)
      : rectangle(state.matrix, x + inset, y + inset, w - 2 * inset, h - 2 * inset)
  if (fill !== undefined) drawPath(a, shape(0), undefined, fill)
  if (!t) return 0
  if (style === 'U') {
    const path = new Path()
    path.move(point(state.matrix, x, y + t / 2))
    path.line(point(state.matrix, x + w, y + t / 2))
    drawPath(a, path, line)
  } else drawPath(a, shape(t / 2), line)
  return t
}
