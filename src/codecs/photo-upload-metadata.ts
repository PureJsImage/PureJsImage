import { parseIsoGainMapMetadata } from '../gain-map-iso.ts'
import { type ImageSource, MemorySource, SourceReader } from '../source.ts'
import { type BoundedXmlElement, parseBoundedXml, xmlAttribute } from '../xmp-xml.ts'
import { ascii, uint16BigEndian, uint32BigEndian } from './helpers.ts'
import { walkJpegMarkers } from './jpeg-marker-walk.ts'
import {
  assembleJpegIccProfile,
  isJpegExif,
  type JpegIccChunk,
  jpegXmpPacket,
  parseJpegIccChunk,
  segmentHasName,
} from './jpeg-metadata.ts'
import { boundedHeaders, checkTable, type Inventory, maxEntries, view } from './upload-metadata.ts'

/** Both EXIF and MPF use classic TIFF directories. Offsets are relative to the byte order. */
function directories(bytes: Uint8Array) {
  const data = view(bytes)
  const little = data.getUint16(0) === 0x4949
  const u16 = (i: number) => data.getUint16(i, little)
  const u32 = (i: number) => data.getUint32(i, little)
  checkTable((little || u16(0) === 0x4d4d) && u16(2) === 42)
  let left = maxEntries
  function directory(start: number) {
    const count = u16(start)
    left -= count
    const end = start + 2 + count * 12
    checkTable(start >= 8 && left >= 0 && end <= bytes.length)
    const tags = new Map<number, number>()
    for (let p = start + 2; p < end; p += 12) {
      const tag = u16(p)
      checkTable(!tags.has(tag))
      tags.set(tag, p)
    }
    function field(tag: number, type: number, count: number) {
      const p = tags.get(tag)
      if (p === undefined) return
      checkTable(u16(p + 2) === type && u32(p + 4) === count)
      return p + 8
    }
    function long(tag: number) {
      const i = field(tag, 4, 1)
      return i === undefined ? undefined : u32(i)
    }
    return { tags, field, long, next: end + 4 <= bytes.length ? u32(end) : 0 }
  }
  return { first: directory(u32(4)), directory, u32 }
}

function jpegSize(bytes: Uint8Array) {
  for (const { marker, payloadOffset: start, end } of walkJpegMarkers(bytes, {
    maximumMarkerCount: maxEntries,
  })) {
    if (marker === 0xda) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      checkTable(start + 6 <= end)
      const width = uint16BigEndian(bytes, start + 3)
      const height = uint16BigEndian(bytes, start + 1)
      checkTable(width && height)
      return { width, height }
    }
  }
  throw new Error('Missing JPEG frame')
}

export function validCoordinate(data: DataView, little: boolean, maximum: number) {
  const value = (i: number) => data.getUint32(i, little) / data.getUint32(i + 4, little)
  const minutes = value(8)
  const seconds = value(16)
  return minutes < 60 && seconds < 60 && value(0) + minutes / 60 + seconds / 3600 <= maximum
}

export function exifFacts(facts: Inventory, data: Uint8Array, offset?: number) {
  facts.metadata.add('exif')
  try {
    const skip = isJpegExif(data) ? 6 : 0
    const bytes = data.subarray(skip)
    const { first, directory, u32 } = directories(bytes)
    const gps = first.long(0x8825)
    if (gps) {
      const tags = directory(gps)
      function coordinate(tag: number, directions: string, maximum: number) {
        const ref = tags.field(tag, 2, 2)
        const field = tags.field(tag + 1, 5, 3)
        if (!ref || !field) return false
        const start = u32(field)
        return (
          directions.includes(ascii(bytes, ref, 1)) &&
          bytes[ref + 1] === 0 &&
          validCoordinate(view(bytes.subarray(start, start + 24)), bytes[0] === 0x49, maximum)
        )
      }
      if (coordinate(1, 'NS', 90) && coordinate(3, 'EW', 180)) facts.metadata.add('position')
      else if (tags.tags.has(2) || tags.tags.has(4)) facts.unchecked.add('GPS coordinates')
    }
    if (
      first.tags.has(0x010e) ||
      (first.long(0x8769) && directory(first.long(0x8769) ?? 0).tags.has(0x9286))
    )
      facts.metadata.add('comment')
    if (!first.next) return
    const thumb = directory(first.next)
    const start = thumb.long(0x201)
    const length = thumb.long(0x202)
    if (start === undefined && length === undefined) return
    checkTable(start && length && start + length <= bytes.length)
    const jpeg = bytes.subarray(start, start + length)
    checkTable(uint16BigEndian(jpeg, length - 2) === 0xffd9)
    const size = jpegSize(jpeg)
    facts.metadata.add('thumbnail')
    const at = offset === undefined ? undefined : offset + skip + start
    facts.add({ role: 'preview', ...size, ...(at !== undefined && { range: [at, at + length] }) })
  } catch {
    facts.unchecked.add('EXIF directory')
  }
}

const google = 'http://ns.google.com/photos/1.0/'
const camera = `${google}camera/`
const item = `${google}container/item/`
const depth = `${google}depthmap/`
const extension = 'http://ns.adobe.com/xmp/extension/\0'
interface Signals {
  motion?: number
  padding?: number
  extensionId?: string
  gainLength?: number
  gain?: boolean
  iso?: boolean
}

/** Check the namespace, including when an author chooses a different prefix. */
export function xmpFacts(facts: Inventory, bytes: Uint8Array, signals: Signals = {}) {
  facts.metadata.add('xmp')
  try {
    const root = parseBoundedXml(bytes)
    function visit(node: BoundedXmlElement) {
      const get = (ns: string, key: string) =>
        xmlAttribute(node, ns, key) ??
        node.children.find((c) => c.namespace === ns && c.localName === key)?.text.trim()
      const id = get('http://ns.adobe.com/xmp/note/', 'HasExtendedXMP')
      if (id) signals.extensionId = id
      if (get(item, 'Semantic') === 'Primary' && get(item, 'Padding'))
        signals.padding = Number(get(item, 'Padding'))
      if (get(camera, 'MicroVideo') === '1')
        signals.motion = Number(get(camera, 'MicroVideoOffset'))
      if (get(item, 'Semantic') === 'MotionPhoto' && get(item, 'Mime') === 'video/mp4')
        signals.motion = Number(get(item, 'Length'))
      if (get(item, 'Semantic') === 'GainMap' && get(item, 'Mime') === 'image/jpeg')
        signals.gainLength = Number(get(item, 'Length'))
      if (
        get('http://ns.adobe.com/hdr-gain-map/1.0/', 'Version') === '1.0' ||
        get('http://ns.apple.com/pixeldatainfo/1.0/', 'AuxiliaryImageType') ===
          'urn:com:apple:photo:2020:aux:hdrgainmap'
      )
        signals.gain = true
      const data = get(depth, 'Data')
      if (data) {
        const image = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        const mime = get(depth, 'Mime')
        const png = segmentHasName(image, '\x89PNG\r\n\x1a\n')
        checkTable(!mime || mime === (png ? 'image/png' : 'image/jpeg'))
        if (png) checkTable(image.length >= 33 && segmentHasName(image, 'IHDR', 12))
        const size = png
          ? { width: uint32BigEndian(image, 16), height: uint32BigEndian(image, 20) }
          : jpegSize(image)
        checkTable(size.width && size.height)
        facts.add({ role: 'depth', ...size })
      }
      for (const child of node.children) visit(child)
    }
    visit(root)
  } catch {
    facts.unchecked.add('XMP packet')
  }
}

function mpf(bytes: Uint8Array, base: number, size: number) {
  const { first, u32 } = directories(bytes)
  const count = first.long(0xb001)
  checkTable(count && count <= maxEntries)
  const table = first.field(0xb002, 7, count * 16)
  checkTable(table)
  const start = u32(table)
  checkTable(start + count * 16 <= bytes.length)
  const ranges: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const p = start + i * 16
    const begin = (i ? base : 0) + u32(p + 8)
    const length = u32(p + 4)
    checkTable((i || !begin) && length >= 4 && begin + length <= size)
    ranges.push([begin, begin + length])
  }
  return ranges
}

// The ordinary source buffer is 256 KiB. Never pull a larger remote JPEG through its scans.
const scanLimit = 262_144
const isoName = 'urn:iso:std:iso:ts:21496:-1\0'

export async function jpegFacts(facts: Inventory, input: ImageSource) {
  const source = boundedHeaders(input)
  const full =
    input instanceof MemorySource || input.size <= scanLimit
      ? await input.read(0, input.size)
      : undefined
  const signals: Signals = {}
  let extended: Uint8Array | undefined
  let received = 0
  const chunks: JpegIccChunk[] = []
  let ranges: [number, number][] | undefined
  let end = 0
  let left = maxEntries
  function segment(marker: number, bytes: Uint8Array, start: number, info: Signals) {
    const primary = info === signals
    try {
      if (marker === 0xe1) {
        if (primary && isJpegExif(bytes)) exifFacts(facts, bytes, start)
        const packet = jpegXmpPacket(bytes)
        if (packet) xmpFacts(facts, packet, info)
        if (segmentHasName(bytes, extension)) {
          facts.metadata.add('xmp')
          const at = extension.length + 32
          checkTable(
            primary &&
              bytes.length > at + 8 &&
              ascii(bytes, extension.length, 32) === signals.extensionId,
          )
          const length = uint32BigEndian(bytes, at)
          checkTable(length <= 1_048_576 && uint32BigEndian(bytes, at + 4) === received)
          extended ??= new Uint8Array(length)
          checkTable(extended.length === length)
          extended.set(bytes.subarray(at + 8), received)
          received += bytes.length - at - 8
        }
      } else if (marker === 0xe2) {
        if (primary && segmentHasName(bytes, 'MPF\0')) {
          checkTable(!ranges)
          ranges = mpf(bytes.subarray(4), start + 4, input.size)
        } else if (segmentHasName(bytes, isoName)) {
          const iso = bytes.subarray(isoName.length)
          if (primary) checkTable(iso.length === 4 && uint16BigEndian(iso, 0) === 0)
          else parseIsoGainMapMetadata(iso)
          info.iso = true
        } else if (primary && segmentHasName(bytes, 'ICC_PROFILE\0')) {
          facts.metadata.add('icc')
          const chunk = parseJpegIccChunk(bytes, 0, bytes.length)
          checkTable(chunk && chunks.length < 255)
          chunks.push(chunk)
        }
      } else if (marker === 0xfe) facts.metadata.add('comment')
      else if (marker === 0xed && segmentHasName(bytes, 'Photoshop 3.0\0')) {
        for (let p = 14; p < bytes.length; ) {
          checkTable(segmentHasName(bytes, '8BIM', p) && --left >= 0)
          const resource = uint16BigEndian(bytes, p + 4)
          p += 6 + (((bytes[p + 6] ?? 0) + 2) & ~1)
          const n = uint32BigEndian(bytes, p)
          p += 4 + n
          checkTable(p <= bytes.length)
          if (resource === 0x404) facts.metadata.add('iptc')
          p += n & 1
        }
      }
    } catch {
      facts.unchecked.add('JPEG metadata')
    }
  }
  async function header(start: number, stop: number, info: Signals) {
    const reader = new SourceReader(source, start, 4096)
    checkTable(uint16BigEndian(await reader.read(2), 0) === 0xffd8)
    let size: { width: number; height: number } | undefined
    while (reader.position < stop && --left >= 0) {
      checkTable((await reader.readByte()) === 255)
      let marker = await reader.readByte()
      while (marker === 255) marker = await reader.readByte()
      if (marker === 1) continue
      const length = uint16BigEndian(await reader.read(2), 0) - 2
      const at = reader.position
      checkTable(length >= 0 && at + length <= stop)
      if (marker === 0xda && size) return size
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const frame = await reader.read(length)
        size = { width: uint16BigEndian(frame, 3), height: uint16BigEndian(frame, 1) }
        checkTable(size.width && size.height)
      } else if (marker >= 0xe1 && marker <= 0xfe)
        segment(marker, await reader.read(length), at, info)
      else reader.skip(length)
    }
    throw new Error('Missing JPEG scan')
  }

  if (full) {
    try {
      for (const part of walkJpegMarkers(full, { maximumMarkerCount: maxEntries })) {
        checkTable(--left >= 0)
        const { marker, payloadOffset } = part
        if (marker === 0xd9) end = part.end
        else if (marker >= 0xe1)
          segment(marker, full.subarray(payloadOffset, part.end), payloadOffset, signals)
      }
    } catch {
      facts.unchecked.add('JPEG end marker')
    }
  } else {
    facts.unchecked.add('JPEG scan markers and trailing data above 256 KiB')
    await header(0, input.size, signals)
  }
  if (signals.extensionId) {
    if (extended && received === extended.length) xmpFacts(facts, extended, signals)
    else facts.unchecked.add('Extended XMP')
  }
  try {
    const icc = assembleJpegIccProfile(chunks)
    if (icc) facts.icc(icc)
  } catch {
    facts.unchecked.add('ICC profile')
  }
  const first = ranges?.[0]
  if (first && !full) {
    // Pixel and Apple sometimes write the wrong primary length. Check the marker
    // at the first secondary offset independently before using that boundary.
    const boundary = ranges?.slice(1).reduce((n, [at]) => Math.min(n, at), input.size) ?? input.size
    for (const at of [boundary, first[1]]) {
      if (
        at >= 4 &&
        at <= boundary &&
        uint16BigEndian(await source.read(at - 2, 2), 0) === 0xffd9
      ) {
        end = at
        break
      }
    }
  }
  if (end) facts.main = { ...facts.main, range: [0, end] }
  if (ranges && first) {
    if (first[1] !== end) facts.unchecked.add('MPF primary length')
    const other = ranges.slice(1).sort((a, b) => a[0] - b[0])
    for (const range of other) {
      const [start, stop] = range
      if (!end || start < end) {
        facts.unchecked.add('MPF range')
        continue
      }
      try {
        checkTable(uint16BigEndian(await source.read(stop - 2, 2), 0) === 0xffd9)
        const info: Signals = {}
        const size = await header(start, stop, info)
        const gain =
          info.gain ||
          (info.iso && signals.iso) ||
          (signals.gain && signals.gainLength === stop - start)
        facts.add({ role: gain ? 'gain-map' : 'other', range, ...size })
        if (start > end && full) facts.parts.add('trailing-data')
        end = stop
      } catch {
        facts.unchecked.add('MPF picture')
      }
    }
  }
  const motion = signals.motion
  if (motion !== undefined) {
    const start = input.size - motion
    const padding = signals.padding ?? 0
    const boundary = start - padding
    if (
      Number.isSafeInteger(motion) &&
      motion >= 12 &&
      Number.isSafeInteger(padding) &&
      padding >= 0 &&
      boundary >= 4 &&
      (end
        ? boundary >= end
        : !full && uint16BigEndian(await source.read(boundary - 2, 2), 0) === 0xffd9)
    ) {
      const prefix = await source.read(start, 12)
      const length = uint32BigEndian(prefix, 0)
      if (length >= 12 && length <= motion && ascii(prefix, 4, 4) === 'ftyp') {
        facts.parts.add('motion')
        if (end && boundary > end) facts.parts.add('trailing-data')
        return
      }
    }
    facts.unchecked.add('Motion photo offset')
  }
  if (full && end && end < input.size) facts.parts.add('trailing-data')
}
