import { throwIfAborted } from '../abort.ts'
import { ImageError, unsupportedOperation } from '../errors.ts'
import { noInk, paint } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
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
import type { PageFont, PageFontOptions } from './font.ts'
import { openPageFont } from './fonts/index.ts'
import { Glyphs, glyphPath, strokeBounds } from './glyph.ts'
import { Contour } from './map.ts'
import { type Edges, identity, inverse, Path, point, type Room, rectangle } from './path.ts'
import { loadPicture, type Picture, place, prepare } from './pictures.ts'
import type { Mark } from './scan.ts'
import {
  graphics,
  initial,
  inkSpace,
  layers,
  lineStyle,
  list,
  numeric,
  pageColors,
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
const colors = new Set('g G rg RG k K cs CS sc SC scn SCN ri'.split(' '))

export async function program(
  file: File,
  root: Dict,
  { node, res, matrix }: Leaf,
  region: Area,
  room: Room,
  options: PageFontOptions,
  _unused?: undefined,
  reader?: TextReader,
) {
  let marks: Mark[] = []
  const pageRegion = region
  const notes = new Map<string, Note>()
  file.budget.tokens = 4_000_000
  const visible = layers(file, root)
  const procedures = new Procedures()
  const glyphs = new Glyphs()
  let readable = false,
    missing = false
  const fonts = new Map<Dict, PageFont>()
  const images = new Map<Stream, Map<Dict, Map<string, Picture>>>()
  let mapLines = 6_000_000
  const active = new Set<Stream>()
  const { budget } = file
  function note(kind: string, edges?: Pick<Edges, 'left' | 'top' | 'right' | 'bottom'>) {
    // A pattern cell can repeat anywhere in the requested area.
    if (region !== pageRegion) edges = undefined
    const left = Math.max(pageRegion.x, Math.floor(edges?.left ?? pageRegion.x)),
      top = Math.max(pageRegion.y, Math.floor(edges?.top ?? pageRegion.y))
    const right = Math.min(pageRegion.x + pageRegion.width, Math.ceil(edges?.right ?? Infinity)),
      bottom = Math.min(pageRegion.y + pageRegion.height, Math.ceil(edges?.bottom ?? Infinity))
    if (right <= left || bottom <= top) return
    const old = notes.get(kind)
    if (!old) bound(notes.size < 1024)
    const x = Math.min(left, old?.box.x ?? Infinity),
      y = Math.min(top, old?.box.y ?? Infinity)
    notes.set(kind, {
      kind,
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
  async function detail(action: () => Promise<void>, skipped: () => void) {
    const outer = marks,
      length = marks.length,
      previous = region,
      count = active.size
    try {
      await action()
    } catch (error) {
      throwIfAborted(options.signal)
      if (reader || !(error instanceof ImageError) || error.code === 'LIMIT_EXCEEDED') throw error
      failed ??= error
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
  function add(s: State, shape: Edges, stroke = false, picture?: Picture, group?: Mark['group']) {
    if (
      !shape.length ||
      shape.right <= region.x ||
      shape.left >= region.x + region.width ||
      shape.bottom <= region.y ||
      shape.top >= region.y + region.height
    )
      return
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
      shape,
      color: ink.rgb,
      opacity: stroke ? s.CA : s.ca,
      clip,
      ...(s.blend && { blend: s.blend }),
      ...(s.soft && { soft: s.soft }),
      ...(s.ais && { ais: true }),
      ...(group && { group }),
      ...(picture ? { picture } : {}),
    })
  }
  async function image(obj: Stream, s: State, resources: Dict) {
    let m = s.matrix
    if (!inverse(m)) return
    // A picture on the device axes covers whole samples up to its outer edge.
    const [a, b, c, d, e, f] = m
    if (!b && !c && Math.abs(a) >= 1 / 255 && Math.abs(d) >= 1 / 255) {
      const x = a > 0 ? Math.floor(e + 1e-8) : Math.ceil(e - 1e-8),
        y = d > 0 ? Math.floor(f + 1e-8) : Math.ceil(f - 1e-8)
      m = [
        (a > 0 ? Math.ceil(e + a - 1e-8) : Math.floor(e + a + 1e-8)) - x,
        0,
        0,
        (d > 0 ? Math.ceil(f + d - 1e-8) : Math.floor(f + d + 1e-8)) - y,
        x,
        y,
      ]
    }
    const shape = rectangle(m, 0, 0, 1, 1).fill(room)
    if (
      shape.right <= region.x ||
      shape.left >= region.x + region.width ||
      shape.bottom <= region.y ||
      shape.top >= region.y + region.height
    )
      return
    const entries = images.get(obj) ?? new Map<Dict, Map<string, Picture>>()
    const cache = entries.get(resources) ?? new Map<string, Picture>()
    // A reduction that ends on a pixel boundary includes that endpoint.
    const edges =
      b || c
        ? 0
        : (a > 0 && Math.abs(e + a - Math.round(e + a)) < 1e-8 ? 1 : 0) +
          (d < 0 && Math.abs(f - Math.round(f)) < 1e-8 ? 2 : 0)
    const key = [Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]), edges].join(',')
    let pic = cache.get(key)
    if (!pic) {
      try {
        const colors = pageColors(file, resources, obj.dict, !!obj.inline)
        if (noInk(file, resources, colors.get('ColorSpace'))) return
        const source = colors === obj.dict ? obj : { ...obj, dict: colors }
        pic = await loadPicture(file, source, resources, m, room, edges)
      } catch (e) {
        throwIfAborted(options.signal)
        if (!(e instanceof ImageError) || e.code === 'LIMIT_EXCEEDED') throw e
        failed ??= e
        note(`Picture skipped. ${e.message}`, shape)
        return
      }
      prepare(pic)
      cache.set(key, pic)
      entries.set(resources, cache)
      images.set(obj, entries)
    }
    add(s, shape, false, place(pic, m))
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
  async function run(
    sources: Stream[],
    resources: Dict,
    start: State,
    depth: number,
    procedure?: Stream,
  ) {
    bound(depth <= 24)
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
    let lex = new Lexer(code || large ? new Uint8Array() : await joined(file, sources), budget)
    let size = 0
    const contour = large ? new Contour() : undefined
    let transient = 0
    lex.room = 128 << 20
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
        throw unsupportedOperation(
          'Cannot read text without a PDF font. Save a copy with embedded fonts.',
        )
      }
      room.take(v.length * (text ? 768 : s.mode >= 4 ? 480 : 96))
      if (shown && s.textKnockout && (s.ca < 1 || s.CA < 1 || s.soft || s.blend)) knockout = true
      for (const glyph of s.font.glyphs(v)) {
        const space = glyph.bytes === 1 && glyph.code === 32
        if (text) {
          if (shown) text.glyph(s, tm, glyph)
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
            await run([procedure.content], own, { ...s, matrix }, depth + 1, procedure.content)
          } else if (outline?.length) {
            const at = x || y ? translate(m, -x, -y) : m
            const drawn = s.mode ? glyphPath(outline, at, s.flat, room) : undefined
            const shape = drawn
              ? drawn.fill(room)
              : glyphs.fill(outline, at, s.flat, room, s.font.height)
            const stroke =
              drawn && (s.mode % 4 === 1 || s.mode % 4 === 2)
                ? drawn.stroke(room, s, true)
                : undefined
            if (glyph.issue)
              note(glyph.issue, stroke ? strokeBounds(shape, stroke, at, glyph.width) : shape)
            if (glyph.unknown) missing = true
            else readable = true
            if (s.mode % 4 === 0 || s.mode % 4 === 2) add(s, shape)
            if (stroke) add(s, stroke, true)
            if (drawn && s.mode >= 4) {
              textClip ??= new Path()
              textClip.parts.push(...drawn.parts)
            }
          } else if (s.mode >= 4) textClip ??= new Path()
        } else if (shown && s.mode >= 4) textClip ??= new Path()
        advance(s.size * glyph.width + s.char + (space ? s.word : 0))
      }
    }
    // After d1 a Type 3 glyph has the color of the text.
    let stencil = false
    let steps = 0
    for (;;) {
      if (++steps % 256 === 1 && budget.turns.due) await budget.turns.next()
      if (!code) {
        lex.skip()
        while (lex.p >= lex.b.length && index < sources.length) {
          const obj = sources[index++] ?? bad()
          const bytes = await file.data(obj, false, undefined, 12 << 20)
          size += bytes.length
          bound(size <= 80 << 20)
          const storage = lex.room
          lex = new Lexer(bytes, budget)
          lex.room = storage
          lex.skip()
        }
      }
      if (code ? pos >= code.length : lex.p >= lex.b.length) break
      const v = code ? (code[pos++] ?? null) : lex.value()
      if (!v || typeof v !== 'object' || !('op' in v)) {
        bound(args.length < 512)
        args.push(v)
        continue
      }
      const op = v.op
      if (
        contour &&
        op === 'l' &&
        args.length === 2 &&
        typeof args[0] === 'number' &&
        typeof args[1] === 'number'
      ) {
        bound(--mapLines >= 0)
        // Charge literal coordinate pairs against the line budget instead.
        budget.tokens += 3
        lex.room += 144
      }
      if ((stencil && colors.has(op)) || text?.skip(op, args, s, marked.length)) {
        args.length = 0
        continue
      }
      const a = args[0],
        b = args[1],
        m = s.matrix
      const at = (i: number) => point(m, numeric(args[i]), numeric(args[i + 1]))
      switch (op) {
        case 'q':
          bound(stack.length < 1024)
          stack.push({ ...s })
          break
        case 'Q':
          s = stack.pop() ?? bad()
          break
        case 'cm':
          s.matrix = multiply(m, file.nums(args, 6))
          break
        case 'gs': {
          const entry = dict(resource(file, resources, 'ExtGState', a))
          if (!text) {
            graphics(file, s, entry, warn)
            if (entry.has('SMask')) await setMask(s, entry)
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
          room.take(128)
          path.move(at(0))
          break
        case 'l':
          if (contour && args.length === 2) {
            if (contour.line(path, at(0))) {
              room.take(64)
              transient += 64
            }
          } else {
            room.take(64)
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
          room.take(320)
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
            if (op !== 'n' && op !== 'S' && op !== 's') {
              const shape = path.fill(room, op.endsWith('*'))
              if (shape.rectangle && !pending) shape.snapRule()
              add(s, shape)
            }
            if ('BbSs'.includes(op[0] ?? '')) add(s, path.stroke(room, s), true)
          }
          if (pending) {
            room.take(256)
            s.clip = { shape: path.fill(room, pending === 'W*'), parent: s.clip }
          }
          room.left += transient
          transient = 0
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
                  const pattern = await shading(
                    file,
                    resources,
                    file.get(d.get('Shading')),
                    base,
                    true,
                    room,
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
              const layer = await shading(file, resources, value, m, false, room)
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
                if (!text) await image(obj, s, resources)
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
          if (knockout && textStart >= 0 && marks.length > textStart) {
            const { group } = await import('./layers.ts')
            const letters = marks.splice(textStart)
            let left = Infinity,
              top = Infinity,
              right = -Infinity,
              bottom = -Infinity
            for (const { shape } of letters) {
              left = Math.min(left, Math.floor(shape.left))
              top = Math.min(top, Math.floor(shape.top))
              right = Math.max(right, Math.ceil(shape.right))
              bottom = Math.max(bottom, Math.ceil(shape.bottom))
            }
            const box = rectangle(identity, left, top, right - left, bottom - top).fill(room)
            add(initial(identity), box, false, undefined, group(letters, false, true))
          }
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
          shown = marked.pop() ?? bad()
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
      args.length = 0
    }
    if (args.length || stack.length || marked.length || textClip)
      warn('Incomplete PDF content. Check the page.')
    if (contour?.simplified)
      note('Dense paths simplified within 0.125 pixel. Check fine map details.')
    text?.close()
    for (const obj of sources) active.delete(obj)
  }
  const contents = file.get(node.get('Contents'))
  if (contents)
    await run(
      (Array.isArray(contents) ? contents : [contents]).map(
        (item) => stream(file.get(item)) ?? bad(),
      ),
      res,
      initial(matrix),
      0,
    )
  const annots = file.get(node.get('Annots'))
  const fields = annots && file.get(root.get('AcroForm'))
  const refresh = fields instanceof Map && file.get(fields.get('NeedAppearances')) === true
  if (annots)
    for (const item of list(annots)) {
      bound(--budget.tokens >= 0)
      let where: Edges | undefined
      await detail(
        async () => {
          const d = dict(file.get(item))
          const flags = integer(file.get(d.get('F')) ?? 0)
          if (flags & 34 || !visible(d.get('OC'))) return
          const ap = file.get(d.get('AP'))
          const normal = ap instanceof Map ? file.get(ap.get('N')) : null
          const obj = stream(
            normal instanceof Map
              ? file.get(normal.get(name(file.get(d.get('AS'))) ?? 'Off'))
              : normal,
          )
          if (reader && !obj) return
          const rect = boxPath(file, identity, d.get('Rect')).fill(room)
          const box = boxPath(file, matrix, d.get('Rect')).fill(room)
          where = box
          if (!obj) {
            const type = name(file.get(d.get('Subtype'))),
              border = file.get(d.get('Border')),
              style = file.get(d.get('BS'))
            if (type === 'Highlight' && d.has('QuadPoints')) {
              const state = initial(matrix)
              state.fill.rgb = paint(file.nums(d.get('C') ?? [1, 1, 0]))
              state.ca = Math.max(0, Math.min(1, numeric(file.get(d.get('CA')) ?? 1)))
              graphics(
                file,
                state,
                new Map([['BM', file.get(d.get('BM')) ?? { name: 'Multiply' }]]),
                (why) => note(why, box),
              )
              const quads = list(file.get(d.get('QuadPoints')))
              if (!quads.length || quads.length % 8) bad()
              room.take(64 * quads.length)
              const path = new Path()
              for (let i = 0; i < quads.length; i += 8) {
                const p = (k: number) =>
                  point(
                    matrix,
                    numeric(file.get(quads[i + k])),
                    numeric(file.get(quads[i + k + 1])),
                  )
                const a = p(0),
                  b = p(2),
                  c = p(4),
                  d = p(6)
                // Both perimeter order and the two text baselines occur in files.
                const reverse = (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) > 0
                path.parts.push(reverse ? [a, b, d, c] : [a, b, c, d])
              }
              add(state, path.fill(room))
              note('Highlight drawn from corners without a saved appearance', box)
              return
            }
            if (
              type !== 'Popup' &&
              !(
                type === 'Link' &&
                (style instanceof Map
                  ? style.get('W') === 0
                  : Array.isArray(border) && border[2] === 0)
              )
            )
              note('Annotation without a normal appearance skipped', box)
            return
          }
          if (!visible(obj.dict.get('OC'))) return
          if (name(file.get(d.get('Subtype'))) === 'Widget') {
            const parent = file.get(d.get('Parent'))
            const value = file.get(
              d.get('V') ?? (parent instanceof Map ? parent.get('V') : undefined),
            )
            if (refresh || (value instanceof Uint8Array && value.length))
              note(
                'Check the form value in a PDF viewer. The saved appearance may be out of date.',
                box,
              )
          }
          const fm = obj.dict.has('Matrix')
            ? multiply(identity, file.nums(obj.dict.get('Matrix'), 6))
            : identity
          const bounds = boxPath(file, fm, obj.dict.get('BBox')).fill(room)
          if (
            !(
              bounds.right > bounds.left &&
              bounds.bottom > bounds.top &&
              rect.right > rect.left &&
              rect.bottom > rect.top
            )
          )
            return
          const sx = (rect.right - rect.left) / (bounds.right - bounds.left),
            sy = (rect.bottom - rect.top) / (bounds.bottom - bounds.top)
          // NoZoom and NoRotate keep the upper left corner fixed.
          let view = matrix
          if (flags & 24) {
            const unit = numeric(file.get(node.get('UserUnit')) ?? 1)
            const zoom = Math.hypot(matrix[0], matrix[1])
            const scale = flags & 8 ? unit : zoom
            const anchor = point(matrix, rect.left, rect.bottom)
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
            view = translate(linear, -rect.left, -rect.bottom)
          }
          const state = initial(
            multiply(view, [
              sx,
              0,
              0,
              sy,
              rect.left - sx * bounds.left,
              rect.top - sy * bounds.top,
            ]),
          )
          if (d.has('BM'))
            graphics(file, state, new Map([['BM', file.get(d.get('BM'))]]), (why) => note(why, box))
          await form(obj, state, res, 0, undefined, !!state.blend)
        },
        () => note('Damaged annotation skipped. Check the original PDF.', where),
      )
    }
  if (failed && !marks.length) throw failed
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
  return { marks, notes: [...notes.values()] }
}
