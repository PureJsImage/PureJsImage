import type { AbortOptions } from '../../../abort.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../../../errors.ts'
import { savedDecoder } from '../../../host-globals.ts'
import { type ImageSource, readExactly } from '../../../source.ts'

export const isExr = (b: Uint8Array) => b[0] === 118 && b[1] === 47 && b[2] === 49 && b[3] === 1

const modes = ['NONE', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A'] as const
const types = ['UINT', 'HALF', 'FLOAT'] as const
export interface Channel {
  name: string
  type: (typeof types)[number]
  bytes: number
  linear: boolean
  sx: number
  sy: number
}
export interface Level {
  lx: number
  ly: number
  width: number
  height: number
  columns: number
  start: number
}

const more = Symbol()
const utf8 = savedDecoder('utf-8', { fatal: true, ignoreBOM: true })
function text(bytes: Uint8Array) {
  if (bytes.length > 255 || bytes.includes(0)) throw invalidInput('Invalid OpenEXR name')
  try {
    return utf8.decode(bytes)
  } catch (error) {
    if (error instanceof ImageError) throw error
    throw invalidInput('Invalid OpenEXR UTF-8 name')
  }
}
class Cursor {
  readonly bytes: Uint8Array
  pos = 0
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  take(n: number) {
    const pos = this.pos
    this.pos += n
    if (this.pos > this.bytes.length) throw more
    return new DataView(this.bytes.buffer, this.bytes.byteOffset + pos, n)
  }
  name() {
    const end = this.bytes.indexOf(0, this.pos)
    if (end < 0) throw more
    const name = text(this.bytes.subarray(this.pos, end))
    this.pos = end + 1
    return name
  }
}
const bytesOf = (v: DataView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
function readChannels(
  data: DataView,
  width: number,
  height: number,
  x: number,
  y: number,
  tiled: boolean,
) {
  const list = new Cursor(bytesOf(data))
  let previous: Uint8Array | undefined
  const channels: Channel[] = []
  while (true) {
    const start = list.pos
    const name = list.name()
    if (!name) break
    // Pixel data is in bytewise channel order. Reject ambiguous or repeated names.
    const encoded = list.bytes.subarray(start, list.pos)
    if (previous) {
      let i = 0
      while (i < encoded.length && encoded[i] === previous[i]) i++
      if ((encoded[i] ?? 0) <= (previous[i] ?? 0))
        throw invalidInput('OpenEXR channels are out of order')
    }
    previous = encoded
    const c = list.take(16)
    const type = types[c.getUint32(0, true)]
    const sx = c.getInt32(8, true),
      sy = c.getInt32(12, true)
    if (
      !type ||
      c.getUint8(4) > 1 ||
      sx < 1 ||
      sy < 1 ||
      width % sx ||
      height % sy ||
      x % sx ||
      y % sy ||
      (tiled && (sx !== 1 || sy !== 1))
    )
      throw invalidInput('Invalid OpenEXR channel type, name or sampling')
    channels.push({
      name,
      type,
      sx,
      sy,
      linear: c.getUint8(4) !== 0,
      bytes: type === 'HALF' ? 2 : 4,
    })
    if (channels.length > 1024) throw limitExceeded('OpenEXR has more than 1024 channels')
  }
  if (!channels.length || list.pos !== data.byteLength)
    throw invalidInput('Invalid OpenEXR channel list')
  return channels
}
function part(cursor: Cursor, flags: number, index: number) {
  const attrs = new Map<string, { type: string; data: DataView }>()
  for (;;) {
    const key = cursor.name()
    if (!key) break
    if (attrs.has(key) || attrs.size >= 4096)
      throw invalidInput('Duplicate or excessive OpenEXR attributes')
    const type = cursor.name()
    attrs.set(key, { type, data: cursor.take(cursor.take(4).getUint32(0, true)) })
  }
  function get(key: string, type: string, length?: number) {
    const a = attrs.get(key)
    if (!a || a.type !== type || (length !== undefined && a.data.byteLength !== length))
      throw invalidInput(`Missing or invalid OpenEXR ${key}`)
    return a.data
  }
  function box(key: string) {
    const b = get(key, 'box2i', 16)
    const x = b.getInt32(0, true),
      y = b.getInt32(4, true)
    const width = b.getInt32(8, true) - x + 1,
      height = b.getInt32(12, true) - y + 1
    if (width < 1 || height < 1 || !Number.isSafeInteger(width * height * 4))
      throw invalidInput('Invalid OpenEXR window')
    return { x, y, width, height }
  }
  const multi = !!(flags & 4096)
  const kind =
    multi || attrs.has('type')
      ? text(bytesOf(get('type', 'string')))
      : flags & 512
        ? 'tiledimage'
        : 'scanlineimage'
  if (kind.startsWith('deep'))
    throw unsupportedOperation(
      `OpenEXR ${kind} stores variable sample counts. Flatten the deep data before reading.`,
    )
  const tiled = kind === 'tiledimage'
  if (!multi && tiled !== Boolean(flags & 512))
    throw invalidInput('OpenEXR tile flag disagrees with the part type')
  if (!tiled && kind !== 'scanlineimage') throw unsupportedOperation('Unknown OpenEXR part type')
  const name = multi || attrs.has('name') ? text(bytesOf(get('name', 'string'))) : 'Image'
  const pixelAspectRatio = get('pixelAspectRatio', 'float', 4).getFloat32(0, true)
  if (!Number.isFinite(pixelAspectRatio) || pixelAspectRatio <= 0)
    throw invalidInput('Invalid OpenEXR pixel aspect ratio')
  const dataWindow = box('dataWindow'),
    displayWindow = box('displayWindow')
  const { width, height, x, y } = dataWindow
  const channels = readChannels(get('channels', 'chlist'), width, height, x, y, tiled)
  const id = get('compression', 'compression', 1).getUint8(0)
  const mode = modes[id]
  if (!mode)
    throw unsupportedOperation(
      `OpenEXR ${id === 8 ? 'DWAA' : id === 9 ? 'DWAB' : `compression ${id}`} is unsupported. Save with ZIP or PIZ.`,
    )
  const order = get('lineOrder', 'lineOrder', 1).getUint8(0)
  if (order > (tiled ? 2 : 1)) throw invalidInput('Invalid OpenEXR line order')
  const tile = tiled ? get('tiles', 'tiledesc', 9) : undefined
  const tw = tile?.getUint32(0, true) ?? width
  const th = tile?.getUint32(4, true) ?? (id < 3 ? 1 : id === 3 || id === 5 ? 16 : 32)
  const layout = tile?.getUint8(8) ?? 0
  const levels: Level[] = []
  const levelMode = layout & 15
  if (!tw || !th || levelMode > 2 || layout > 18)
    throw invalidInput('Invalid OpenEXR tile description')
  const round = layout & 16 ? Math.ceil : Math.floor
  const count = (n: number) => round(Math.log2(n)) + 1
  const nx = levelMode === 0 ? 1 : count(levelMode === 1 ? Math.max(width, height) : width)
  const ny = levelMode === 2 ? count(height) : 1
  let chunks = 0
  for (let row = 0; row < ny; row++)
    for (let lx = 0; lx < nx; lx++) {
      const ly = levelMode === 1 ? lx : row
      const w = Math.max(1, round(width / 2 ** lx)),
        h = Math.max(1, round(height / 2 ** ly))
      const columns = Math.ceil(w / tw)
      levels.push({ lx, ly, width: w, height: h, columns, start: chunks })
      chunks += columns * Math.ceil(h / th)
    }
  if (
    !Number.isSafeInteger(chunks * 8) ||
    (multi && get('chunkCount', 'int', 4).getUint32(0, true) !== chunks)
  )
    throw invalidInput('Invalid OpenEXR chunk count')
  return {
    index,
    name,
    mode,
    tiled,
    tw,
    th,
    order,
    channels,
    dataWindow,
    displayWindow,
    pixelAspectRatio,
    levels,
    chunks,
    multi,
    table: 0,
    first: 0,
  }
}
export type Part = ReturnType<typeof part>
export async function readHeaders(source: ImageSource, options: AbortOptions) {
  const cap = 4 * 1024 * 1024
  for (let n = 4096; ; n *= 2) {
    const prefix = await readExactly(source, 0, Math.min(source.size, n), options)
    if (!isExr(prefix)) throw invalidInput('Expected an OpenEXR signature')
    try {
      const cursor = new Cursor(prefix)
      const flags = cursor.take(8).getUint32(4, true)
      if ((flags & 255) !== 2 || flags & ~0x1eff)
        throw unsupportedOperation('Unknown OpenEXR version or flags')
      if (flags & 2048)
        throw unsupportedOperation(
          'Deep OpenEXR data has variable sample counts. Flatten it before reading.',
        )
      const parts: Part[] = []
      const names = new Set<string>()
      let cost = 0
      do {
        const p = part(cursor, flags, parts.length)
        if (p.multi && (!p.name || names.has(p.name)))
          throw invalidInput('Missing or repeated OpenEXR part name')
        names.add(p.name)
        cost += p.channels.length * p.levels.length
        if (parts.length >= 256 || cost > 65536)
          throw limitExceeded('Too many OpenEXR parts, levels or channels')
        parts.push(p)
      } while (flags & 4096 && prefix[cursor.pos] !== 0)
      if (flags & 4096) cursor.take(1)
      let offset = cursor.pos
      for (const p of parts) {
        p.table = offset
        offset += 8 * p.chunks
        if (offset > source.size) throw truncatedInput('Missing OpenEXR chunk offsets')
      }
      for (const p of parts) p.first = offset
      return parts
    } catch (e) {
      if (e !== more) throw e
      if (n >= source.size) throw truncatedInput('Incomplete OpenEXR header')
      if (n >= cap) throw limitExceeded('OpenEXR headers exceed 4 MiB')
    }
  }
}
