// Only the Node entry point imports this module. No PDF value is used as a path.

import { closeSync, constants, fstatSync, opendirSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { savedDecoder } from '../host-globals.ts'
import { characterMap, Table } from '../text/tables.ts'
import type { FontLookup } from './font.ts'
import type { Program } from './fonts/program.ts'
import { fromTables } from './fonts/sfnt.ts'
import { Room } from './path.ts'

function folders() {
  const home = homedir()
  if (process.platform === 'win32')
    return [
      join(
        process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
        'Microsoft',
        'Windows',
        'Fonts',
      ),
      join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
    ]
  if (process.platform === 'darwin')
    return [
      join(home, 'Library/Fonts'),
      '/Library/Fonts',
      '/System/Library/Fonts',
      '/Network/Library/Fonts',
    ]
  return [
    join(home, '.fonts'),
    join(process.env.XDG_DATA_HOME || join(home, '.local/share'), 'fonts'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share')
      .split(':')
      .filter(Boolean)
      .slice(0, 16)
      .map((p) => join(p, 'fonts')),
  ]
}

function files(roots: readonly string[]) {
  const dirs = [...new Set(roots.slice(0, 128))]
  const paths: string[] = []
  let left = 16384
  for (const dir of dirs) {
    if (left <= 0 || paths.length >= 2048) break
    try {
      const handle = opendirSync(dir)
      try {
        while (left-- > 0 && paths.length < 2048) {
          const entry = handle.readSync()
          if (!entry) break
          if (entry.isDirectory() && dirs.length < 256) dirs.push(join(dir, entry.name))
          if (entry.isFile() && /\.(?:ttf|otf|ttc|otc)$/iu.test(entry.name))
            paths.push(join(dir, entry.name))
        }
      } finally {
        handle.closeSync()
      }
    } catch {
      // A system folder may be absent or private.
    }
  }
  return paths.sort()
}

function open<T>(path: string, read: (fd: number) => T) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) throw Error('Expected a regular font file.')
    return read(fd)
  } finally {
    closeSync(fd)
  }
}

function part(fd: number, offset: number, length: number) {
  const bytes = Buffer.allocUnsafe(length)
  if (readSync(fd, bytes, 0, length, offset) !== length) throw Error('Short font table.')
  return bytes
}

const utf16 = savedDecoder('utf-16be')
function names(table: Buffer) {
  const labels = new Map<number, string>()
  const start = table.readUInt16BE(4)
  const count = Math.min(table.readUInt16BE(2), 512)
  for (let i = 0; i < count; i++) {
    const p = 6 + i * 12
    const platform = table.readUInt16BE(p)
    const id = table.readUInt16BE(p + 6)
    if (![1, 2, 4, 6, 16, 17].includes(id) || (platform !== 0 && platform !== 3)) continue
    if (labels.has(id) && table.readUInt16BE(p + 4) !== 0x409) continue
    const length = table.readUInt16BE(p + 8)
    const at = start + table.readUInt16BE(p + 10)
    if (length > 256 || length % 2 || at + length > table.length) continue
    const name = utf16.decode(table.subarray(at, at + length)).trim()
    if (name && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) labels.set(id, name)
  }
  return labels
}

const key = (name: string) =>
  name
    .replace(/^[A-Z]{6}\+/u, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/(?:ps)?mt(?=(?:bold)?(?:italic|oblique)?$)/u, '')
    .replace('oblique', 'italic')
const family = (name: string) =>
  name.replace(/(?:ps)?(?:bolditalic|bold|italic|regular)$/u, '').replace(/^timesroman$/u, 'times')
interface Extent {
  tag: string
  at: number
  size: number
}
interface Face {
  path: string
  tables: Extent[]
  cmap: Extent
  name: string
  keys: string[]
  italic: boolean
  weight: number
  width: number
  mono: boolean
  serif: boolean
}

function describe(fd: number, path: string, offset: number, header: Buffer): Face | undefined {
  const count = header.readUInt16BE(4)
  if (count > 256 || ![65536, 0x74727565, 0x4f54544f].includes(header.readUInt32BE())) return
  const directory = part(fd, offset + 12, count * 16)
  const tables: Extent[] = []
  let labels: Map<number, string> | undefined
  let style: Buffer | undefined
  let cmap: Extent | undefined
  let bytes = 12
  for (let p = 0; p < directory.length; p += 16) {
    const tag = directory.toString('latin1', p, p + 4)
    const at = directory.readUInt32BE(p + 8)
    const size = directory.readUInt32BE(p + 12)
    if (tag === 'name' && size <= 65536 && !labels) labels = names(part(fd, at, size))
    if (tag === 'OS/2' && size >= 64 && !style) style = part(fd, at, 64)
    if (!['head', 'cmap', 'hhea', 'hmtx', 'maxp', 'glyf', 'loca', 'CFF '].includes(tag)) continue
    if (tables.some((t) => t.tag === tag)) return
    if (size > 64 << 20 || at + size > 0xffffffff) return
    bytes += paged(tag, size) ? cacheSize : size
    const table = { tag, at, size }
    if (tag === 'cmap') cmap = table
    tables.push(table)
  }
  if (!labels || !cmap || cmap.size > 262144 || bytes > 8 << 20) return
  const base = labels.get(16) ?? labels.get(1)
  const sub = labels.get(17) ?? labels.get(2) ?? ''
  const name =
    labels.get(4) ??
    (base && sub && !/^(regular|roman)$/iu.test(sub) ? `${base} ${sub}` : base) ??
    labels.get(6)
  if (!name) return
  const keys: string[] = []
  for (const n of new Set([base, labels.get(1), name, labels.get(6)])) {
    if (!n) continue
    const full = key(n)
    if (!keys.includes(full)) keys.push(full)
    const short = family(full)
    if (!keys.includes(short)) keys.push(short)
  }
  const kind = style?.[33] ?? 0
  return {
    path,
    tables,
    cmap,
    name,
    keys,
    weight: style?.readUInt16BE(4) || (/bold/iu.test(sub || name) ? 700 : 400),
    width: style?.readUInt16BE(6) || 5,
    italic: !!((style?.readUInt16BE(62) ?? 0) & 513) || /italic|oblique/iu.test(sub || name),
    mono: style?.[35] === 9 || /mono|courier|cousine/iu.test(name),
    serif: (kind >= 2 && kind <= 10) || /times|(?<!sans )serif|nimbusroman|tinos/iu.test(name),
  }
}

function scan(roots: readonly string[]) {
  const faces: Face[] = []
  let remaining = 2048
  for (const path of files(roots)) {
    if (remaining <= 0) break
    try {
      open(path, (fd) => {
        const head = part(fd, 0, 12)
        const n = head.toString('latin1', 0, 4) === 'ttcf' ? Math.min(head.readUInt32BE(8), 32) : 0
        const offsets = n ? part(fd, 12, n * 4) : undefined
        for (let i = 0; i < (n || 1) && remaining-- > 0; i++) {
          const offset = offsets?.readUInt32BE(4 * i) ?? 0
          const face = describe(fd, path, offset, offset ? part(fd, offset, 12) : head)
          if (face) faces.push(face)
        }
      })
    } catch {
      // Missing, unreadable or truncated font.
    }
  }
  return faces
}

const cacheSize = 1 << 20
function paged(tag: string, size: number) {
  return (tag === 'CFF ' || tag === 'glyf') && size > cacheSize
}

// CFF reads INDEX offsets one byte at a time, then asks for individual
// charstrings and subroutines. Keep 64 blocks, closing the file after each read.
function outlines(path: string, t: Extent, room: Room) {
  const blocks = new Map<number, Table>()
  const empty = new Table(new DataView(new ArrayBuffer(0)))
  const size = 16384
  function read(at: number, n: number) {
    if (n > 65536) throw Error('Large font record.')
    room.spend(128 + n / 16)
    return open(path, (fd) => table(part(fd, t.at + at, n)))
  }
  class Pages extends Table {
    start: number
    constructor(start: number) {
      super(empty.view)
      this.start = start
    }
    get length() {
      return t.size - this.start
    }
    u8(at: number) {
      this.check(at, 1)
      const p = this.start + at
      return block(p).u8(p % size)
    }
    u16(at: number) {
      return this.u8(at) * 256 + this.u8(at + 1)
    }
    slice(at: number, n?: number): Table {
      this.check(at, n ?? 0)
      const p = this.start + at
      // FDSelect is addressed by offset only.
      if (n === undefined) return new Pages(p)
      if (!n) return empty
      if ((p % size) + n > size) return read(p, n)
      return block(p).slice(p % size, n)
    }
  }
  function block(at: number) {
    const key = at - (at % size)
    let page = blocks.get(key)
    if (!page) {
      page = read(key, Math.min(size, t.size - key))
      if (blocks.size === 64) blocks.delete(blocks.keys().next().value ?? 0)
      blocks.set(key, page)
    }
    return page
  }
  return new Pages(0)
}
function table(b: Buffer<ArrayBuffer>) {
  return new Table(new DataView(b.buffer, b.byteOffset, b.length))
}
function load(face: Face, room: Room) {
  for (const t of face.tables) room.take(paged(t.tag, t.size) ? cacheSize : t.size)
  try {
    return open(face.path, (fd) => {
      const tables = new Map<string, Table>()
      for (const t of face.tables) {
        tables.set(
          t.tag,
          paged(t.tag, t.size) ? outlines(face.path, t, room) : table(part(fd, t.at, t.size)),
        )
      }
      return fromTables(tables)
    })
  } catch {
    return
  }
}

const sans = ['arial', 'liberationsans', 'nimbussans', 'arimo', 'texgyreheros', 'dejavusans']
const serif = [
  'timesnewroman',
  'liberationserif',
  'nimbusroman',
  'tinos',
  'texgyretermes',
  'dejavuserif',
]
const mono = [
  'couriernew',
  'liberationmono',
  'nimbusmonops',
  'cousine',
  'texgyrecursor',
  'dejavusansmono',
]
const symbol = ['standardsymbolsps', 'standardsymbolsl', 'dejavusans']
const dingbats = ['d050000l', 'dingbats', 'dejavusans']
const widths = [
  '',
  'ultracondensed',
  'extracondensed',
  'condensed',
  'semicondensed',
  'normal',
  'semiexpanded',
  'expanded',
  'extraexpanded',
  'ultraexpanded',
]

function rank(request: Parameters<FontLookup>[0], faces: Face[]) {
  const label = key(request.label)
  const base = family(label)
  const standard = base === 'helvetica' || base === 'times' || base === 'courier'
  const fixed = standard
    ? base === 'courier'
    : !!(request.flags & 1) || /courier|mono|consolas/u.test(base)
  const roman = standard ? base === 'times' : request.serif
  const language = request.language
  const asian = language
    ? [
        `noto${roman ? 'serif' : 'sans'}cjk${language}`,
        ...(language === 'jp'
          ? ['hiragino', 'msgothic', 'yugothic', 'msmincho', 'yumincho']
          : language === 'kr'
            ? ['applesdgothicneo', 'malgungothic', 'batang']
            : language === 'tc'
              ? ['pingfangtc', 'microsoftjhenghei', 'mingliu']
              : ['pingfangsc', 'microsoftyahei', 'simsun']),
        `noto${roman ? 'sans' : 'serif'}cjk${language}`,
        'droidsansfallback',
      ]
    : undefined
  const preferred =
    asian ??
    (base === 'symbol'
      ? symbol
      : base === 'zapfdingbats'
        ? dingbats
        : fixed
          ? mono
          : roman
            ? serif
            : sans)
  const italic = request.italic || label.includes('italic')
  const weight = label.includes('bold') || request.flags & 262144 ? 700 : request.weight
  const stretch = widths.indexOf(request.stretch.toLowerCase())
  const width = stretch > 0 ? stretch : /narrow|condensed/u.test(base) ? 3 : 5
  const scored = faces.map((face) => {
    const index = preferred.findIndex((n) =>
      asian ? face.keys.some((k) => k.startsWith(n)) : face.keys.includes(n),
    )
    const same = face.keys.includes(label) || face.keys.includes(base)
    const style =
      Number(italic !== face.italic) * 1200 +
      Math.abs(weight - face.weight) +
      Math.abs(width - face.width) * 200
    const type = Number(fixed !== face.mono) * 3000 + Number(roman !== face.serif) * 1800
    // In the open sample Nimbus fits Helvetica, Times and Courier best.
    // Keep Liberation first for their Microsoft aliases.
    const order = standard && (index === 1 || index === 2) ? 3 - index : index
    const score = same
      ? style
      : order >= 0
        ? style + 1 + order
        : (asian ? 5000 : 100) + type + style
    return { face, score }
  })
  return scored.sort((a, b) => a.score - b.score).map((s) => s.face)
}

// A corrupt advance or point can move all the ink outside the picture.
function usable({ outline, width }: ReturnType<Program['draw']>, character: string) {
  if (!outline.length) return /^\s$/u.test(character)
  if (!(Math.abs(width) <= 16)) return false
  for (let i = 0; i < outline.length; i++) {
    if (!(Math.abs(Number(outline.x[i])) <= 16 && Math.abs(Number(outline.y[i])) <= 16))
      return false
  }
  return true
}

function coverage(face: Face) {
  try {
    const { at, size } = face.cmap
    const data = open(face.path, (fd) => part(fd, at, size))
    return characterMap(new Table(new DataView(data.buffer, data.byteOffset, size)), 65536)
  } catch {
    return () => 0
  }
}

let installed: Face[] | undefined
function installedFonts() {
  installed ??= scan(folders())
  return installed
}

/** Search a caller's directory first. Tests can supply an isolated set of roots. */
export function systemFonts(directory?: string, roots?: readonly string[]): FontLookup {
  let local: Face[] | undefined
  let system: Face[] | undefined
  const first = directory && resolve(directory)
  // Maps can be much larger than names. Cap their total separately.
  const coverageCache = new Map<Face, (cp: number) => number>()
  let remaining = 8 << 20
  const pages = new WeakMap<Room, Map<Face, Program | undefined>>()
  return (request, room = new Room()) => {
    let candidates: Face[] | undefined
    const ding = family(key(request.label)) === 'zapfdingbats'
    return (character, symbolCode) => {
      const cp = character.codePointAt(0)
      if (
        cp === undefined ||
        character.length !== (cp > 65535 ? 2 : 1) ||
        cp === 0xfffd ||
        (cp >= 0xd800 && cp <= 0xdfff)
      )
        return
      if (!candidates) {
        local ??= first ? scan([first]) : []
        system ??= roots ? scan(roots) : installedFonts()
        room.take((local.length + system.length) * 8)
        room.spend(local.length + system.length)
        candidates = [...rank(request, local), ...rank(request, system)]
      }
      let loaded = pages.get(room)
      if (!loaded) {
        loaded = new Map()
        pages.set(room, loaded)
      }
      for (const face of candidates) {
        room.spend(1)
        // URW's two symbol fonts use the Adobe code as the cmap key.
        // Their Latin slots contain symbols, so never use them for Latin.
        const legacy = face.keys.includes('standardsymbolsps') || face.keys.includes('d050000l')
        if (legacy && (symbolCode === undefined || face.keys.includes('d050000l') !== ding))
          continue
        const code = legacy ? symbolCode : cp
        if (code === undefined) continue
        let font = loaded.get(face)
        if (!font) {
          if (loaded.has(face) || loaded.size >= 32) continue
          let covers = coverageCache.get(face)
          if (!covers) {
            room.spend(128 + Math.ceil(face.cmap.size / 16))
            if (face.cmap.size > remaining) {
              coverageCache.clear()
              remaining = 8 << 20
            }
            remaining -= face.cmap.size
            covers = coverage(face)
            coverageCache.set(face, covers)
          }
          if (!covers(code)) continue
          font = load(face, room)
          loaded.set(face, font)
          if (!font) continue
          room.take(font.count * 20)
        }
        const id = font.unicodeId?.(code)
        if (!id || id >= font.count) continue
        try {
          const glyph = font.draw(id)
          if (!usable(glyph, character)) continue
          return { name: face.name, outline: glyph.outline, height: font.height ?? 0 }
        } catch {
          // A damaged glyph must not hide the next usable face.
        }
      }
      return
    }
  }
}
