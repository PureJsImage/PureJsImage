import type { File } from '../readers/pdf/file.ts'
import { type Matrix, multiply } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import {
  bad,
  bound,
  type Dict,
  dict,
  integer,
  name,
  type Stream,
  stream,
  type Value,
} from '../readers/pdf/syntax.ts'
import type { Row } from './field-text.ts'
import { field } from './fields.ts'
import type { PageFont } from './font.ts'
import { markup } from './markup.ts'
import { type Edges, identity, point, type Room, rectangle } from './path.ts'
import { stringValue } from './pdf-string.ts'
import { graphics, initial, list, numeric, type State } from './state.ts'
import type { TextReader } from './text.ts'

interface Page {
  file: File
  root: Dict
  node: Dict
  res: Dict
  matrix: Matrix
  room: Room
  region: Area
  reader: TextReader | undefined
  visible(v: Value | undefined): boolean
  note(kind: string, box?: Edges): void
  add(state: State, shape: Edges, stroke?: boolean): void
  font(v: Value | undefined): Promise<PageFont | undefined>
  show(state: State, rows: Row[]): Promise<void>
  detail(action: () => Promise<void>, skipped: () => void): Promise<void>
  saved(obj: Stream, state: State, keep?: (actual: string) => boolean): Promise<void>
}
export interface Annotation {
  page: Page
  d: Dict
  type: string
  state: State
  box: Edges
  x: number
  y: number
  w: number
  h: number
  warn(message: string): void
}

function bounds(page: Page, m: Matrix, v: Value | undefined) {
  const [x = 0, y = 0, r = 0, t = 0] = page.file.nums(v, 4)
  if (![x, y, r, t].every((n) => Math.abs(n) <= 1e8)) bad()
  return rectangle(m, x, y, r - x, t - y).fill(page.room)
}

export async function annotations(page: Page) {
  const { file, node, matrix, room, region } = page
  const items = file.get(node.get('Annots'))
  if (!items) return
  for (const item of list(items)) {
    bound(--file.budget.tokens >= 0)
    if (file.budget.turns.due) await file.budget.turns.next()
    let where: Edges | undefined
    await page.detail(
      async () => {
        const d = dict(file.get(item))
        const get = (key: string) => file.get(d.get(key))
        const flags = integer(get('F') ?? 0)
        // This is a screen view. Print alone does not hide an annotation.
        if (flags & 34 || !page.visible(d.get('OC'))) return
        const type = name(get('Subtype')) ?? ''
        if (type === 'Popup') return
        const rect = bounds(page, identity, d.get('Rect'))
        const x = rect.left,
          y = rect.top,
          w = rect.right - x,
          h = rect.bottom - y
        if (!(w > 0 && h > 0)) return
        let view = matrix
        if (flags & 24) {
          const zoom = Math.hypot(matrix[0], matrix[1])
          const scale = flags & 8 ? numeric(file.get(node.get('UserUnit')) ?? 1) : zoom
          const anchor = point(matrix, x, y + h)
          const linear: Matrix =
            flags & 16
              ? [scale, 0, 0, -scale, anchor.x, anchor.y]
              : [
                  (matrix[0] * scale) / zoom,
                  (matrix[1] * scale) / zoom,
                  (matrix[2] * scale) / zoom,
                  (matrix[3] * scale) / zoom,
                  anchor.x,
                  anchor.y,
                ]
          view = multiply(linear, [1, 0, 0, 1, -x, -y - h])
        }
        const box = bounds(page, view, d.get('Rect'))
        if (
          box.right <= region.x ||
          box.left >= region.x + region.width ||
          box.bottom <= region.y ||
          box.top >= region.y + region.height
        )
          return
        where = box
        const warn = (why: string) => page.note(why, box)
        const ap = get('AP'),
          normal = ap instanceof Map ? file.get(ap.get('N')) : null
        const obj = stream(
          normal instanceof Map ? file.get(normal.get(name(get('AS')) ?? 'Off')) : normal,
        )
        if (obj && !page.visible(obj.dict.get('OC'))) return
        const state = initial(view)
        if (d.has('BM') || (type === 'Highlight' && !obj))
          graphics(file, state, new Map([['BM', get('BM') ?? { name: 'Multiply' }]]), warn)
        const a = { page, d, type, state, box, x, y, w, h, warn }
        async function saved(source: Stream, keep?: (actual: string) => boolean) {
          const fm = source.dict.has('Matrix')
            ? multiply(identity, file.nums(source.dict.get('Matrix'), 6))
            : identity
          const b = bounds(page, fm, source.dict.get('BBox'))
          if (!(b.right > b.left && b.bottom > b.top)) bad()
          const sx = w / (b.right - b.left),
            sy = h / (b.bottom - b.top)
          await page.saved(
            source,
            { ...state, matrix: multiply(view, [sx, 0, 0, sy, x - sx * b.left, y - sy * b.top]) },
            keep,
          )
        }
        if (type === 'Widget') return field(a, normal, obj, saved)
        if (obj) await saved(obj)
        else if (!page.reader || type === 'FreeText') await markup(a)
        if (page.reader && type !== 'FreeText' && type !== 'Link' && d.has('Contents')) {
          const comment = await stringValue(page, d.get('Contents'))
          if (comment) {
            room.take(comment.length * 768)
            page.reader.comment(comment, box)
          }
        }
      },
      () => page.note('Damaged annotation skipped. Check the original PDF.', where),
    )
  }
}
