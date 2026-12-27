import { throwIfAborted } from '../abort.ts'
import type { DrawnPage } from '../picture.ts'
import type { File } from '../readers/pdf/file.ts'
import { type Matrix, multiply } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bad, bound, type Dict, type Lexer, name, type Value } from '../readers/pdf/syntax.ts'
import type { PageFont, PageFontOptions, PageGlyph } from './font.ts'
import { insides } from './fonts/index.ts'
import type { DrawOptions } from './index.ts'
import { batchText, checkPaint, drawnPages } from './paint-order.ts'
import { passPaths } from './pass.ts'
import { Edges, type Room } from './path.ts'
import { replacement } from './pdf-string.ts'
import { PictureCover, pictureNote } from './picture-cover.ts'
import { type Leaf, program } from './program.ts'
import { Squares } from './squares.ts'
import { resource, type State } from './state.ts'
import { Rules } from './text-rules.ts'
import { isUnit } from './units.ts'
import { WordClip } from './word-clip.ts'
import { type Letter, lines, union, type Word } from './words.ts'

interface View {
  file: File
  root: Dict
  leaf: Leaf
  region: Area
  room: Room
  settings: PageFontOptions
}
export type TextReader = ReturnType<typeof reader>

const boxNote = 'A check box on this page was not read. Look at the picture.'

/** Commands that no word depends on. A path can still become a clip. */
const silent = new Map<string, 'path' | 'paint' | 'color'>([
  ...'m l c v y h re'.split(' ').map((op) => [op, 'path'] as const),
  ...'n f F f* S s b b* B B*'.split(' ').map((op) => [op, 'paint'] as const),
  ...'sh d w i j J M g G k K rg RG cs CS sc scn SC SCN'
    .split(' ')
    .map((op) => [op, 'color'] as const),
])

/** Allow spelling changes such as a ligature or a soft hyphen. Keep signs and unit prefixes. */
function changedValue(tag: string, drawn: string) {
  const plain = (s: string) =>
    s
      .normalize('NFC')
      .replace(/[ﬀ-ﬆ]/gu, (c) => c.normalize('NFKC'))
      .replace(/[\s\u00ad\u200b]/gu, '')
      .replace(/[‐‑−]/gu, '-')
  if (plain(tag) === plain(drawn)) return false
  // A program can start the dots of a list of contents with a space.
  if (/^\.+$/u.test(tag) && !drawn.trim()) return false
  const value = (s: string) =>
    /[\p{N}+−±%‰$€£¥<>≤≥]|^[-.,]$/u.test(s) || s.split(/[\s()[\],:]+/u).some(isUnit)
  return value(tag) || value(drawn)
}

function reader({ file, leaf, region, room, settings }: View) {
  const letters: Letter[] = []
  const cover = new PictureCover(region)
  const squares = new Squares(Math.hypot(leaf.matrix[0], leaf.matrix[1]))
  let painted = false
  let rules =
    batchText in settings && !('limits' in settings && settings.limits) ? new Rules() : undefined
  // Letters that the file does not name, or that only follow from a standard encoding.
  const open = new Map<Letter, { font: PageFont; glyph: PageGlyph }>()
  const fonts = new Set<PageFont>()
  let latest: PageFont | undefined, guessed: ReadonlySet<PageGlyph> | undefined
  const notes = new Map<string, number>()
  function warn(message: string) {
    bound(notes.size < 1024)
    notes.set(message, (notes.get(message) ?? 0) + 1)
  }
  let actual:
    | {
        text: string
        drawn: string
        unknown?: boolean
        start?: number
        base?: number
        multiline?: boolean
        trimmed?: boolean
        first?: Letter
      }
    | undefined
  function finishActual() {
    if (actual?.first && !actual.unknown && changedValue(actual.text, actual.drawn)) {
      actual.first.text = actual.drawn
      warn('ActualText differs from the printed value. Check the printed letters in the picture.')
    }
    if (actual?.first && !actual.first.text && letters.at(-1) === actual.first) letters.pop()
    actual = undefined
  }
  function stream(resources: Dict) {
    let depth = -1
    let path = new WordClip(),
      pending = false
    let textClip: Edges | undefined
    function clip(s: State, shape: Edges) {
      room.take(640)
      s.clip = { shape, parent: s.clip }
    }
    function skip(op: string, args: Value[], s: State, level: number) {
      if (op === 'BDC' && !actual) {
        const id = args[1]
        const d = name(id) ? resource(file, resources, 'Properties', id) : id
        const bytes = d instanceof Map && file.get(d.get('ActualText'))
        if (bytes instanceof Uint8Array) {
          room.take(bytes.length * 8)
          actual = { text: replacement(bytes), drawn: '' }
          depth = level + 1
        }
      }
      if (op === 'EMC' && depth === level) {
        finishActual()
        depth = -1
      }
      if (op === 'ET' && textClip) {
        clip(s, textClip)
        textClip = undefined
        warn('Text clips use letter boxes. Check the drawing.')
      }
      const kind = silent.get(op)
      // A drawing, a change of ink or transparency can hide ordinary black type.
      if (
        !painted &&
        (kind === 'path' ||
          op === 'Do' ||
          op === 'BI' ||
          op === 'gs' ||
          (kind === 'color' &&
            !['d', 'w', 'i', 'j', 'J', 'M'].includes(op) &&
            !(op === 'g' && args[0] === 0)))
      )
        painted = true
      if (rules && (op === 'Do' || op === 'BI' || (kind && !rules.add(op, args, s.matrix))))
        rules = undefined
      // Keep just the bounds until a path ends. Most paths never become clips.
      if (kind === 'path') {
        path.add(op, args, s.matrix)
        squares.add(op, args, s.matrix)
        return true
      }
      if (op === 'W' || op === 'W*') {
        path.odd = op === 'W*'
        pending = true
        return true
      }
      if (kind === 'paint') {
        squares.end(s.matrix, op !== 'n')
        if (pending) {
          path.finish(s.matrix, room)
          clip(s, path)
          path = new WordClip()
        } else path.clear()
        pending = false
        return true
      }
      return kind !== undefined
    }
    /**
     * After a step of a path, pass over the next steps and paths. The result is the place where
     * they stop. Until there each command counts.
     */
    function pass(lex: Lexer, op: string, matrix: Matrix, dense: boolean) {
      if (pending || silent.get(op) !== 'path') return lex.p
      const from = lex.p
      const stop = passPaths(lex, matrix, room, dense)
      if (lex.p > from) {
        if (rules && !rules.passed(lex.b.subarray(from, lex.p), matrix)) rules = undefined
        squares.passed(lex.b, from, lex.p, matrix)
        path.clear()
      }
      return stop
    }
    function glyph(s: State, tm: Matrix, g: PageGlyph, glyphNumber: number) {
      const font = s.font ?? bad()
      const m = multiply(s.matrix, tm)
      // The text scale has no shear. Apply its two scales and rise directly.
      const across = s.size * s.horizontal
      const a = across * m[0],
        b = across * m[1]
      const c = s.size * m[2],
        d = s.size * m[3]
      const x = s.rise * m[2] + m[4],
        y = s.rise * m[3] + m[5]
      if (
        !Number.isFinite(a) ||
        !Number.isFinite(b) ||
        !Number.isFinite(c) ||
        !Number.isFinite(d) ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      )
        bad()
      const size = c === 0 ? Math.abs(d) : Math.hypot(c, d),
        scale = b === 0 ? Math.abs(a) : Math.hypot(a, b)
      if (Math.min(size, scale) < 1e-5 || Math.max(size, scale) > 1e7 || a * d === b * c) {
        warn('Skipped a letter at an extreme size. Check the scale.')
        return
      }
      const vertical = font.vertical
      const dx = vertical ? -c / size : a / scale,
        dy = vertical ? -d / size : b / scale
      const width = vertical ? -g.width * size : g.width * scale
      const h = vertical ? -(g.origin?.[1] ?? 0.88) - 0.12 : (font.descent ?? -0.2)
      const top = vertical ? h + 1 : (font.ascent ?? 0.8)
      const w = vertical ? 1 : g.width || 0.3
      const origin = g.origin?.[0] ?? 0
      const u = x - a * origin,
        v = y - b * origin
      let left = Math.max(region.x, u + Math.min(0, a * w) + Math.min(h * c, top * c))
      let right = Math.min(
        region.x + region.width,
        u + Math.max(0, a * w) + Math.max(h * c, top * c),
      )
      let low = Math.max(region.y, v + Math.min(0, b * w) + Math.min(h * d, top * d))
      let bottom = Math.min(
        region.y + region.height,
        v + Math.max(0, b * w) + Math.max(h * d, top * d),
      )
      let cut = false
      for (let p = s.clip; p; p = p.parent) {
        room.spend(1)
        left = Math.max(left, p.shape.left)
        right = Math.min(right, p.shape.right)
        low = Math.max(low, p.shape.top)
        bottom = Math.min(bottom, p.shape.bottom)
        const { shape } = p
        if (!(shape instanceof WordClip)) continue
        if (shape.outside(left, low, right, bottom)) right = left
        if (shape.exact || right <= left || bottom <= low) continue
        const seen = shape.look(left, low, right, bottom, room)
        if (seen === 'outside') right = left
        if (seen !== 'cut' || cut) continue
        // A clip often touches the empty space around a letter. Look at the middle of it.
        const from = h + (top - h) * 0.25,
          to = h + (top - h) * 0.7
        cut =
          shape.look(
            u + Math.min(0.15 * a * w, 0.85 * a * w) + Math.min(from * c, to * c),
            v + Math.min(0.15 * b * w, 0.85 * b * w) + Math.min(from * d, to * d),
            u + Math.max(0.15 * a * w, 0.85 * a * w) + Math.max(from * c, to * c),
            v + Math.max(0.15 * b * w, 0.85 * b * w) + Math.max(from * d, to * d),
            room,
          ) !== 'inside'
      }
      if (s.mode >= 4) {
        textClip ??= new Edges()
        if (g.text !== ' ' && right > left && bottom > low)
          union(textClip, { left, right, top: low, bottom })
      }
      // The font box includes space above and below the ink. Count only cuts well inside it.
      const trimmed =
        !vertical &&
        !b &&
        !c &&
        a > 0 &&
        d < 0 &&
        (left > u + a * w * 0.4 ||
          right < u + a * w * 0.6 ||
          low > y + d * Math.min(top, 0.48) ||
          bottom < y + d * Math.max(h, 0.12)) &&
        /[\p{L}\p{N}.,%+−-]/u.test(g.text ?? '')
      // Divide ActualText across the full advance, even when only one word is visible.
      const start = x * dx + y * dy,
        base = y * dx - x * dy
      if (actual) {
        if (
          !g.text ||
          g.issue ||
          g.unknown ||
          font.missingMap ||
          insides.get(font)?.guessed.has(g) ||
          /[\p{Cc}\p{Cs}\p{Co}\ufffd]/u.test(g.text)
        )
          actual.unknown = true
        else if (!actual.unknown) {
          bound(actual.drawn.length + g.text.length <= 8192)
          actual.drawn += g.text
        }
        if (trimmed || right <= left || bottom <= low) {
          actual.trimmed = true
          if (actual.first) actual.first.trimmed = true
        }
        actual.start ??= start
        actual.base ??= base
        // A span across lines gives no way to assign words to individual lines.
        if (Math.abs(base - actual.base) > size * 0.5) {
          actual.multiline = true
          if (actual.first) actual.first.sharedBox = true
        }
        if (actual.first) actual.first.end = Math.max(actual.first.end, start + width)
      }
      if (right <= left || bottom <= low) return
      if (actual?.first) {
        union(actual.first, { left, right, top: low, bottom })
        return
      }
      if (font !== latest) {
        latest = font
        guessed = insides.get(font)?.guessed
        fonts.add(font)
      }
      const label = font.label ?? 'unnamed'
      if (!actual && (font.missingMap || g.issue))
        warn(`Check the character map in ${label}. Export with ToUnicode.`)
      let text = actual?.text ?? g.text
      if (!actual && (!text || /[\p{Cc}\p{Cs}\p{Co}\ufffd]/u.test(text))) text = '�'
      if (text === undefined || (!text && !actual)) return
      if (s.mode === 3) warn('Invisible text can contain OCR errors. Check the scan.')
      const letter: Letter = {
        glyphNumber,
        left,
        right,
        top: low,
        bottom,
        dx,
        dy,
        start: actual?.start ?? start,
        end: start + width,
        firstEnd: !actual && text.length === 1 ? start + width : undefined,
        base,
        size,
        raised: s.rise !== 0,
        space: s.mode === 3 ? 0 : ((vertical ? -size : scale) * s.char) / s.size,
        text,
      }
      if (s.mode === 3 || s.mode === 7) letter.invisible = true
      if (cut) letter.cut = true
      if (trimmed || actual?.trimmed) letter.trimmed = true
      if (actual) {
        actual.first = letter
        if (actual.multiline) actual.first.sharedBox = true
      } else if (text === '�' || (guessed?.size && guessed.has(g)))
        open.set(letter, { font, glyph: g })
      letters.push(letter)
    }
    return {
      skip,
      // An opaque fill with normal blending cannot hide a word on its own.
      graphics(entry: Dict) {
        if (entry.size !== 2 || entry.get('ca') !== 1 || name(entry.get('BM')) !== 'Normal')
          rules = undefined
      },
      pass,
      glyph,
      picture(s: State) {
        cover.add(s.matrix, s.clip)
        squares.picture(s.matrix)
      },
      close() {
        if (depth !== -1) finishActual()
      },
    }
  }
  // A popup has no word positions. Give each word the visible annotation box.
  const comments: ReturnType<typeof lines> = []
  function comment(text: string, box: Edges) {
    const x = Math.max(0, Math.floor(box.left) - region.x),
      y = Math.max(0, Math.floor(box.top) - region.y)
    const w = Math.min(region.width, Math.ceil(box.right) - region.x) - x,
      h = Math.min(region.height, Math.ceil(box.bottom) - region.y) - y
    const words = text.trim().split(/\s+/u).filter(Boolean)
    if (words.length) {
      warn('Comment words share the annotation box.')
      comments.push(words.map((word) => [word, x, y, w, h]))
    }
  }
  return {
    stream,
    needsDrawing: (rows: Word[][], warned: boolean) =>
      painted && (!rules || warned || notes.size > 0 || rules.touches(rows)),
    letters,
    cover,
    squares,
    open,
    fonts,
    notes,
    warn,
    comments,
    comment,
    reset() {
      actual = undefined
    },
  }
}
/** The words of a page or of a part of it. */
export interface TextOfPage {
  readonly width: number
  readonly height: number
  /** One list for each line, with one entry for each word. */
  readonly lines: Word[][]
  readonly notes: string[]
  /** Who read the words from the picture, when the file stores none. */
  readonly readBy?: string
  /** How sure the reader is of each word in `lines`, from 0 to 1, or null when it does not say. */
  readonly confidence?: (number | null)[][]
  /** The page has no stored words and its picture is empty, so nobody was asked to read it. */
  readonly blank?: boolean
  /** A picture covers most of the page and has words that nobody read. `lines` has the stored ones. */
  readonly unreadPicture?: boolean
}

export async function readText(
  view: View,
  draw: (options: DrawOptions) => Promise<DrawnPage>,
): Promise<TextOfPage> {
  const { file, root, leaf, region, room, settings } = view
  const text = reader(view)
  const result = await program(file, root, leaf, region, room, settings, text)
  throwIfAborted(settings.signal)
  let { letters } = text
  if (text.open.size) {
    const { identify } = await import('./fonts/letters.ts')
    const { procedures } = await import('./fonts/procedure.ts')
    const painter = procedures(file, root, leaf.res, settings, room)
    await identify(text.open, text.fonts, insides, painter, text.warn, room, file.budget.turns)
    throwIfAborted(settings.signal)
    letters = letters.filter((letter) => letter.text)
  }
  const { found, isDrawing } = text.squares
  let looked: Awaited<ReturnType<typeof import('./boxes.ts').addBoxes>> | undefined
  if (found.length && !isDrawing && letters.length) {
    const { addBoxes } = await import('./boxes.ts')
    const scale = Math.hypot(leaf.matrix[0], leaf.matrix[1])
    looked = await addBoxes(
      letters,
      found,
      { size: leaf.size, region, scale },
      draw,
      settings.signal,
    )
    if (looked.unsure) text.warn(boxNote)
  }
  const rows = lines(
    letters,
    region,
    leaf.matrix[0] <= 0,
    text.warn,
    undefined,
    batchText in settings,
  )
  if (text.needsDrawing(rows, result.notes.length > 0) || leaf.node.has('Annots'))
    checkPaint.add(rows)
  const isWhole = region.width >= leaf.size[0] - 1 && region.height >= leaf.size[1] - 1
  // Invisible words come from a scan, and they have a note of their own.
  const isPicture = isWhole && !letters.some((a) => a.invisible) && text.cover.hasMost(rows)
  for (const row of text.comments) rows.push(row)
  const notes = [...text.notes, ...result.notes.map((n) => [n.kind, n.count] as const)].map(
    ([message, n]) => `${n} × ${message}`,
  )
  if (!rows.length)
    return {
      width: region.width,
      height: region.height,
      lines: rows,
      notes: [
        [
          'No text in this area. A scan needs OCR, which a function in "words" can do.',
          ...notes,
        ].join(' '),
      ],
    }
  if (isPicture) notes.push(pictureNote)
  if (looked?.drawing) drawnPages.set(rows, looked.drawing)
  return { width: region.width, height: region.height, lines: rows, notes }
}
