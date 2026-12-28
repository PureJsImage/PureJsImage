import { crc32 } from '../codecs/crc32.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { decoderFor, savedEncoder } from '../host-globals.ts'
import { reduce } from '../locate/features.ts'
import { label } from '../picture-label.ts'
import {
  arrayValue,
  finiteNumber,
  positiveInteger,
  recordValue,
  requiredString,
} from '../scientific/input-values.ts'
import { selection } from './address.ts'
import { damaged, type Store } from './lists.ts'
import { maxScan, pack, packedView, unpack, whole } from './pack.ts'
import type { CopyFile, CopyLink, Entry } from './types.ts'

const maxViews = 128 * 160 * 160
const maxHeader = 16 * 1024 * 1024
const maxIndex = maxViews + maxHeader + 12
const magic = 0x33595043
export interface Failure {
  file: string
  stamp: string
  message: string
}
// A small picture retains its full values for verification. For a larger
// one 16 shades are enough. It never decides a match.
function thumbnail(e: Entry) {
  if (Math.max(e.facts.width, e.facts.height) <= 160) return { ...e, gray: whole(e.gray) }
  const gray = reduce(e.gray, 64)
  const data = new Uint8Array(Math.ceil(gray.data.length / 2))
  for (let i = 0; i < data.length; i++) {
    const a = Math.round(Number(gray.data[i * 2]) / 17)
    const b = Math.round((gray.data[i * 2 + 1] ?? 0) / 17)
    data[i] = (a << 4) | b
  }
  return { ...e, packed: true, gray: { ...gray, data } }
}

// Store page views after the thumbnails. Ranking can skip all of them.
export function save(batch: Entry[], views: Uint8Array[]) {
  const entries = batch.map(thumbnail)
  const header = savedEncoder().encode(
    JSON.stringify({
      entries: entries.map(({ gray, ...rest }, i) => {
        const original = batch[i]
        const item = { ...rest, w: gray.width, h: gray.height }
        if (original?.facts.format !== 'PDF') return item
        // Figures can cost more to reopen than to index. Keep their gray
        // view losslessly when it fits the same limit as a page.
        const { gray: image, facts } = original
        let view = packedView(image)
        if (!facts.reduced) {
          if (Math.max(facts.width, facts.height) < 512) return item
          if (!view && Math.max(image.width, image.height) === 512) view = pack(image)
        }
        if (!view) return { ...item, scan: null }
        const { width, height, bits, shift = 0 } = view
        if (Math.max(width, height) !== 512 || bits.length > maxScan) return { ...item, scan: null }
        views.push(bits)
        return { ...item, scan: [width, height, bits.length, crc32(bits), shift] }
      }),
    }),
  )
  if (header.length > maxHeader)
    throw limitExceeded('Split the folder to keep index details under 16 MiB.')
  const bytes = new Uint8Array(
    12 + header.length + entries.reduce((n, e) => n + e.gray.data.length, 0),
  )
  const view = new DataView(bytes.buffer)
  view.setUint32(0, magic, true)
  view.setUint32(4, header.length, true)
  bytes.set(header, 12)
  let offset = 12 + header.length
  for (const e of entries) {
    bytes.set(e.gray.data, offset)
    offset += e.gray.data.length
  }
  view.setUint32(8, crc32(bytes.subarray(12)), true)
  return bytes
}

function bad(): never {
  throw invalidInput('Rebuild the copies index.')
}
function area(value: unknown) {
  const { x, y, width, height } = recordValue(value, 'region')
  return {
    x: index(x),
    y: index(y),
    width: index(width),
    height: index(height),
  }
}
function facts(value: unknown): CopyFile {
  const {
    name,
    page,
    region,
    width,
    height,
    byteLength,
    format,
    jpegQuality,
    exifDate,
    originalDate,
    imageNumber,
    note,
  } = recordValue(value, 'file')
  const details = recordValue(value, 'file')
  const address = recordValue(details.picture, 'address')
  const { file: path, ...fields } = address
  const picture = { file: requiredString(path, 'file'), ...selection(fields) }
  if (label(picture) !== name) bad()
  return {
    picture,
    ...(details.reduced === true ? { reduced: true } : {}),
    name: requiredString(name, 'name'),
    ...(page !== undefined ? { page: positiveInteger(page, 'page') } : {}),
    ...(region !== undefined ? { region: area(region) } : {}),
    width: positiveInteger(width, 'width'),
    height: positiveInteger(height, 'height'),
    byteLength: positiveInteger(byteLength, 'size'),
    format: requiredString(format, 'format'),
    ...(jpegQuality !== undefined ? { jpegQuality: positiveInteger(jpegQuality, 'quality') } : {}),
    ...(originalDate !== undefined
      ? { originalDate: requiredString(originalDate, 'original date') }
      : {}),
    ...(imageNumber !== undefined
      ? { imageNumber: finiteNumber(imageNumber, 'image number') }
      : {}),
    ...(exifDate !== undefined ? { exifDate: requiredString(exifDate, 'date') } : {}),
    ...(note !== undefined ? { note: requiredString(note, 'note') } : {}),
  }
}
export function index(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) bad()
  return value
}
export function readLink(value: unknown): CopyLink {
  const { from, to, foundBy, kind, reason, mirrored, inverted, scale, turn, same, share, corners } =
    recordValue(value, 'link')
  if (
    (foundBy !== 'bytes' && foundBy !== 'pixels' && foundBy !== 'hash' && foundBy !== 'locate') ||
    (kind !== 'identical' &&
      kind !== 'equal-pixels' &&
      kind !== 'resized' &&
      kind !== 'reencoded' &&
      kind !== 'turned' &&
      kind !== 'mirrored' &&
      kind !== 'inside' &&
      kind !== 'shared' &&
      kind !== 'variant' &&
      kind !== 'separate-shot' &&
      kind !== 'edited') ||
    typeof same !== 'number' ||
    same < 0 ||
    same > 1 ||
    typeof share !== 'number' ||
    share < 0 ||
    share > 1 ||
    typeof scale !== 'number' ||
    scale <= 0 ||
    typeof turn !== 'number' ||
    Math.abs(turn) > 180 ||
    typeof mirrored !== 'boolean' ||
    typeof inverted !== 'boolean'
  )
    bad()
  const points = arrayValue(corners, 'corners')
  if (points.length !== 4) bad()
  return {
    from: requiredString(from, 'from'),
    to: requiredString(to, 'to'),
    foundBy,
    kind,
    ...(reason !== undefined ? { reason: requiredString(reason, 'reason') } : {}),
    mirrored,
    inverted,
    scale: finiteNumber(scale, 'scale'),
    turn: finiteNumber(turn, 'turn'),
    same: finiteNumber(same, 'same'),
    share: finiteNumber(share, 'share'),
    corners: points.map((point) => {
      const { x, y } = recordValue(point, 'point')
      return { x: finiteNumber(x, 'x'), y: finiteNumber(y, 'y') }
    }),
  }
}
// Keep only the location of a saved view. A long-lived entry must not
// hold the other pictures in its block in memory.
function pageView(value: unknown, store: Store, at: number, end: number) {
  const scan = arrayValue(value, 'scan')
  const width = positiveInteger(scan[0], 'width')
  const height = positiveInteger(scan[1], 'height')
  const size = positiveInteger(scan[2], 'size')
  const crc = index(scan[3])
  const shift = scan[4]
  if (
    Math.max(width, height) !== 512 ||
    size > maxScan ||
    at + size > end ||
    (shift !== 0 && shift !== 1 && shift !== 2)
  )
    bad()
  return {
    size,
    async read() {
      const bits = await store.read(at, size)
      if (crc32(bits) !== crc) damaged()
      return unpack({ width, height, bits, shift })
    },
  }
}

export function load(
  bytes: Uint8Array,
  store: Store,
  start: number,
  end: number,
  wanted?: number[],
): Entry[] {
  if (bytes.length < 12 || bytes.length > maxIndex) bad()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.getUint32(4, true)
  if (
    view.getUint32(0, true) !== magic ||
    length > maxHeader ||
    length + 12 > bytes.length ||
    view.getUint32(8, true) !== crc32(bytes.subarray(12))
  )
    bad()
  let offset = 12 + length
  const header = recordValue(
    JSON.parse(decoderFor('utf-8', { fatal: true }).decode(bytes.subarray(12, offset))),
    'index',
  )
  const list = arrayValue(header.entries, 'entries')
  if (list.length > 128) bad()
  const entries = list.map((value, index) => {
    const item = recordValue(value, 'entry')
    const { stamp, digest, pixels, hash } = item
    const width = positiveInteger(item.w, 'w'),
      height = positiveInteger(item.h, 'h')
    if (
      width > 160 ||
      height > 160 ||
      typeof stamp !== 'string' ||
      typeof digest !== 'string' ||
      typeof pixels !== 'string' ||
      typeof hash !== 'string' ||
      !/^[a-f0-9]{16}$/.test(hash)
    )
      bad()
    const members = arrayValue(item.members, 'members').map((value) => {
      const [file, id] = arrayValue(value, 'member')
      if (typeof file !== 'string' || typeof id !== 'string') bad()
      return [file, id] as const
    })
    const count = width * height
    const details = facts(item.facts)
    const packed = item.packed === true
    const length = packed ? Math.ceil(count / 2) : count
    if (
      offset + length > bytes.length ||
      (packed && (width > 64 || height > 64 || Math.max(details.width, details.height) <= 160))
    )
      bad()
    const take = !wanted || wanted.includes(index)
    const data = !take
      ? new Uint8Array(0)
      : packed
        ? new Uint8Array(count)
        : bytes.slice(offset, offset + count)
    if (packed && take)
      for (let i = 0; i < count; i++) {
        const value = Number(bytes[offset + (i >> 1)])
        data[i] = 17 * (i & 1 ? value & 15 : value >> 4)
      }
    offset += length
    let view: Entry['view']
    // An older block may have ranked the page with a different ink layer.
    if (details.format === 'PDF' && details.reduced && item.scan === undefined) bad()
    if (item.scan != null) {
      if (details.format !== 'PDF' || Math.max(details.width, details.height) < 512) bad()
      const scan = pageView(item.scan, store, start, end)
      view = scan.read
      start += scan.size
    }
    return {
      ...(view && { view }),
      facts: details,
      members,
      stamp,
      digest,
      pixels,
      hash,
      gray: { width, height, data },
    }
  })
  if (offset !== bytes.length || start !== end) bad()
  return entries
}
export function failure(value: unknown): Failure {
  const { file, stamp, message } = recordValue(value, 'failure')
  return {
    file: requiredString(file, 'file'),
    stamp: typeof stamp === 'string' ? stamp : bad(),
    message: requiredString(message, 'message'),
  }
}
