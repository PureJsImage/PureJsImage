import { throwIfAborted } from '../abort.ts'
import type { File } from '../readers/pdf/file.ts'
import { type Matrix, multiply } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bad, bound, type Dict, name, type Value } from '../readers/pdf/syntax.ts'
import type { PageFontOptions, PageGlyph } from './font.ts'
import { Edges, point, type Room } from './path.ts'
import { type Leaf, program } from './program.ts'
import { numeric, resource, type State } from './state.ts'
import { type Letter, lines, union } from './words.ts'

function replacement(bytes: Uint8Array) {
  bound(bytes.length <= 8192)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
    return new TextDecoder().decode(bytes)
  // PDFDocEncoding differs from Latin-1 at these positions.
  let text = ''
  for (const c of bytes) {
    text +=
      (c >= 128 ? '•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž�€'[c - 128] : '˘ˇˆ˙˝˛˚˜'[c - 24]) ??
      String.fromCharCode(c)
  }
  return text
}

interface View {
  file: File
  root: Dict
  leaf: Leaf
  region: Area
  room: Room
  settings: PageFontOptions
}
export type TextReader = ReturnType<typeof reader>

function reader({ file, region, room }: View) {
  const letters: Letter[] = []
  const notes = new Map<string, number>()
  function warn(message: string) {
    bound(notes.size < 1024)
    notes.set(message, (notes.get(message) ?? 0) + 1)
  }
  let actual: { text: string; first?: Letter } | undefined
  function stream(resources: Dict) {
    let depth = -1
    let path = new Edges(),
      pending = false,
      simple = true
    let textClip: Edges | undefined
    function clip(s: State, shape: Edges) {
      room.take(256)
      s.clip = { shape, parent: s.clip }
    }
    function skip(op: string, args: Value[], s: State, level: number) {
      if (op === 'BDC' && !actual) {
        const id = args[1]
        const d = name(id) ? resource(file, resources, 'Properties', id) : id
        const bytes = d instanceof Map && file.get(d.get('ActualText'))
        if (bytes instanceof Uint8Array) {
          room.take(bytes.length * 8)
          actual = { text: replacement(bytes) }
          depth = level + 1
        }
      }
      if (op === 'EMC' && depth === level) {
        actual = undefined
        depth = -1
      }
      if (op === 'ET' && textClip) {
        clip(s, textClip)
        textClip = undefined
        warn('Text clips use letter boxes. Check the drawing.')
      }
      // Keep just the bounds until a path ends. Most paths never become clips.
      if (op === 're' || /^[mlcvy]$/u.test(op)) {
        const rect = op === 're'
        const [a, b, c, d] = s.matrix
        simple &&= rect && path.left === Infinity && ((!b && !c) || (!a && !d))
        for (let i = 0; i < (rect ? 4 : args.length / 2); i++) {
          const { x, y } = rect
            ? point(
                s.matrix,
                numeric(args[0]) + (i & 1 ? numeric(args[2]) : 0),
                numeric(args[1]) + (i & 2 ? numeric(args[3]) : 0),
              )
            : point(s.matrix, numeric(args[i * 2]), numeric(args[i * 2 + 1]))
          path.left = Math.min(path.left, x)
          path.right = Math.max(path.right, x)
          path.top = Math.min(path.top, y)
          path.bottom = Math.max(path.bottom, y)
        }
        return true
      }
      if (op === 'W' || op === 'W*') {
        pending = true
        return true
      }
      if (/^(?:[nfFSs]|[bBf]\*?)$/u.test(op)) {
        if (pending) {
          clip(s, path)
          if (!simple) warn('A complex clip uses its bounds. Check the drawing.')
          path = new Edges()
        } else {
          path.left = path.top = Infinity
          path.right = path.bottom = -Infinity
        }
        pending = false
        simple = true
        return true
      }
      return /^(?:h|sh|[dwijJM]|[gGkK]|rg|RG|cs|CS|scn?|SCN?)$/u.test(op)
    }
    function glyph(s: State, tm: Matrix, g: PageGlyph) {
      const font = s.font ?? bad()
      const m = multiply(s.matrix, tm)
      const [a, b, c, d, x, y] = multiply(m, [s.size * s.horizontal, 0, 0, s.size, 0, s.rise])
      const size = Math.hypot(c, d),
        scale = Math.hypot(a, b)
      if (Math.min(size, scale) < 1e-5 || Math.max(size, scale) > 1e7 || a * d === b * c) {
        warn('Skipped a letter at an extreme size. Check the scale.')
        return
      }
      const vertical = font.vertical
      const dx = vertical ? -c / size : a / scale,
        dy = vertical ? -d / size : b / scale
      const width = vertical ? -g.width * size : g.width * scale
      const h = vertical ? -1 : (font.descent ?? -0.2)
      const top = vertical ? 0 : (font.ascent ?? 0.8)
      const w = vertical ? 1 : g.width || 0.3
      const u = x - (vertical ? a / 2 : 0),
        v = y - (vertical ? b / 2 : 0)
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
      for (let p = s.clip; p; p = p.parent) {
        room.spend(1)
        left = Math.max(left, p.shape.left)
        right = Math.min(right, p.shape.right)
        low = Math.max(low, p.shape.top)
        bottom = Math.min(bottom, p.shape.bottom)
      }
      if (s.mode >= 4) {
        textClip ??= new Edges()
        if (g.text !== ' ' && right > left && bottom > low)
          union(textClip, { left, right, top: low, bottom })
      }
      if (right <= left || bottom <= low) return
      if (actual?.first) {
        union(actual.first, { left, right, top: low, bottom })
        actual.first.end = x * dx + y * dy + width
        return
      }
      const label = font.label ?? 'unnamed'
      if (!actual && font.missingMap)
        warn(`Check the character map in ${label}. Export with ToUnicode.`)
      let text = actual?.text ?? g.text
      if (!text && !actual) {
        warn(`Unknown letter in ${label}. Export with ToUnicode.`)
        text = '�'
      }
      if (!text) return
      const start = x * dx + y * dy
      const letter = {
        left,
        right,
        top: low,
        bottom,
        dx,
        dy,
        start,
        end: start + width,
        base: y * dx - x * dy,
        size,
        space: ((vertical ? -size : scale) * s.char) / s.size,
        text,
      }
      if (actual) actual.first = letter
      letters.push(letter)
    }
    return { skip, glyph }
  }
  return { stream, letters, notes, warn }
}
export async function readText(view: View) {
  const { file, root, leaf, region, room, settings } = view
  const text = reader(view)
  const result = await program(file, root, leaf, region, room, settings, undefined, text)
  throwIfAborted(settings.signal)
  const rows = lines(text.letters, region, text.warn)
  const notes = [...text.notes, ...result.notes.map((n) => [n.kind, n.count] as const)].map(
    ([message, n]) => `${n} × ${message}`,
  )
  if (!rows.length) notes.push('No text in this area. A scan needs OCR from another tool.')
  return { width: region.width, height: region.height, lines: rows, notes }
}
