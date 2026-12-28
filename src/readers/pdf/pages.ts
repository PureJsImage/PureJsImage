import { ImageError, unsupportedOperation } from '../../errors.ts'
import type { CropOptions } from '../../pipeline.ts'
import { type File, mostCommands } from './file.ts'
import {
  bad,
  bound,
  type Dict,
  dict,
  integer,
  Lexer,
  name,
  type Stream,
  space,
  stream,
  type Value,
} from './syntax.ts'

export type Matrix = readonly [number, number, number, number, number, number]
type Box = readonly [number, number, number, number]
export interface Picture {
  page: number
  /**
   * The part of the page where the figure shows, from the top left, in the pixels of `view` with
   * this `page`. `view`, `text` and `cite` count in the same pixels. Left out when none of it shows.
   */
  region?: CropOptions
  /**
   * Puts the unit square of the figure on the page as a viewer shows it, in PDF units from the top
   * left. The square runs up, so an upright figure has a negative fourth number.
   */
  matrix: Matrix
  width: number
  height: number
  bits: number
  mask?: string
  encoding: string
  stencil: boolean
}
interface State {
  matrix: Matrix
  clip: Box
  color: number[]
  mode: number
  unsafe: boolean
}
export interface Figure extends Picture, State {
  source: Stream
  resources: Dict
  index: number
  scanIssue?: string
}
export interface Page {
  /** Why the page cannot be read as a scan. With `damaged` and `complex`, some figures can be missing. */
  unsupported?: 'damaged' | 'complex'
  /** Starts at 1. */
  page: number
  /** PDF units after rotation. One unit is usually 1/72 inch. */
  width: number
  height: number
  /** Degrees clockwise. */
  rotation: number
  /** Letters that show on the page. */
  text: boolean
  /** Invisible letters, such as the words that text recognition (OCR) adds to a scan. */
  hiddenText: boolean
  drawings: boolean
  /** One or more pictures make up the page, so `page` can open it. */
  scan: boolean
  /** Index of the first figure of the page. */
  firstDataset: number
  /** Number of figures on the page. */
  count: number
  /** Pixels for one PDF unit when `page` opens the scan. */
  scale: number
}
export function multiply(m: Matrix, v: readonly number[]): Matrix {
  // A dense page has several products for each of 100,000 letters, so no array is taken apart here.
  const a = m[0]
  const b = m[1]
  const c = m[2]
  const d = m[3]
  const x = v[0] ?? 1
  const y = v[1] ?? 0
  const z = v[2] ?? 0
  const w = v[3] ?? 1
  const h = v[4] ?? 0
  const k = v[5] ?? 0
  const p = x * a + y * c
  const q = x * b + y * d
  const r = z * a + w * c
  const s = z * b + w * d
  const t = h * a + k * c + m[4]
  const u = h * b + k * d + m[5]
  // Only a number that is not finite gives something else than 0 here.
  if (p - p + (q - q) + (r - r) + (s - s) + (t - t) + (u - u) !== 0) bad()
  return [p, q, r, s, t, u]
}
export function bounds({ matrix: [a, b, c, d, e, f], clip: [x, y, r, s] }: State): Box {
  return [
    Math.max(x, e + Math.min(0, a) + Math.min(0, c)),
    Math.max(y, f + Math.min(0, b) + Math.min(0, d)),
    Math.min(r, e + Math.max(0, a) + Math.max(0, c)),
    Math.min(s, f + Math.max(0, b) + Math.max(0, d)),
  ]
}
function axisAligned([a, b, c, d]: Matrix) {
  return (!a && !d) || (!b && !c)
}
function rect(state: State, v: number[]): Box {
  const [x = 0, y = 0, w = 0, h = 0] = v
  return bounds({ ...state, matrix: multiply(state.matrix, [w, 0, 0, h, x, y]) })
}
const keys = new Map(
  Object.entries({
    W: 'Width',
    H: 'Height',
    BPC: 'BitsPerComponent',
    CS: 'ColorSpace',
    F: 'Filter',
    DP: 'DecodeParms',
    IM: 'ImageMask',
    D: 'Decode',
    I: 'Interpolate',
  }),
)
export function inline(l: Lexer, file: File) {
  const d: Dict = new Map()
  for (;;) {
    const v = l.value()
    if (v && typeof v === 'object' && 'op' in v && v.op === 'ID') break
    const key = name(v) ?? bad()
    d.set(keys.get(key) ?? key, l.value())
    bound(d.size < 40)
  }
  const { b } = l
  if (!space(b[l.p++] ?? 0)) bad()
  if (b[l.p - 1] === 13 && b[l.p] === 10) l.p++
  const start = l.p
  const filter = file.filters(d)[0]
  const cs = name(d.get('ColorSpace'))
  const channels =
    cs === 'RGB' || cs === 'DeviceRGB'
      ? 3
      : cs === 'CMYK' || cs === 'DeviceCMYK'
        ? 4
        : cs === 'G' || cs === 'DeviceGray' || d.get('ImageMask')
          ? 1
          : 0
  if (!filter && channels) {
    l.p +=
      Math.ceil(
        (integer(d.get('Width'), 1) * channels * integer(d.get('BitsPerComponent') ?? 1, 1)) / 8,
      ) * integer(d.get('Height'), 1)
  } else {
    while (
      l.p < b.length &&
      !(
        space(b[l.p] ?? 0) &&
        b[l.p + 1] === 69 &&
        b[l.p + 2] === 73 &&
        (l.p + 3 === b.length || space(b[l.p + 3] ?? 0))
      )
    )
      l.p++
  }
  const data = b.subarray(start, l.p)
  file.budget.inline -= data.length
  bound(file.budget.inline >= 0)
  if (l.word() !== 'EI') bad()
  return { dict: d, start: 0, id: 0, gen: 0, inline: Uint8Array.from(data) }
}
export const compressedColorKey =
  'Use a PDF program for a JPEG or JPEG 2000 picture with a color key.'
export function info(file: File, s: Stream) {
  const d = s.dict
  const stencil = file.get(d.get('ImageMask')) === true
  const width = integer(file.get(d.get('Width')), 1),
    height = integer(file.get(d.get('Height')), 1)
  const encoding = file.filters(d).at(-1) ?? 'raw'
  const bits = integer(
    file.get(d.get('BitsPerComponent')) ?? (stencil ? 1 : encoding === 'JPXDecode' ? 8 : bad()),
    1,
  )
  bound(width <= 100000 && height <= 100000)
  const soft = file.get(d.get('SMask'))
  if (d.get('SMask') != null && !stream(soft) && name(soft) !== 'None') bad()
  const value = stream(soft) ?? file.get(d.get('Mask'))
  const mask = stream(value)
  if (d.get('Mask') != null && !mask && !Array.isArray(value)) bad()
  const scanIssue = mask?.dict.has('Matte')
    ? 'Use a PDF program for preblended masks.'
    : Array.isArray(value) && (encoding === 'DCTDecode' || encoding === 'JPXDecode')
      ? compressedColorKey
      : undefined
  return {
    width,
    height,
    bits,
    encoding,
    stencil,
    ...(scanIssue ? { scanIssue } : {}),
    ...(mask ? { mask: file.filters(mask.dict).at(-1) ?? 'raw' } : {}),
  }
}
/** Does this operand hold a letter? Spaces take one or two bytes. */
const lettered = (v: Value): boolean =>
  v instanceof Uint8Array
    ? v.some((byte) => byte !== 0 && byte !== 32)
    : Array.isArray(v) && v.some(lettered)
function visible(s: State) {
  const [x, y, r, b] = s.clip
  return r > x && b > y
}

export async function joined(file: File, sources: Stream[], max = mostCommands) {
  const [only] = sources
  if (only && sources.length === 1) return file.program(only, max)
  const parts: Uint8Array[] = []
  let size = 0
  for (const src of sources) {
    const part = await file.program(src, max)
    size += part.length + 1
    bound(size <= max)
    parts.push(part)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
    out[at++] = 10
  }
  return out
}

async function content(
  file: File,
  page: Page,
  figures: Figure[],
  contents: Value,
  res: Dict,
  initial: State,
) {
  const active = new Set<Stream>()
  async function run(streams: Value[], resources: Dict, start: State, depth: number) {
    bound(depth <= 24)
    const objects = file.get(resources.get('XObject'))
    let state = { ...start }
    const stack: State[] = [],
      args: Value[] = []
    let rectangles: Box[] = [],
      winding = 0,
      complex = false
    // The same array of empty content streams can appear on many pages. An empty form can be
    // drawn many times. Each takes more time than one token.
    const { budget } = file
    budget.tokens -= 8 * (1 + streams.length)
    bound(budget.tokens >= 0)
    const sources = streams.map((item) => stream(file.get(item)) ?? bad())
    if (sources.some((src) => active.has(src))) bad()
    for (const src of sources) active.add(src)
    // The parts of a page are one program. A list can begin in one part and end in the next.
    const l = new Lexer(await joined(file, sources), budget)
    let steps = 0
    for (;;) {
      if (++steps % 256 === 1 && budget.turns.due) await budget.turns.next()
      l.skip()
      if (l.p >= l.b.length) break
      const v = l.value()
      if (!v || typeof v !== 'object' || !('op' in v)) {
        bound(args.length < 512)
        args.push(v)
        continue
      }
      const op = v.op
      // Visibility can depend on the viewer's layer settings.
      if (op === 'BDC' && name(args[0]) === 'OC') page.drawings = true
      if (op === 'q') {
        bound(stack.length < 128)
        stack.push({ ...state })
        // Viewers pass over a Q that has no q before it.
      } else if (op === 'Q') state = stack.pop() ?? state
      else if (op === 'cm') state.matrix = multiply(state.matrix, file.nums(args, 6))
      else if (op === 'Tr') state.mode = integer(args[0])
      else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {
        if (visible(state)) {
          if (state.mode !== 3) page.text = true
          else page.hiddenText ||= args.some(lettered)
        }
      } else if (op === 'rg' || op === 'g' || op === 'k')
        state.color = file.nums(args, op === 'g' ? 1 : op === 'rg' ? 3 : 4)
      else if (op === 'cs') {
        const space = name(args[0])
        state.color =
          space === 'DeviceGray'
            ? [0]
            : space === 'DeviceRGB'
              ? [0, 0, 0]
              : space === 'DeviceCMYK'
                ? [0, 0, 0, 1]
                : []
      } else if (op === 'sc' || op === 'scn') {
        if (state.color.length) state.color = file.nums(args, state.color.length)
      } else if (op === 'gs') {
        const gs = file.get(resources.get('ExtGState'))
        const entry = gs instanceof Map ? file.get(gs.get(name(args[0]) ?? '')) : null
        if (entry instanceof Map) {
          const mask = file.get(entry.get('SMask'))
          if (mask instanceof Map) {
            const group = stream(file.get(mask.get('G'))) ?? bad()
            const child = { ...state, unsafe: true }
            if (group.dict.has('Matrix'))
              child.matrix = multiply(child.matrix, file.nums(group.dict.get('Matrix'), 6))
            await run(
              [group],
              dict(file.get(group.dict.get('Resources')) ?? resources),
              child,
              depth + 1,
            )
          }
        }
        if (
          !(entry instanceof Map) ||
          (entry.has('SMask') && name(entry.get('SMask')) !== 'None') ||
          (entry.has('ca') && entry.get('ca') !== 1) ||
          (entry.has('BM') && name(entry.get('BM')) !== 'Normal')
        )
          state.unsafe = true
      } else if (op === 're') {
        bound(rectangles.length < 1024)
        if (!axisAligned(state.matrix)) complex = true
        const v = file.nums(args, 4)
        const [a, b, c, d] = state.matrix
        winding += Math.sign((a * d - b * c) * (v[2] ?? 0) * (v[3] ?? 0))
        rectangles.push(rect(state, v))
      } else if (['m', 'l', 'c', 'v', 'y'].includes(op)) complex = true
      else if (op === 'W' || op === 'W*') {
        const [first, second] = rectangles
        if (!complex && first && rectangles.length === 1) state.clip = first
        else if (
          !complex &&
          first &&
          second &&
          rectangles.length === 2 &&
          first.every((x, i) => x === second[i])
        )
          state.clip = op === 'W*' || !winding ? [0, 0, 0, 0] : first
        else state.unsafe = true
      } else if (['n', 'S', 's', 'F', 'f', 'f*', 'B', 'B*', 'b', 'b*', 'sh'].includes(op)) {
        if (op !== 'n' && visible(state)) page.drawings = true
        rectangles = []
        winding = 0
        complex = false
      } else if (op === 'Do' || op === 'BI') {
        const s =
          op === 'BI'
            ? inline(l, file)
            : (stream(file.get(dict(objects).get(name(args[0]) ?? bad()))) ?? bad())
        const d = s.dict
        if (d.has('OC')) page.drawings = true
        const type = op === 'BI' ? 'Image' : name(file.get(d.get('Subtype')))
        if (type === 'Form') {
          const child = { ...state }
          if (d.has('Matrix')) child.matrix = multiply(state.matrix, file.nums(d.get('Matrix'), 6))
          if (d.has('BBox')) {
            if (!axisAligned(child.matrix)) child.unsafe = true
            const a = file.nums(d.get('BBox'), 4)
            child.clip = rect(child, [
              a[0] ?? 0,
              a[1] ?? 0,
              (a[2] ?? 0) - (a[0] ?? 0),
              (a[3] ?? 0) - (a[1] ?? 0),
            ])
          }
          await run([s], dict(file.get(d.get('Resources')) ?? resources), child, depth + 1)
        } else if (type === 'Image') {
          bound(figures.length < 20000)
          figures.push({
            ...state,
            ...info(file, s),
            index: figures.length,
            page: page.page,
            source: s,
            resources,
          })
          page.count++
        } else page.drawings = true
      }
      args.length = 0
    }
    for (const src of sources) active.delete(src)
  }
  if (contents) await run(Array.isArray(contents) ? contents : [contents], res, initial, 0)
}
export function pageSize(page: Page) {
  const width = Math.max(1, Math.round(page.width * page.scale)),
    height = Math.max(1, Math.round(page.height * page.scale))
  bound(width <= 100000 && height <= 100000)
  return { width, height }
}
/** Can this annotation change how the page looks? Links without a border and closed notes cannot. */
function paints(file: File, annotation: Dict) {
  // Hidden, or not for the screen.
  if (integer(file.get(annotation.get('F')) ?? 0) & 34) return false
  const type = name(file.get(annotation.get('Subtype')))
  if (type === 'Popup') return false
  if (type !== 'Link' || annotation.has('AP')) return true
  const style = file.get(annotation.get('BS'))
  const border = file.get(annotation.get('Border'))
  const width =
    style instanceof Map ? style.get('W') : Array.isArray(border) ? border[2] : undefined
  return file.get(width) !== 0
}
// Measure the union, so repeated logos cannot add up to a scan.
function classify(file: File, page: Page, figures: Figure[]) {
  if (page.text || page.drawings) return
  const grid = new Uint8Array(64 * 64)
  let covered = 0
  for (let i = page.firstDataset; i < figures.length; i++) {
    const fig = figures[i] ?? bad()
    const [x, y, r, b] = bounds(fig)
    if (x >= r || y >= b) continue
    const [a, c, d, e] = fig.matrix
    if (fig.stencil && !fig.color.length) return
    if (fig.unsafe || fig.scanIssue || !axisAligned(fig.matrix)) return
    const source = fig.source.dict
    const mask =
      fig.mask && (stream(file.get(source.get('SMask'))) ?? stream(file.get(source.get('Mask'))))
    const w = mask ? Math.max(fig.width, integer(file.get(mask.dict.get('Width')), 1)) : fig.width
    const h = mask
      ? Math.max(fig.height, integer(file.get(mask.dict.get('Height')), 1))
      : fig.height
    const scale = Math.max(w / Math.hypot(a, c), h / Math.hypot(d, e))
    if (!Number.isFinite(scale)) return
    page.scale = Math.max(scale, page.scale)
    for (let j = Math.round((y / page.height) * 64); j < Math.round((b / page.height) * 64); j++) {
      for (let k = Math.round((x / page.width) * 64); k < Math.round((r / page.width) * 64); k++) {
        const p = j * 64 + k
        if (!grid[p]) {
          covered++
          grid[p] = 1
        }
      }
    }
  }
  if (covered < 0.9 * grid.length) return
  const { width, height } = pageSize(page)
  if (page.count > 1) bound(width * height * 3 <= file.workingBytes)
  page.scan = true
}
function pageBox(file: File, value: Value | undefined): Box {
  const [x = 0, y = 0, r = 0, b = 0] = file.nums(value, 4)
  return [Math.min(x, r), Math.min(y, b), Math.max(x, r), Math.max(y, b)]
}

export async function visitPages(
  file: File,
  root: Dict,
  leaf: (
    node: Dict,
    attrs: Dict,
    matrix: Matrix,
    width: number,
    height: number,
    rotation: number,
  ) => Promise<void>,
) {
  let count = 0
  let visits = 0
  // A page can be listed twice, and then it counts twice. Only a branch inside itself has no end.
  const branches = new Set<Dict>()
  async function visit(node: Dict, parent: Dict, depth: number) {
    bound(depth <= 48 && ++visits <= 20000)
    if (branches.has(node)) bad()
    const attrs = new Map(parent)
    for (const key of ['MediaBox', 'CropBox', 'Resources', 'Rotate'])
      if (node.has(key)) attrs.set(key, file.get(node.get(key)))
    const kids = file.get(node.get('Kids'))
    if (Array.isArray(kids)) {
      branches.add(node)
      for (const child of kids) await visit(dict(file.get(child)), attrs, depth + 1)
      branches.delete(node)
      return
    }
    bound(++count <= 10000)
    // Without a size, readers take a Letter page.
    const media = pageBox(file, attrs.get('MediaBox') ?? attrs.get('CropBox') ?? [0, 0, 612, 792])
    const crop = attrs.has('CropBox') ? pageBox(file, attrs.get('CropBox')) : media
    const x = Math.max(media[0], crop[0]),
      y = Math.max(media[1], crop[1]),
      r = Math.min(media[2], crop[2]),
      b = Math.min(media[3], crop[3])
    if (!(r > x && b > y)) bad()
    const rotation = ((integer(attrs.get('Rotate') ?? 0, -36000) % 360) + 360) % 360
    if (rotation % 90)
      throw unsupportedOperation('PDF page rotation must be a multiple of 90 degrees.')
    const matrix: Matrix =
      rotation === 0
        ? [1, 0, 0, -1, -x, b]
        : rotation === 90
          ? [0, 1, 1, 0, -y, -x]
          : rotation === 180
            ? [-1, 0, 0, 1, r, -y]
            : [0, -1, -1, 0, b, r]
    bound(Number.isFinite((r - x) * (b - y)) && r - x <= 10000000 && b - y <= 10000000)
    const width = rotation % 180 ? b - y : r - x,
      height = rotation % 180 ? r - x : b - y
    await leaf(node, attrs, matrix, width, height, rotation)
  }
  await visit(dict(file.get(root.get('Pages'))), new Map(), 0)
  if (!count) bad()
}
export async function readPages(file: File, root: Dict) {
  const pages: Page[] = [],
    figures: Figure[] = []
  await visitPages(file, root, async (node, attrs, matrix, width, height, rotation) => {
    const page: Page = {
      page: pages.length + 1,
      width,
      height,
      rotation,
      text: false,
      hiddenText: false,
      drawings: false,
      scan: false,
      firstDataset: figures.length,
      count: 0,
      scale: 0,
    }
    pages.push(page)
    // One page that is damaged or full of drawings must not hide the others.
    const { budget } = file,
      left = budget.tokens
    budget.tokens = Math.min(left, 2_000_000)
    const allowed = budget.tokens
    try {
      await content(
        file,
        page,
        figures,
        file.get(node.get('Contents')),
        dict(attrs.get('Resources') ?? new Map()),
        { matrix, clip: [0, 0, width, height], color: [0], mode: 0, unsafe: false },
      )
      // An annotation can paint over a scan without appearing in Contents.
      const annotations = file.get(node.get('Annots'))
      if (annotations !== null && !page.text && !page.drawings) {
        if (!Array.isArray(annotations)) bad()
        budget.tokens -= annotations.length
        bound(budget.tokens >= 0)
        for (const item of annotations) {
          if (!paints(file, dict(file.get(item)))) continue
          page.drawings = true
          break
        }
      }
      classify(file, page, figures)
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      page.unsupported = error.code === 'LIMIT_EXCEEDED' ? 'complex' : 'damaged'
    }
    budget.tokens = left - (allowed - Math.max(0, budget.tokens))
  })
  return { pages, figures }
}
