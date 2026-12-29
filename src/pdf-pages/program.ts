import { throwIfAborted } from '../abort.ts'
import { ImageError, unsupportedOperation } from '../errors.ts'
import type { File } from '../readers/pdf/file.ts'
import { damagedData, isDamage } from '../readers/pdf/filters.ts'
import { inline, joined, type Matrix, multiply } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import {
  bad,
  bound,
  type Dict,
  dict,
  integer,
  Lexer,
  name,
  type Stream,
  stream,
  type Value,
} from '../readers/pdf/syntax.ts'
import type { Row } from './field-text.ts'
import type { PageFont, PageFontOptions, PageGlyph } from './font.ts'
import { openPageFont } from './fonts/index.ts'
import { Glyphs, glyphPath, strokeBounds } from './glyph.ts'
import { Contour } from './map.ts'
import { Packer } from './packer.ts'
import { passOutside } from './pass.ts'
import {
  type Edges,
  identity,
  inverse,
  Path,
  penRoom,
  point,
  type Room,
  rectangle,
} from './path.ts'
import { pictures } from './picture-cache.ts'
import type { Picture } from './pictures.ts'
import { box, placement, window } from './placement.ts'
import { extent, intersect, type Mark } from './scan.ts'
import { segments } from './segments.ts'
import {
  graphics,
  initial,
  inkSpace,
  layers,
  lineStyle,
  list,
  numeric,
  resource,
  type State,
  setInk,
} from './state.ts'
import type { TextReader } from './text.ts'
import { Procedures } from './type3.ts'

export interface Leaf {
  node: Dict
  res: Dict
  matrix: Matrix
  /** The size of the page in pixels. It can end within a pixel. */
  size: readonly [number, number]
}
export interface Note {
  kind: string
  count: number
  box: Area
}

function boxPath(file: File, matrix: Matrix, box: Value | undefined) {
  const [x = 0, y = 0, r = 0, t = 0] = file.nums(box, 4)
  return rectangle(matrix, x, y, r - x, t - y)
}
const translate = (m: Matrix, x: number, y: number) => multiply(m, [1, 0, 0, 1, x, y])
/** Memory for the values of one operator. */
const mostOperands = 128 << 20
const colors = new Set('g G rg RG k K cs CS sc SC scn SCN ri'.split(' '))
// A table made of filled letters and rectangles can be painted in strips. Images, strokes,
// patterns and forms can choose different pixels or give different warnings for each strip.
const simple = new Set(
  'q Q cm re W W* n f F f* g G rg RG k K gs BT ET Tf Tm Td TD Tj TJ T* Tc Tw TL Ts Tz BMC BDC EMC'.split(
    ' ',
  ),
)
export const stripDrawings = new WeakSet<readonly Mark[]>()

export async function program(
  file: File,
  root: Dict,
  { node, res, matrix, size }: Leaf,
  region: Area,
  room: Room,
  options: PageFontOptions,
  reader?: TextReader,
) {
  let marks: Mark[] = []
  let strips = !!file.kept && !reader && !node.has('Annots') && !node.has('Group')
  let glyphNumber = 0
  let ofLetter = false
  const pageRegion = region
  type Entry = Note & { sources?: readonly string[] }
  const notes = new Map<string, Entry>()
  room.budget(file.budget)
  const visible = layers(file, root)
  const procedures = new Procedures()
  const glyphs = new Glyphs()
  let capture: { value: string; previous: Map<string, Entry | undefined> } | undefined
  let readable = false,
    missing = false,
    incomplete = false,
    damaged = false
  file.damage = (why) => note(why)
  const fonts = new Map<Dict, PageFont>()
  const findPicture = pictures(file, room)
  const active = new Set<Stream>()
  const { budget } = file
  function note(
    kind: string,
    edges?: Pick<Edges, 'left' | 'top' | 'right' | 'bottom'>,
    source?: string,
    label?: string,
  ) {
    strips = false
    // A pattern cell can repeat anywhere in the requested area.
    if (region !== pageRegion) edges = undefined
    const left = Math.max(pageRegion.x, Math.floor(edges?.left ?? pageRegion.x)),
      top = Math.max(pageRegion.y, Math.floor(edges?.top ?? pageRegion.y))
    const right = Math.min(pageRegion.x + pageRegion.width, Math.ceil(edges?.right ?? Infinity)),
      bottom = Math.min(pageRegion.y + pageRegion.height, Math.ceil(edges?.bottom ?? Infinity))
    if (right <= left || bottom <= top) return
    const old = notes.get(kind)
    if (capture && !capture.previous.has(kind)) capture.previous.set(kind, old)
    if (!old) bound(notes.size < 1024)
    const x = Math.min(left, old?.box.x ?? Infinity),
      y = Math.min(top, old?.box.y ?? Infinity)
    let sources = old?.sources
    if (source || sources) {
      const next = source ?? 'built-in letters'
      sources ??= old ? ['built-in letters'] : []
      if (!sources.includes(next)) sources = [...sources, next]
    }
    notes.set(kind, {
      ...(sources && { sources }),
      kind: sources ? `${label} drawn with ${sources.join(', ')}` : kind,
      count: (old?.count ?? 0) + 1,
      box: {
        x,
        y,
        width: Math.max(right, old ? old.box.x + old.box.width : 0) - x,
        height: Math.max(bottom, old ? old.box.y + old.box.height : 0) - y,
      },
    })
  }
  // A form, tile or appearance can fail after switching display lists.
  // Discard its marks without refunding the work it did.
  let failed: ImageError | undefined
  async function detail(action: () => Promise<void>, skipped: () => void, annotation = false) {
    const letters = reader?.letters.length ?? 0
    const outer = marks,
      length = marks.length,
      previous = region,
      count = active.size
    try {
      await action()
    } catch (error) {
      throwIfAborted(options.signal)
      if (
        (reader && !annotation) ||
        !(error instanceof ImageError) ||
        error.code === 'LIMIT_EXCEEDED'
      )
        throw error
      if (reader) {
        reader.letters.length = letters
        reader.reset()
      } else failed ??= error
      marks = outer
      marks.length = length
      region = previous
      let i = 0
      for (const obj of active) if (++i > count) active.delete(obj)
      skipped()
    }
  }
  async function font(value: Value | undefined) {
    if (!(value instanceof Map)) return
    let found = fonts.get(value)
    if (!found) {
      found = await openPageFont(file, value, options, !!reader, room)
      fonts.set(value, found)
    }
    return found
  }
  function outside(shape: Edges) {
    return (
      !shape.length ||
      shape.right <= region.x ||
      shape.left >= region.x + region.width ||
      shape.bottom <= region.y ||
      shape.top >= region.y + region.height
    )
  }
  /** Most of the page lies outside of the drawn part. */
  const small = 4 * region.width * region.height < size[0] * size[1]
  /** Once a page takes a quarter of its memory, long shapes keep their pixels and not their lines. */
  let packer: Packer | undefined
  function lean(s: State, shape: Edges) {
    if (region !== pageRegion || shape.taken < 1024 || room.left > room.bytes * 0.75) return shape
    packer ??= new Packer(region, room)
    return packer.pack(shape, extent(s.clip))
  }
  function add(
    s: State,
    shape: Edges,
    stroke = false,
    picture?: Picture,
    group?: Mark['group'],
    letter?: string,
  ) {
    if (outside(shape)) return
    if (stroke && s.negativeOddDash)
      note('Viewers can reverse dashes with a negative phase and an odd pattern length.', shape)
    const ink = stroke ? s.stroke : s.fill
    if (!group && ink.none && (!picture || picture.stencil)) {
      if (ink.issue) note(ink.issue, shape)
      return
    }
    if (!group && ink.pattern && (!picture || picture.stencil)) {
      group = ink.pattern
      if (ink.settings) {
        s = { ...s }
        graphics(file, s, ink.settings, (why) => note(why, shape))
        if (ink.settings.has('SMask')) s.soft = ink.mask
      }
    }
    if (!group && ink.issue && (!picture || picture.stencil)) note(ink.issue, shape)
    if (ink.damage && (!picture || picture.stencil)) for (const why of ink.damage) note(why, shape)
    // A whole-page clip around each text run would repaint the band for every run.
    let clip = s.clip
    while (clip?.shape.rectangle) {
      const c = clip.shape
      if (
        c.left > Math.floor(shape.left) ||
        c.top > Math.floor(shape.top) ||
        c.right < Math.ceil(shape.right) ||
        c.bottom < Math.ceil(shape.bottom)
      )
        break
      room.spend(1)
      clip = clip.parent
    }
    room.take(384)
    marks.push({
      letter,
      glyphNumber,
      shape,
      color: ink.rgb,
      opacity: stroke ? s.CA : s.ca,
      clip,
      ...(s.blend && { blend: s.blend }),
      ...(s.soft && { soft: s.soft }),
      ...(s.ais && { ais: true }),
      ...(group && { group }),
      ...(picture ? { picture } : {}),
      ...(ofLetter && { ofLetter }),
    })
  }
  async function image(obj: Stream, s: State, resources: Dict, letter: boolean) {
    const m = s.matrix
    if (!inverse(m)) return
    const stencil = file.get(obj.dict.get('ImageMask')) === true
    // The soft mask of a picture takes the place of the current one. Shadows often store it twice.
    if (s.soft && stream(file.get(obj.dict.get('SMask')))) s = { ...s, soft: undefined }
    // What is thinner than one step of opacity does not get a whole pixel.
    const thin = Math.min(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])) < 1 / 255
    const opaque = s.ca === 1 && !s.soft && !s.blend
    const rule =
      thin || (stencil && letter) ? 'soft' : !stencil ? 'touched' : opaque ? 'centers' : 'once'
    // The cell of a pattern has its own pixels.
    const end = region === pageRegion ? size : ([Infinity, Infinity] as const)
    const spot = placement(m, rule, end)
    let shape: Edges
    if (spot) {
      let clip = s.clip,
        part = box(spot)
      // Pictures often have a clip around them. Its edges follow the rule of the picture, so that
      // they open no gap between two strips.
      while (clip?.shape.rectangle) {
        room.spend(1)
        part = intersect(part, clip.shape)
        clip = clip.parent
      }
      const seen = window(spot, part, rule, end)
      if (!seen) return
      const { left, top, right, bottom } = seen
      shape = rectangle(identity, left, top, right - left, bottom - top).fill(room)
      s = { ...s, clip }
    } else shape = rectangle(m, 0, 0, 1, 1).fill(room)
    if (outside(shape)) return
    let pic: Picture | undefined
    try {
      pic = await findPicture(obj, resources, m, spot, letter, small ? region : undefined)
    } catch (e) {
      throwIfAborted(options.signal)
      if (!(e instanceof ImageError) || e.code === 'LIMIT_EXCEEDED') throw e
      failed ??= e
      note(`Picture skipped. ${e.message}`, shape)
      return
    }
    if (!pic) return
    for (const why of pic.damage ?? []) note(why, shape)
    add(s, shape, false, pic)
  }
  async function form(
    obj: Stream,
    parent: State,
    resources: Dict,
    depth: number,
    mask?: Dict,
    appearance = false,
  ) {
    const d = obj.dict
    const matrix = d.has('Matrix')
      ? multiply(parent.matrix, file.nums(d.get('Matrix'), 6))
      : parent.matrix
    const child = { ...parent, matrix }
    const local = dict(file.get(d.get('Resources')) ?? resources)
    room.take(256)
    const shape = d.has('BBox') ? boxPath(file, matrix, d.get('BBox')).fill(room) : undefined
    if (
      shape &&
      (shape.right <= region.x ||
        shape.left >= region.x + region.width ||
        shape.bottom <= region.y ||
        shape.top >= region.y + region.height) &&
      !mask
    )
      return
    const g = file.get(d.get('Group'))
    if (!reader && (g || mask || appearance)) {
      if (!shape) bad()
      const entry = g ? dict(g) : new Map<string, Value>()
      const { group } = await import('./layers.ts')
      const outer = marks
      marks = []
      child.ca = child.CA = 1
      child.blend = 0
      child.ais = false
      child.soft = undefined
      // The painter already limits a rectangular mask to its sample grid.
      child.clip = mask && !shape.rectangle ? { shape, parent: undefined } : undefined
      await run([obj], local, child, depth + 1)
      const layer = group(
        marks,
        file.get(entry.get('I')) === true,
        file.get(entry.get('K')) === true,
      )
      marks = outer
      const cs = name(file.get(entry.get('CS')))
      if (cs === 'DeviceCMYK') note('CMYK group blended in RGB', shape)
      if (mask) {
        // An opaque rectangle filling the mask must cover its edge samples
        // too. A transfer function can invert a partly covered edge into ink.
        const only = layer.marks.length === 1 ? layer.marks[0] : undefined
        const fill = only?.shape
        if (
          shape.rectangle &&
          fill?.rectangle &&
          !only?.picture &&
          !only?.group &&
          fill.left <= shape.left &&
          fill.top <= shape.top &&
          fill.right >= shape.right &&
          fill.bottom >= shape.bottom
        ) {
          fill.left = Math.floor(fill.left)
          fill.top = Math.floor(fill.top)
          fill.right = Math.ceil(fill.right)
          fill.bottom = Math.ceil(fill.bottom)
        }
        const { maskOptions } = await import('./mask.ts')
        parent.soft = { shape, group: layer, ...(await maskOptions(file, mask, entry, local)) }
      } else add(parent, shape, false, undefined, layer)
      return
    }
    if (shape) child.clip = { shape, parent: parent.clip }
    else note('Form has no bounding box', parent.clip?.shape)
    await run([obj], local, child, depth + 1)
  }
  /** Damaged data can still give commands, but no sense. Draw up to the first one that fails. */
  async function run(...args: Parameters<typeof execute>) {
    const outer = damaged,
      list = marks,
      area = region
    damaged = false
    try {
      await execute(...args)
    } catch (e) {
      if (!damaged || !isDamage(e)) throw e
      // The command can fail inside a mask, which has its own list.
      marks = list
      region = area
      for (const obj of args[0]) active.delete(obj)
    } finally {
      damaged = outer
    }
  }
  async function execute(
    sources: Stream[],
    resources: Dict,
    start: State,
    depth: number,
    procedure?: Stream,
    rows?: Row[],
  ) {
    bound(depth <= 24)
    if (depth) strips = false
    budget.tokens -= 8 * (1 + sources.length)
    bound(budget.tokens > 0)
    if (sources.some((obj) => active.has(obj))) bad()
    for (const obj of sources) active.add(obj)
    const code = procedure && (await procedures.read(file, procedure, room))
    let pos = 0
    // Ordinary pages can split one array across streams. Only very large
    // pages need to keep the graphics state across separate lexers.
    const large =
      depth === 0 &&
      sources.reduce((sum, obj) => {
        const n = file.get(obj.dict.get('Length'))
        return sum + (typeof n === 'number' ? n : 0)
      }, 0) >
        // Drawing commands often shrink to a quarter or less.
        2 << 20
    let index = large ? 0 : sources.length
    let held = 0
    // The commands of a dense page can be larger than its picture. What is over 12 MiB counts as
    // memory in use. The rest does not, like the file itself.
    const free = Math.min(12 << 20, room.bytes / 8)
    async function commands(read: (max: number) => Promise<Uint8Array>) {
      room.left += held
      held = 0
      let bytes: Uint8Array
      try {
        const [data, damage] = await file.damages(() => read(room.left + free))
        for (const why of damage) note(why, extent(start.clip))
        if (damage.length) damaged = incomplete = true
        bytes = data
      } catch (e) {
        if (!(e instanceof ImageError) || e.code !== 'LIMIT_EXCEEDED' || budget.bytes < 0) throw e
        return room.full()
      }
      held = Math.max(0, bytes.length - free)
      room.take(held)
      return bytes
    }
    let lex = new Lexer(
      code || large ? new Uint8Array() : await commands((max) => joined(file, sources, max)),
      budget,
    )
    const contour = large ? new Contour() : undefined
    lex.room = mostOperands
    const args: Value[] = [],
      stack: State[] = [],
      marked: boolean[] = []
    let s = { ...start },
      path = new Path(),
      pending: string | undefined
    let tm = identity,
      line = identity,
      textClip: Path | undefined,
      textStart = -1,
      knockout = false,
      shown = true
    const text = reader?.stream(resources)
    const warn = (why: string) => note(why, s.clip?.shape)
    async function setMask(state: State, entry: Dict) {
      const mask = file.get(entry.get('SMask'))
      state.soft = undefined
      if (name(mask) === 'None') return
      const d = dict(mask)
      const obj = stream(file.get(d.get('G')))
      if (obj) await form(obj, state, resources, depth, d)
      else warn('Invalid graphics soft mask skipped')
    }
    function next(x: number, y: number) {
      line = tm = translate(line, x, y)
    }
    function advance(by: number) {
      tm = s.font?.vertical ? translate(tm, 0, by) : translate(tm, by * s.horizontal, 0)
    }
    /** Later marks replace earlier ones where they overlap, instead of mixing with them. */
    async function knock(from: number) {
      if (marks.length <= from) return
      const { group } = await import('./layers.ts')
      const layer = group(marks.splice(from), false, true)
      const edges = layer.extent
      if (!edges) return
      // Whole pixels, because the edges of the marks are smooth already.
      const left = Math.floor(edges.left),
        top = Math.floor(edges.top)
      const box = rectangle(
        identity,
        left,
        top,
        Math.ceil(edges.right) - left,
        Math.ceil(edges.bottom) - top,
      )
      add(initial(identity), box.fill(room), false, undefined, layer)
    }
    async function show(v: Value | undefined) {
      await detail(
        () => showString(v),
        () => warn('Text skipped. Save a copy with embedded fonts.'),
      )
    }
    async function showString(v: Value | undefined) {
      if (!(v instanceof Uint8Array)) bad()
      if (!v.length) return
      if (!s.font) {
        if (!shown || (!text && s.mode === 3)) return
        // In a file that was cut off, the font is one of the parts that are gone.
        const isDamaged = file.rebuilt || file.repaired
        if (isDamaged && !text) {
          warn('Text skipped. The PDF is damaged or incomplete.')
          return
        }
        const error = isDamaged
          ? new ImageError(
              'INVALID_INPUT',
              'The PDF is damaged or incomplete. The font of this text is not in the file. Get another copy of the file.',
            )
          : unsupportedOperation(
              'Cannot read text without a PDF font. Save a copy with embedded fonts.',
            )
        if (!text) throw error
        // The other words of the page can still be right.
        failed ??= error
        warn('Text without a font skipped. Check the drawing.')
        return
      }
      room.take(v.length * (text ? 768 : s.mode >= 4 ? 480 : 96))
      await showGlyphs(s.font.glyphs(v))
    }
    async function showGlyphs(items: readonly PageGlyph[]) {
      const face = s.font ?? bad()
      if (shown && s.textKnockout && (s.ca < 1 || s.CA < 1 || s.soft || s.blend)) knockout = true
      for (const glyph of items) {
        glyphNumber++
        if (
          capture &&
          shown &&
          s.mode !== 3 &&
          s.mode !== 7 &&
          s.size &&
          s.horizontal &&
          capture.value.length <= 8192
        )
          capture.value += glyph.text ?? '�'
        const space = glyph.bytes === 1 && glyph.code === 32
        if (text) {
          if (shown) text.glyph(s, tm, glyph, glyphNumber)
        } else if (shown && s.mode !== 3) {
          const [x, y] = glyph.origin ?? [0, 0]
          const m = multiply(multiply(s.matrix, tm), [
            s.size * s.horizontal,
            0,
            0,
            s.size,
            0,
            s.rise,
          ])
          const { outline, procedure } = glyph
          if (procedure) {
            if (glyph.issue) warn(glyph.issue)
            else readable = true
            // A glyph of a Type 3 font paints with its own small program. Text modes do not apply.
            const matrix = multiply(m, procedure.matrix)
            const own = procedure.resources ?? resources
            const outer = ofLetter
            ofLetter = true
            try {
              await run([procedure.content], own, { ...s, matrix }, depth + 1, procedure.content)
            } finally {
              ofLetter = outer
            }
          } else if (outline?.length) {
            const at = x || y ? translate(m, -x, -y) : m
            // A repeated warning about a letter of a pattern cell has no place of its own.
            const isNear =
              s.mode >= 4 ||
              (!!glyph.issue && region !== pageRegion) ||
              glyphs.reaches(outline, at, glyph.width, region, s.mode ? penRoom(s) : 0)
            const top = glyph.fontHeight ?? face.height
            if (!isNear) {
              if (!s.mode) glyphs.prepare(outline, at, s.flat, room, top)
              if (glyph.unknown) missing = true
              else readable = true
              advance(s.size * glyph.width + s.char + (space ? s.word : 0))
              continue
            }
            const drawn = s.mode ? glyphPath(outline, at, s.flat, room) : undefined
            const shape = drawn ? drawn.fill(room) : glyphs.fill(outline, at, s.flat, room, top)
            if (!shape.mask) strips = false
            const stroke =
              drawn && (s.mode % 4 === 1 || s.mode % 4 === 2)
                ? drawn.stroke(room, s, true)
                : undefined
            if (glyph.issue)
              note(
                glyph.issue,
                stroke ? strokeBounds(shape, stroke, at, glyph.width) : shape,
                glyph.drawnWith,
                face.label,
              )
            if (glyph.unknown) missing = true
            else readable = true
            if (s.mode % 4 === 0 || s.mode % 4 === 2)
              add(s, shape, false, undefined, undefined, glyph.text ?? '')
            if (stroke) add(s, stroke, true, undefined, undefined, glyph.text ?? '')
            if (drawn && s.mode >= 4) {
              textClip ??= new Path()
              textClip.parts.push(...drawn.parts)
            }
          } else if (s.mode >= 4) textClip ??= new Path()
        } else if (shown && s.mode >= 4) textClip ??= new Path()
        advance(s.size * glyph.width + s.char + (space ? s.word : 0))
      }
    }
    if (rows) {
      for (const row of rows) {
        tm = translate(identity, row.x, row.y)
        s.fill.rgb = row.rgb
        s.char = row.spacing
        room.take(row.glyphs.length * (text ? 768 : 96))
        await showGlyphs(row.glyphs)
      }
      text?.close()
      return
    }
    const at = (i: number) => point(s.matrix, numeric(args[i]), numeric(args[i + 1]))
    // Setting the length to 0 would drop the storage of the list, and most of the time goes there.
    const clear = () => {
      while (args.length) args.pop()
      lex.room = mostOperands
    }
    // After d1 a Type 3 glyph has the color of the text.
    let stencil = false
    let steps = 0
    // Up to this place of the commands nothing can be passed over.
    let slowly = 0
    for (;;) {
      if (++steps % 256 === 1 && budget.turns.due) await budget.turns.next()
      if (!code) {
        lex.skip()
        while (lex.p >= lex.b.length && index < sources.length) {
          const obj = sources[index++] ?? bad()
          lex = new Lexer(await commands((max) => file.program(obj, max)), budget)
          lex.room = mostOperands
          lex.skip()
          slowly = 0
        }
      }
      if (code ? pos >= code.length : lex.p >= lex.b.length) break
      let v: Value
      try {
        v = code ? (code[pos++] ?? null) : lex.value()
      } catch (error) {
        // Viewers pass over a sign that makes no sense and look for the next command.
        if (damaged || depth || !isDamage(error)) throw error
        failed ??= error
        warn('Incomplete PDF content. Check the page.')
        lex.p++
        clear()
        continue
      }
      if (!v || typeof v !== 'object' || !('op' in v)) {
        bound(args.length < 512)
        args.push(v)
        continue
      }
      const op = v.op
      if (strips && !simple.has(op)) strips = false
      if (
        contour &&
        op === 'l' &&
        args.length === 2 &&
        typeof args[0] === 'number' &&
        typeof args[1] === 'number'
      ) {
        bound(--room.lines >= 0)
        // Charge literal coordinate pairs against the line budget instead.
        budget.tokens += 3
      }
      if ((stencil && colors.has(op)) || text?.skip(op, args, s, marked.length)) {
        clear()
        if (text && !code && lex.p >= slowly) slowly = text.pass(lex, op, s.matrix, large)
        continue
      }
      const a = args[0],
        b = args[1],
        m = s.matrix
      const before = marks,
        area = region,
        open = active.size
      try {
        switch (op) {
          case 'q':
            bound(stack.length < 1024)
            stack.push({ ...s })
            break
          case 'Q':
            if (stack.length) s = stack.pop() ?? s
            else warn('Incomplete PDF content. Check the page.')
            break
          case 'cm':
            s.matrix = multiply(m, file.nums(args, 6))
            break
          case 'gs': {
            const entry = resource(file, resources, 'ExtGState', a)
            if (!(entry instanceof Map)) {
              warn('Incomplete PDF content. Check the page.')
              break
            }
            if (text) text.graphics(entry)
            else {
              graphics(file, s, entry, warn)
              if (entry.has('SMask')) {
                strips = false
                await setMask(s, entry)
              }
              if (s.blend || s.ca !== 1) strips = false
            }
            if (entry.has('Font')) {
              const [id, size] = list(file.get(entry.get('Font')))
              s.font = undefined
              await detail(
                async () => {
                  s.font = await font(file.get(id))
                },
                () => warn('Damaged font skipped'),
              )
              s.size = numeric(file.get(size))
            }
            break
          }
          case 'd':
          case 'w':
          case 'i':
          case 'j':
          case 'J':
          case 'M':
            lineStyle(s, op, op === 'd' ? args : a, file)
            break
          case 'm':
            path.take(room, 128)
            path.move(at(0))
            if (code || text) break
            if (
              small &&
              lex.p >= slowly &&
              path.parts.length === 1 &&
              contour?.simplified !== false
            ) {
              const { x, y } = path.current()
              const stop = passOutside(lex, m, x, y, region, penRoom(s), room, large)
              if (stop === undefined) {
                room.left += path.taken
                path = new Path()
                break
              }
              slowly = stop
            }
            while (segments(lex, path, m, s.flat, room, contour) === 4096)
              if (budget.turns.due) await budget.turns.next()
            break
          case 'l':
            if (contour && args.length === 2) {
              if (contour.line(path, at(0))) path.take(room, 64)
            } else {
              path.take(room, 64)
              path.line(at(0))
            }
            break
          case 'c':
            path.curve(at(0), at(2), at(4), s.flat, room)
            break
          case 'v':
            path.curve(path.current(), at(0), at(2), s.flat, room)
            break
          case 'y':
            path.curve(at(0), at(2), at(2), s.flat, room)
            break
          case 'h':
            path.close()
            break
          case 're': {
            path.take(room, 320)
            const part = rectangle(m, numeric(a), numeric(b), numeric(args[2]), numeric(args[3]))
            path.closed.add(path.parts.length)
            path.parts.push(...part.parts)
            break
          }
          case 'W':
          case 'W*':
            pending = op
            break
          case 'n':
          case 'f':
          case 'F':
          case 'f*':
          case 'B':
          case 'b':
          case 'b*':
          case 'B*':
          case 'S':
          case 's':
            if (op === 's' || op.startsWith('b')) path.close()
            if (shown) {
              const first = marks.length
              if (op !== 'n' && op !== 'S' && op !== 's' && path.reaches(region)) {
                const shape = path.fill(room, op.endsWith('*'))
                if (shape.rectangle && !pending) shape.snapRule()
                if (outside(shape)) room.left += shape.taken
                else add(s, lean(s, shape))
              }
              if ('BbSs'.includes(op[0] ?? '') && path.reaches(region, penRoom(s))) {
                const shape = path.stroke(room, s)
                if (outside(shape)) room.left += shape.taken
                else add(s, lean(s, shape), true)
              }
              // ISO 32000-1, 11.7.4.4: the line of one command does not mix with its own fill.
              if (marks.length === first + 2 && (s.CA < 1 || s.soft || s.blend)) await knock(first)
            }
            if (pending) {
              room.take(256)
              s.clip = { shape: path.fill(room, pending === 'W*'), parent: s.clip }
            }
            room.left += path.taken
            path = new Path()
            pending = undefined
            break
          case 'G':
          case 'g':
          case 'K':
          case 'k':
          case 'rg':
          case 'RG':
          case 'CS':
          case 'cs':
          case 'SC':
          case 'sc':
          case 'SCN':
          case 'scn': {
            const field = op === op.toLowerCase() ? 'fill' : 'stroke'
            const code = op.toLowerCase()
            // Finding a color space takes as long as reading ten numbers.
            if (code === 'cs') budget.tokens -= 10
            if (code === 'cs') s[field] = await inkSpace(file, resources, name(a) ?? bad())
            else if (code === 'scn' && name(args.at(-1))) {
              await detail(
                async () => {
                  const value = resource(file, resources, 'Pattern', args.pop())
                  if (!value) bad()
                  const obj = stream(value)
                  const d = obj?.dict ?? dict(value)
                  const base = d.has('Matrix')
                    ? multiply(start.matrix, file.nums(d.get('Matrix'), 6))
                    : start.matrix
                  const type = integer(file.get(d.get('PatternType')))
                  if (type === 2) {
                    const { shading } = await import('./shade.ts')
                    const [pattern, damage] = await file.damages(() =>
                      shading(file, resources, file.get(d.get('Shading')), base, true, room),
                    )
                    const ext = file.get(d.get('ExtGState'))
                    const temp = { ...s, matrix: base }
                    const settings = ext ? dict(ext) : undefined
                    if (settings?.has('SMask')) await setMask(temp, settings)
                    s[field] = {
                      rgb: 0,
                      space: 'Pattern',
                      pattern,
                      ...(settings && { settings, mask: temp.soft }),
                      ...(damage.length && { damage }),
                    }
                  } else if (type === 1 && obj) {
                    const { tile } = await import('./tiles.ts')
                    const paint = integer(file.get(d.get('PaintType')))
                    if (paint !== 1 && paint !== 2) bad()
                    const ink = paint === 2 ? setInk(s[field], file.nums(args)) : undefined
                    const pattern = await tile(file, d, base, room, async (matrix, area) => {
                      const outer = marks,
                        previous = region
                      marks = []
                      region = area
                      const child = initial(matrix)
                      if (ink) child.fill = child.stroke = { space: 'DeviceRGB', rgb: ink.rgb }
                      await run(
                        [obj],
                        dict(file.get(d.get('Resources')) ?? resources),
                        child,
                        depth + 1,
                      )
                      if (!marks.length && failed) throw failed
                      const cell = marks
                      marks = outer
                      region = previous
                      return cell
                    })
                    s[field] = ink ? { ...ink, pattern } : { space: 'Pattern', pattern, rgb: 0 }
                  } else bad()
                },
                () => {
                  s[field] = {
                    rgb: 0,
                    space: 'Pattern',
                    none: true,
                    issue: 'Pattern skipped. Check the fill or stroke.',
                  }
                },
              )
            } else {
              const base = code.startsWith('sc')
                ? s[field]
                : await inkSpace(
                    file,
                    resources,
                    code === 'g' ? 'DeviceGray' : code === 'k' ? 'DeviceCMYK' : 'DeviceRGB',
                  )
              s[field] = setInk(base, file.nums(args))
            }
            break
          }
          case 'sh': {
            if (!shown) break
            await detail(
              async () => {
                const value = resource(file, resources, 'Shading', a)
                if (!value) bad()
                const { shading } = await import('./shade.ts')
                const [layer, damage] = await file.damages(() =>
                  shading(file, resources, value, m, false, room),
                )
                for (const why of damage) note(why, extent(s.clip))
                add(
                  s,
                  rectangle(identity, region.x, region.y, region.width, region.height).fill(room),
                  false,
                  undefined,
                  layer,
                )
              },
              () => warn('Shading skipped. Check the gradient.'),
            )
            break
          }
          case 'BI':
          case 'Do': {
            let label = 'External object'
            await detail(
              async () => {
                const obj =
                  op === 'BI'
                    ? code
                      ? (stream(code[pos++]) ?? bad())
                      : inline(lex, file)
                    : (stream(resource(file, resources, 'XObject', a)) ?? bad())
                if (!shown || !visible(obj.dict.get('OC'))) return
                const kind = op === 'BI' ? 'Image' : name(file.get(obj.dict.get('Subtype')))
                label = kind ?? label
                if (kind === 'Form') await form(obj, s, resources, depth)
                else if (kind === 'Image') {
                  if (text) text.picture(s)
                  else await image(obj, s, resources, !!procedure)
                } else warn('Unknown external object skipped')
              },
              () => warn(`${label} skipped. Check the original PDF.`),
            )
            break
          }
          case 'BT':
            knockout = false
            textStart = marks.length
            tm = line = identity
            break
          case 'ET':
            // A transparent text object normally knocks out earlier letters where they overlap.
            if (knockout && textStart >= 0) await knock(textStart)
            textStart = -1
            if (textClip) {
              s.clip = { shape: textClip.fill(room), parent: s.clip }
              textClip = undefined
            }
            break
          case 'Tc':
            s.char = numeric(a)
            break
          case 'Tw':
            s.word = numeric(a)
            break
          case 'Tz':
            s.horizontal = numeric(a) / 100
            break
          case 'TL':
            s.leading = numeric(a)
            break
          case 'Tr':
            s.mode = integer(a)
            if (s.mode > 7) bad()
            break
          case 'Ts':
            s.rise = numeric(a)
            break
          case 'Tf':
            s.font = undefined
            await detail(
              async () => {
                s.font = await font(resource(file, resources, 'Font', a))
              },
              () => warn('Damaged font skipped'),
            )
            s.size = numeric(b)
            break
          case 'Tm':
            tm = line = multiply(identity, file.nums(args, 6))
            break
          case 'Td':
          case 'TD':
            if (op === 'TD') s.leading = -numeric(b)
            next(numeric(a), numeric(b))
            break
          case 'T*':
            next(0, -s.leading)
            break
          case 'Tj':
            await show(a)
            break
          case "'":
            next(0, -s.leading)
            await show(a)
            break
          case '"':
            s.word = numeric(a)
            s.char = numeric(b)
            next(0, -s.leading)
            await show(args[2])
            break
          case 'TJ':
            for (const item of list(a)) {
              if (typeof item === 'number') advance((-item * s.size) / 1000)
              else await show(item)
            }
            break
          case 'BMC':
          case 'BDC':
            bound(marked.length < 1024)
            marked.push(shown)
            if (op === 'BDC' && name(a) === 'OC')
              shown = shown && visible(name(b) ? resource(file, resources, 'Properties', b) : b)
            break
          case 'EMC':
            if (!marked.length) warn('Incomplete PDF content. Check the page.')
            shown = marked.pop() ?? shown
            break
          case 'ri':
          case 'BX':
          case 'EX':
          case 'DP':
          case 'MP':
          case 'd0':
            break
          case 'd1':
            stencil = true
            s.stroke = s.fill
            break
          default:
            if (shown) warn(`Unknown PDF operator ${op} skipped`)
        }
      } catch (error) {
        // Viewers pass over a command with wrong values and go on with the next one.
        // A damaged form is left out as a whole. Without a layer or a mask, hidden parts could show.
        if (damaged || depth || op === 'BDC' || op === 'gs' || !isDamage(error)) throw error
        failed ??= error
        // The command can fail inside a mask or a tile, which has its own list.
        marks = before
        region = area
        let i = 0
        for (const obj of active) if (++i > open) active.delete(obj)
        warn('Incomplete PDF content. Check the page.')
      }
      clear()
    }
    if (args.length || stack.length || marked.length || textClip)
      warn('Incomplete PDF content. Check the page.')
    if (contour?.simplified)
      note('Dense paths simplified within 0.125 pixel. Check fine map details.')
    text?.close()
    room.left += held
    for (const obj of sources) active.delete(obj)
  }
  const contents = file.get(node.get('Contents'))
  if (contents) {
    const parts = (Array.isArray(contents) ? contents : [contents]).map((item) =>
      stream(file.get(item)),
    )
    const found = parts.filter((part) => part !== undefined)
    if (!found.length && parts.length) bad()
    if (found.length < parts.length) note('Incomplete PDF content. Check the page.')
    await run(found, res, initial(matrix), 0)
  }
  // An empty page can be right, but not if it names contents that the file does not have.
  else if (node.get('Contents'))
    note('The contents of this page are missing in the file. Look for another copy.')
  if (node.has('Annots')) {
    const { annotations } = await import('./annotations.ts')
    await annotations({
      file,
      root,
      node,
      res,
      matrix,
      room,
      visible,
      note,
      add,
      font,
      reader,
      region,
      detail: (action, skipped) => detail(action, skipped, true),
      show: (state, rows) => run([], res, state, 0, undefined, rows),
      async saved(obj, state, keep) {
        if (!keep) return form(obj, state, res, 0, undefined, !!state.blend)
        const length = marks.length,
          letters = reader?.letters.length ?? 0
        const before = { readable, missing, failed }
        capture = { value: '', previous: new Map() }
        try {
          await form(obj, state, res, 0, undefined, !!state.blend)
          const probe = capture
          capture = undefined
          if (!keep(probe.value)) {
            for (const [kind, old] of probe.previous) {
              if (old) notes.set(kind, old)
              else notes.delete(kind)
            }
            marks.length = length
            if (reader) reader.letters.length = letters
            ;({ readable, missing, failed } = before)
          }
        } finally {
          capture = undefined
        }
      },
    })
  }
  if (failed && !(reader ? reader.letters.length : marks.length)) throw failed
  if (incomplete && !marks.length && !reader) throw damagedData()
  if (missing && !readable)
    throw unsupportedOperation(
      'Cannot identify the text. Save the PDF with embedded fonts and character maps.',
    )
  const pageGroup = file.get(node.get('Group'))
  if (!reader && pageGroup) {
    const g = dict(pageGroup)
    const { group } = await import('./layers.ts')
    const layer = group(marks, true, file.get(g.get('K')) === true)
    marks = []
    if (name(file.get(g.get('CS'))) === 'DeviceCMYK') note('CMYK page blended in RGB')
    add(
      initial(matrix),
      rectangle(identity, region.x, region.y, region.width, region.height).fill(room),
      false,
      undefined,
      layer,
    )
  }
  if (file.rebuilt || file.repaired) note('Repaired PDF. Check the page number and contents.')
  const result: Note[] = []
  for (const { kind, count, box } of notes.values()) {
    box.x -= pageRegion.x
    box.y -= pageRegion.y
    result.push({ kind, count, box })
  }
  // Bound both the saved list and the work to scan it. Even if every mark covers the same
  // strip, these boxes and edges fit well below the default 600 million steps.
  if (
    strips &&
    !failed &&
    !incomplete &&
    marks.length <= 1024 &&
    room.bytes - room.left <= 4 << 20 &&
    marks.every(
      ({ shape, clip }) =>
        !clip &&
        (shape.mask ||
          (shape.rectangle &&
            (Math.ceil(shape.right) - Math.floor(shape.left)) *
              (Math.ceil(shape.bottom) - Math.floor(shape.top)) <=
              131072)),
    )
  )
    stripDrawings.add(marks)
  return { marks, notes: result }
}
