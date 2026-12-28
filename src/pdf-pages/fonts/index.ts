import { throwIfAborted } from '../../abort.ts'
import { ImageError } from '../../errors.ts'
import { missingGlobal } from '../../host-globals.ts'
import type { File } from '../../readers/pdf/file.ts'
import {
  bad,
  bound,
  type Dict,
  dict,
  Lexer,
  name,
  stream,
  type Value,
} from '../../readers/pdf/syntax.ts'
import type { FontLookup, PageFont, PageFontOptions, PageGlyph, Type3Procedure } from '../font.ts'
import type { Room } from '../path.ts'
import { strokes } from './alphabet.ts'
import type { Language } from './cid.ts'
import { type CodeMap, readMap } from './cmap.ts'
import type { Inside } from './letters.ts'
import { mathEncoding, mathName } from './math.ts'
import { family, metric } from './metrics.ts'
import { encoding, gid, glyphName, standard, symbolText, unicode } from './names.ts'
import type { Program } from './program.ts'
import { program } from './sfnt.ts'
import { turn, turns, verticalForm } from './vertical.ts'
import { number, widths } from './widths.ts'

const regular: Type3Procedure['matrix'] = [0.001, 0, 0, 0.001, 0, 0]
function matrix(file: File, d: Dict): Type3Procedure['matrix'] {
  if (!d.has('FontMatrix')) return regular
  const values = file.nums(d.get('FontMatrix'), 6)
  bound(values.every((x) => Math.abs(x) <= 100))
  const [a = 0, b = 0, c = 0, e = 0, f = 0, g = 0] = values
  return [a, b, c, e, f, g]
}
function differences(file: File, enc: Value) {
  const list = enc instanceof Map ? file.get(enc.get('Differences')) : null
  const result: string[] = []
  if (Array.isArray(list)) {
    let code = 0
    for (const item of list) {
      const v = file.get(item)
      if (typeof v === 'number') code = v
      else if (Number.isInteger(code) && code >= 0 && code < 256) result[code++] = name(v) ?? bad()
    }
  }
  return result
}
function supplied(options: PageFontOptions, label: string) {
  const fonts = options.fonts
  if (!fonts || typeof fonts === 'function') return
  const clean = label.replace(/^[A-Z]{6}\+/u, '')
  if (Object.hasOwn(fonts, label)) return fonts[label]
  if (Object.hasOwn(fonts, clean)) return fonts[clean]
  const match = family(clean)
  for (const key of Object.keys(fonts)) if (family(key) === match) return fonts[key]
}
type Shape = ReturnType<Program['draw']>
/** What a font still knows, for letters that the file does not name. */
export const insides = new WeakMap<PageFont, Inside>()

export async function openPageFont(
  file: File,
  d: Dict,
  options: PageFontOptions = {},
  textOnly = false,
  room?: Room,
): Promise<PageFont> {
  throwIfAborted(options.signal)
  const get = (key: string, obj = d) => file.get(obj.get(key))
  const children = get('DescendantFonts')
  const composite = Array.isArray(children)
  const font = composite ? dict(file.get(children[0])) : d
  const type3 = name(get('Subtype')) === 'Type3'
  const descriptor = get('FontDescriptor', font)
  const desc = descriptor instanceof Map ? descriptor : new Map<string, Value>()
  let label =
    name(get('BaseFont')) ??
    name(get('BaseFont', font)) ??
    name(get('FontName', desc)) ??
    name(get('Name')) ??
    'Unknown font'
  let style = family(label)
  const enc = get('Encoding')
  let damaged = false
  async function map(value: Value): Promise<CodeMap> {
    try {
      const result = await readMap(file, value)
      if (result.missing) damaged = true
      return result
    } catch (error) {
      if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
      damaged = true
      return readMap(file, null)
    }
  }
  const cmap = composite ? await map(enc) : undefined
  const unknownMap = damaged
  const info = composite && get('CIDSystemInfo', font)
  async function field(key: string) {
    const v = info instanceof Map && get(key, info)
    if (v instanceof Uint8Array && v.length <= 64)
      return String.fromCharCode(...(await file.string(v)))
    return name(v || null)
  }
  const ordering =
    info instanceof Map && (await field('Registry')) === 'Adobe'
      ? await field('Ordering')
      : undefined
  const collection =
    ordering && /^(Japan1|Korea1|GB1|CNS1|KR)$/u.test(ordering) ? ordering : cmap?.collection
  const conflict = cmap?.collection && cmap.collection !== collection
  const cjk =
    collection && !unknownMap ? (await import('./cid.ts')).collection(collection) : undefined
  const language: Language | undefined =
    collection === 'Japan1'
      ? 'jp'
      : collection === 'GB1'
        ? 'sc'
        : collection === 'CNS1'
          ? 'tc'
          : collection
            ? 'kr'
            : undefined
  if (language && /[\u0080-\u00ff]/u.test(label)) {
    label = (await import('./cid.ts')).fontName(label, language)
    style = family(label)
  }
  const toUnicode = get('ToUnicode') ? await map(get('ToUnicode')) : undefined
  const vertical = !!cmap?.vertical
  const charProcs = get('CharProcs')
  const resources = get('Resources')
  const transform = type3 ? matrix(file, d) : regular
  const changes = composite ? [] : differences(file, enc)
  const base = name(enc) ?? (enc instanceof Map ? name(get('BaseEncoding', enc)) : undefined)
  const flags = number(get('Flags', desc), 0)
  const serif =
    (!!(flags & 2) &&
      !(
        language &&
        (/gothic|sans|kakugo|shingo|yahei|pingfang|jhenghei|simhei|heiti|dotum|gulim/u.test(
          style,
        ) ||
          /ゴシック|고딕|돋움|굴림|黑[体體]|雅黑/u.test(label))
      )) ||
    (!!language &&
      (/mincho|heiseimin|ryumin|song|simsun|sung|ming|myeong|batang/u.test(style) ||
        /明朝|바탕|명조|宋|明[体體]/u.test(label))) ||
    (!style.includes('sans') &&
      /times|serif|georgia|garamond|baskerville|cambria|palatino|bookman|nimbusroman/u.test(style))
  const symbolic = !!(flags & 4) || (!base && !(flags & 32))
  const embedded =
    stream(get('FontFile', desc)) ??
    stream(get('FontFile2', desc)) ??
    stream(get('FontFile3', desc))
  // A substitute can have different advances from the standard PDF fonts.
  const useMetrics =
    !embedded &&
    /^(?:(?:courier|helvetica|times)(?:bold)?(?:italic)?|symbol|zapfdingbats)$/u.test(style)
  const pdfWidths = get('Widths')
  const first = number(get('FirstChar'), 0)
  room?.take(
    2048 +
      (composite && get('W', font) ? 65536 * 8 : 0) +
      (vertical && get('W2', font) ? 65536 * 24 : 0),
  )
  const w = composite ? widths(file, font, 'W') : undefined
  const w2 = vertical ? widths(file, font, 'W2') : undefined
  const defaults = get('DW2', font)
  const [vy = 880, dy = -1000] = vertical && defaults ? file.nums(defaults, 2) : []
  const dw = get('DW', font)
  const missingWidth = get('MissingWidth', desc)
  let face: Program | undefined, mapping: Uint8Array | undefined
  if (!type3) {
    let length = 0
    try {
      const bytes = embedded ? await file.data(embedded) : supplied(options, label)
      if (bytes) {
        length = bytes.length
        face = program(bytes, !!language && !embedded)
      }
      const ids = stream(get('CIDToGIDMap', font))
      if (ids) mapping = await file.data(ids, false, undefined, 131072)
    } catch (error) {
      if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
      damaged = true
      face = undefined
    }
    if (!face) damaged = true
    else room?.take(length + face.count * 20 + (mapping?.length ?? 0))
  }
  throwIfAborted(options.signal)
  let local: ReturnType<FontLookup> | undefined
  if (!embedded && !type3 && !textOnly && typeof options.fonts === 'function') {
    const weight = get('FontWeight', desc)
    const angle = get('ItalicAngle', desc)
    local = options.fonts(
      {
        label,
        ...(language && { language }),
        flags,
        serif,
        weight: typeof weight === 'number' && weight >= 1 && weight <= 1000 ? weight : 400,
        stretch: name(get('FontStretch', desc)) ?? '',
        italic: !!(flags & 64) || (typeof angle === 'number' && angle !== 0),
      },
      room,
    )
  }
  const vector = encoding(base) ?? face?.encoding ?? standard
  const math = textOnly && !composite && !base && !face?.encoding ? mathEncoding(style) : undefined
  const uncertain = unknownMap || (!composite && base && !encoding(base))
  if (uncertain) damaged = true
  // Wingdings has only pictures. The built-in letters cannot draw most of them.
  const wingdings = textOnly && /^wingdings2?$/u.test(style)
  /** A program that gives new codes counts from 1 or 33. A code behind a gap is an old one. */
  function keepsCodes() {
    let gap = false
    for (let code = 33; code < 256; code++) {
      if (!face?.lookup?.(code, '', '', true)) gap = true
      else if (gap) return true
    }
    return !gap
  }
  const ownCodes = wingdings && embedded && !base && !composite && !keepsCodes()
  const dingbats =
    wingdings || (/^(?:symbol|zapfdingbats)$/u.test(style) && !(base && embedded && face))
  const privateCodes = wingdings || (textOnly && style === 'symbol')
  // Letters of these fonts only follow from the standard encoding.
  const guesses = face && !composite && !base && !face.encoding && !math && !dingbats
  const inside: Inside = { face, composite, mapping, used: new Map(), guessed: new Set() }
  const type3Widths = new Map<string, number>()
  if (type3 && !pdfWidths && charProcs instanceof Map) {
    // A Type 3 procedure starts with wx wy d0 or wx wy llx lly urx ury d1.
    for (let i = 0; i < 256; i++) {
      const key = changes[i] ?? vector[i]
      if (!key || type3Widths.has(key)) continue
      const proc = stream(get(key, charProcs))
      if (!proc) continue
      try {
        const l = new Lexer(await file.data(proc, false, undefined, 256 << 10), file.budget)
        const advance = l.value()
        if (typeof advance !== 'number' || typeof l.value() !== 'number') bad()
        let op = l.value()
        if (typeof op === 'number') {
          for (let j = 0; j < 3; j++) if (typeof l.value() !== 'number') bad()
          op = l.value()
          if (!op || typeof op !== 'object' || !('op' in op) || op.op !== 'd1') bad()
        } else if (!op || typeof op !== 'object' || !('op' in op) || op.op !== 'd0') bad()
        type3Widths.set(key, number(advance, 0) * transform[0])
      } catch (error) {
        if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
        damaged = true
      }
    }
    throwIfAborted(options.signal)
  }
  // Older DynaFont faces use TrueType programs to position parts of a character.
  const hintWarning = !textOnly && embedded && /dfkai|mingliu/u.test(style)
  const glyphs = new Map<number, PageGlyph>(),
    shapes = new Map<number, Shape>()
  let reverse: Map<number, string> | undefined
  function fromFont(id: number) {
    if (!face || !id) return
    if (!reverse) {
      // A subset can omit ToUnicode while keeping its glyph names or Unicode cmap.
      reverse = new Map()
      for (const [key, index] of face.names ?? face.post ?? []) {
        const value = unicode(key)
        if (value) reverse.set(index, value)
      }
      if (face.unicodeId) {
        file.budget.tokens -= 65536
        bound(file.budget.tokens >= 0)
        for (let cp = 32; cp < 65536; cp++) {
          const index = face.unicodeId(cp)
          if (index && !reverse.has(index)) reverse.set(index, String.fromCharCode(cp))
        }
      }
    }
    return reverse.get(id)
  }
  let points = 0
  function resolve(code: number, bytes: number): PageGlyph {
    const mapped = conflict ? undefined : (cmap?.get(code, bytes) ?? (composite ? undefined : code))
    let unreliable =
      uncertain ||
      typeof mapped !== 'number' ||
      mapped > 65535 ||
      (cmap !== undefined && !cmap.accepts(code, bytes))
    if (unreliable) damaged = true
    const before = points
    const cid = typeof mapped === 'number' && mapped <= 65535 ? mapped : 0
    const decoded = toUnicode?.decode?.(code, bytes) ?? toUnicode?.get(code, bytes)
    const n = composite ? '' : (changes[code] ?? vector[code] ?? '')
    // Forms often name a Latin encoding for these two fonts. They have no Latin letters:
    // code 51 is a check mark in ZapfDingbats, not the digit 3.
    const symbols = dingbats && !composite && !changes[code]
    const latin = symbols && (wingdings || !base) ? undefined : unicode(n)
    const character = (symbols && !ownCodes ? symbolText(style, code) : undefined) ?? latin
    const cp = cjk?.chars[cid]
    const direct = cmap?.decode?.(code, bytes)
    if (cjk && !cid) unreliable = true
    let text =
      typeof decoded === 'string'
        ? decoded
        : (character ?? direct ?? (cp ? String.fromCharCode(cp) : undefined))
    // Files give the codes of these fonts as private characters.
    if (privateCodes && /^[\uf020-\uf0ff]$/u.test(text ?? ''))
      text = symbolText(style, (text?.charCodeAt(0) ?? 0) - 0xf000)
    if (direct && typeof decoded === 'string' && decoded !== direct) unreliable = true
    // An embedded subset can use private codes. Only compare digits we substitute.
    const digitConflict =
      !embedded &&
      !type3 &&
      typeof decoded === 'string' &&
      character !== undefined &&
      character !== decoded &&
      (/^\d$/u.test(character) || /^\d$/u.test(decoded))
    if (textOnly && digitConflict) unreliable = true
    if (textOnly && typeof decoded !== 'string') {
      if (toUnicode && !toUnicode.missing && !changes[code]) unreliable = true
      if (math && !changes[code]) {
        text = math[code]
        unreliable = true
      } else if (!text && n) {
        if (/^f_f(?:_[il])?$|^f_[il]$/u.test(n)) text = n.replaceAll('_', '')
        else text = style === 'dingbats' && n === 'a19' ? '✓' : mathName(n)
      }
      if (text && (n === 'equalx' || (/\p{Sm}/u.test(text) && text.charCodeAt(0) > 127)))
        unreliable = true
    }
    if (
      !text?.length &&
      composite &&
      typeof decoded === 'number' &&
      !toUnicode?.missing &&
      decoded <= 65535
    )
      text = String.fromCharCode(decoded)
    // An embedded font draws a known CID without its letter.
    const unread = mapped === undefined || (cid && !text && (textOnly || !embedded))
    if (cjk?.unread && !conflict && unread) missingGlobal('TextDecoder')
    let shape: Shape | undefined, procedure: Type3Procedure | undefined, own: number | undefined
    const letter = character ?? text ?? ''
    // Another font needs the vertical form of a mark, or a quarter turn. A code that
    // names the horizontal form keeps it.
    const upright =
      vertical && !embedded && !!letter && cjk?.chars.indexOf(letter.codePointAt(0) ?? 0) !== cid
    // Traditional Chinese keeps commas and full stops in the middle.
    const middle = language === 'tc' && /[，、。]/u.test(letter)
    const form = upright && !middle ? verticalForm(letter) : undefined
    let sideways = upright && turns(letter)
    if (type3 && charProcs instanceof Map) {
      const requested = stream(get(n, charProcs))
      if (!requested) damaged = unreliable = true
      const content = requested ?? stream(get('.notdef', charProcs))
      if (content)
        procedure = {
          content,
          resources: resources instanceof Map ? resources : undefined,
          matrix: transform,
        }
    } else if (face) {
      let id: number | undefined
      if (!embedded) {
        // A supplied face has its own character codes and glyph numbers.
        if (form) id = face.unicodeId?.(form.charCodeAt(0))
        if (id) sideways = false
        else if (letter) {
          const key = glyphName(letter)
          id = face.names?.get(key) ?? face.post?.get(key)
          const cp = letter.codePointAt(0)
          if (!id && cp !== undefined && letter.length === (cp > 65535 ? 2 : 1))
            id = face.unicodeId?.(cp)
        }
        // A symbol font has only the codes that the PDF uses.
        if (!id && !composite && symbolic && !face.unicodeId)
          id = face.lookup?.(code, n, letter, !changes[code])
        if (!id) id = undefined
      } else if (composite) {
        if (cmap?.collection && !cid)
          id = text ? face.unicodeId?.(text.codePointAt(0) ?? 0) : undefined
        else if (mapping) id = (mapping[cid * 2] ?? 0) * 256 + (mapping[cid * 2 + 1] ?? 0)
        else id = face.cids ? face.cids[cid] : cid
      } else {
        id =
          face.names?.get(n) ??
          gid(n) ??
          face.names?.get(glyphName(letter)) ??
          face.lookup?.(code, n, letter, symbolic, !!changes[code])
      }
      if (
        id !== undefined &&
        id >= 0 &&
        id < face.count &&
        (id !== 0 || face.names?.get(n) === 0 || cid === 0)
      ) {
        own = id
        if (textOnly && text === undefined && !cjk) text = fromFont(id)
        const needWidth = !composite && !useMetrics && !Array.isArray(pdfWidths)
        if (!textOnly || needWidth) {
          shape = shapes.get(id)
          if (!shape) {
            try {
              const result = face.draw(id)
              if (!(Math.abs(result.width) <= 100)) bad()
              shape = result
              shapes.set(id, shape)
              points += shape.outline.length
            } catch (error) {
              if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
              damaged = true
            }
          }
        }
      }
    }
    const stated = Array.isArray(pdfWidths) ? file.get(pdfWidths[code - first]) : null
    const horizontal = w?.[cid]
    const width = composite
      ? horizontal !== undefined && Number.isFinite(horizontal)
        ? horizontal
        : number(dw, 1000) / 1000
      : typeof stated === 'number'
        ? number(stated, 0) * transform[0]
        : Array.isArray(pdfWidths) && missingWidth !== null
          ? number(missingWidth, 0) / 1000
          : ((useMetrics ? undefined : shape?.width) ??
            type3Widths.get(n) ??
            // A character that a Type 3 font does not list has no width.
            (type3 ? 0 : metric(style, character ? glyphName(character) : n, code)))
    const substitute = !textOnly && !shape && !procedure
    let unknown = false
    // Raw character codes and glyph numbers are private to the original font.
    // Only a Unicode character can select a glyph in a different font.
    const find = substitute && (!unreliable || direct) ? local : undefined
    let chosen = form && find?.(form)
    if (chosen) sideways = false
    else chosen = find?.(letter, symbols ? code : undefined)
    if (chosen) {
      points += chosen.outline.length
      shape = { outline: chosen.outline, width }
    } else if (substitute) {
      damaged = true
      const printed = digitConflict ? character : text
      const replacement = printed && strokes(printed, width, style, serif)
      unknown = !replacement
      const outline = replacement || strokes('□', width, style) || bad()
      points += outline.length
      shape = { outline, width }
    }
    if (shape && sideways) shape = { width, outline: turn(shape.outline, letter) }
    room?.take(320 + (points - before) * 17)
    bound(points <= 450000)
    bound(Math.abs(width) <= 100)
    const pos = cid * 3
    const explicit = Number.isFinite(w2?.[pos])
    const origin: readonly [number, number] = [
      explicit ? (w2?.[pos + 1] ?? 0) : width / 2,
      explicit ? (w2?.[pos + 2] ?? 0) : vy / 1000,
    ]
    const glyph: PageGlyph = {
      code,
      bytes,
      width: vertical ? (explicit ? (w2?.[pos] ?? 0) : dy / 1000) : width,
      ...(vertical ? { origin } : {}),
      ...(substitute
        ? {
            issue:
              embedded && unreliable && language
                ? `Check the character mapping of font ${label}. Export with ToUnicode.`
                : unknown && language && text
                  ? `Supply Noto ${serif ? 'Serif' : 'Sans'} CJK ${language.toUpperCase()} for ${label} through fonts.`
                  : `Font ${label} replaced`,
            ...(chosen && { drawnWith: chosen.name, fontHeight: chosen.height }),
          }
        : hintWarning
          ? { issue: `Check the strokes in ${label}. TrueType instructions are not applied.` }
          : unreliable
            ? { issue: `Check the character mapping of font ${label}` }
            : {}),
      // A known letter still has a searchable word box without a local font.
      ...(unknown && !(language && text) && { unknown }),
      ...(text ? { text } : {}),
      ...(shape ? { outline: shape.outline } : {}),
      ...(procedure ? { procedure } : {}),
    }
    if (textOnly && ((embedded && face) || procedure)) {
      inside.used.set(glyph, { key: composite ? cid : code, id: own, name: n })
      if (guesses && text && text === latin && typeof decoded !== 'string' && !changes[code])
        inside.guessed.add(glyph)
    }
    return glyph
  }
  const ascent = textOnly && get('Ascent', desc),
    descent = textOnly && get('Descent', desc)
  const resultFont: PageFont & { substitute?: string } = {
    vertical,
    label,
    ...(face?.height && { height: face.height }),
    missingMap: !!(cmap?.missing || toUnicode?.missing),
    ascent: typeof ascent === 'number' && ascent > 0 && ascent < 3000 ? ascent / 1000 : 0.8,
    descent:
      typeof descent === 'number' && descent && Math.abs(descent) < 2000
        ? -Math.abs(descent) / 1000
        : -0.2,
    ...(damaged ? { substitute: label } : {}),
    glyphs(input) {
      throwIfAborted(options.signal)
      bound(input.length <= 262144)
      const result: PageGlyph[] = []
      for (let p = 0; p < input.length; ) {
        let bytes = 1,
          code = input[p++] ?? 0
        if (cmap) {
          while (!cmap.accepts(code, bytes)) {
            if (bytes === 4 || p >= input.length) {
              damaged = true
              break
            }
            code = code * 256 + (input[p++] ?? 0)
            bytes++
          }
        }
        const key = bytes * 2 ** 32 + code
        let glyph = glyphs.get(key)
        if (!glyph) {
          bound(glyphs.size < 8192)
          glyph = resolve(code, bytes)
          glyphs.set(key, glyph)
        }
        result.push(glyph)
      }
      if (damaged) resultFont.substitute = label
      return result
    },
  }
  insides.set(resultFont, inside)
  return resultFont
}
