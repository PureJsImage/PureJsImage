import { invalidInput, limitExceeded } from './errors.ts'
import { savedEncoder } from './host-globals.ts'

const utf8 = savedEncoder()
export interface JpegTags {
  readonly description?: string
  readonly artist?: string
  readonly copyright?: string
  readonly software?: string
  readonly orientation?: number
}
interface Field {
  tag: number
  type: number
  value: Uint8Array
}

export function directory(tags: JpegTags, dpi?: number) {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags))
    throw invalidInput('Expected JPEG EXIF tags')
  const fields: Field[] = []
  for (const [name, tag] of [
    ['description', 270],
    ['software', 305],
    ['artist', 315],
    ['copyright', 33432],
  ] as const) {
    const value = tags[name]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 65526 || !/^[ -~]+$/.test(value))
      throw invalidInput('EXIF text requires printable ASCII')
    fields.push({ tag, type: 2, value: utf8.encode(`${value}\0`) })
  }
  const o = tags.orientation
  if (o !== undefined) {
    if (!Number.isInteger(o) || o < 1 || o > 8) throw invalidInput('Invalid EXIF orientation')
    fields.push({ tag: 274, type: 3, value: Uint8Array.of(0, o) })
  }
  if (dpi !== undefined) {
    const value = Uint8Array.of(0, 0, dpi >> 8, dpi & 255, 0, 0, 0, 1)
    for (const tag of [282, 283]) fields.push({ tag, type: 5, value })
    fields.push({ tag: 296, type: 3, value: Uint8Array.of(0, 2) })
  }
  return writeDirectory(fields)
}

/** The ExifIFD holds only the original capture time and its optional parts. */
export function basicDirectory(tags: ReadonlyMap<number, string>) {
  const root: Field[] = []
  const time: Field[] = []
  for (const [tag, text] of tags) {
    const fields = tag >= 0x9000 ? time : root
    fields.push({ tag, type: 2, value: utf8.encode(`${text}\0`) })
  }
  if (time.length) {
    const value = new Uint8Array(4)
    new DataView(value.buffer).setUint32(0, 14 + 12 * (root.length + 1))
    root.push({ tag: 0x8769, type: 4, value })
  }
  return writeDirectory(root, time)
}

function writeDirectory(fields: Field[], time: Field[] = []) {
  fields.sort((a, b) => a.tag - b.tag)
  const sub = 14 + 12 * fields.length
  let offset = sub
  const rootCount = fields.length
  if (time.length) {
    offset += 6 + 12 * time.length
    fields.push(...time.sort((a, b) => a.tag - b.tag))
  }
  const length = fields.reduce(
    (n, f) => n + (f.value.length > 4 ? f.value.length + (f.value.length % 2) : 0),
    offset,
  )
  if (length > 65527) throw limitExceeded('EXIF exceeds one JPEG APP1 segment')
  const bytes = new Uint8Array(length)
  bytes.set([77, 77, 0, 42, 0, 0, 0, 8, 0, rootCount])
  const view = new DataView(bytes.buffer)
  let entry = 10
  for (const { tag, type, value } of fields) {
    if (entry === sub - 4) {
      view.setUint16(sub, time.length)
      entry = sub + 2
    }
    view.setUint16(entry, tag)
    view.setUint16(entry + 2, type)
    view.setUint32(entry + 4, type === 2 ? value.length : 1)
    if (value.length <= 4) bytes.set(value, entry + 8)
    else {
      view.setUint32(entry + 8, offset)
      bytes.set(value, offset)
      offset += value.length + (value.length % 2)
    }
    entry += 12
  }
  return bytes
}
