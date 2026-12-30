import type { ImageSource } from '../source.ts'
import { ascii, uint32BigEndian } from './helpers.ts'
import {
  createIsobmffReader,
  type IsobmffBox,
  type IsobmffMeta,
  type IsobmffReader,
  parseBrands,
  parseIsobmffMeta,
} from './isobmff.ts'
import { itemPictures } from './item-metadata.ts'
import { exifFacts, xmpFacts } from './photo-upload-metadata.ts'
import { checkTable, type Inventory, maxEntries } from './upload-metadata.ts'

/** Only the properties needed for the inventory. No decoder or codec-specific configuration. */
async function property(reader: IsobmffReader, box: IsobmffBox) {
  const { type } = box
  if (type === 'ispe') {
    const data = await reader.payload(box, 12)
    return { type, width: uint32BigEndian(data, 4), height: uint32BigEndian(data, 8) }
  }
  if (type === 'auxC') {
    const data = await reader.payload(box, 4096)
    const end = data.indexOf(0, 4)
    checkTable(end > 4)
    return { type, auxiliaryType: ascii(data, 4, end - 4) }
  }
  if (type === 'pixi') {
    const data = await reader.payload(box, 260)
    return { type, bits: data[5], channels: data[4] }
  }
  if (type === 'colr') {
    const name = ascii(await reader.source.read(box.contentStart, 4), 0, 4)
    if (name === 'prof' || name === 'rICC') return { type, profile: box }
  }
  return { type }
}

type Items = IsobmffMeta<Awaited<ReturnType<typeof property>>>

function itemRange(meta: Items, id: number, size: number): [number, number] | undefined {
  const location = meta.locations.get(id)
  if (!location || location.dataReferenceIndex || location.extents.length !== 1) return
  const [extent] = location.extents
  if (!extent) return
  const box = location.constructionMethod ? meta.idat : undefined
  if (location.constructionMethod && !box) return
  const start = (box?.contentStart ?? 0) + location.baseOffset + extent.offset
  const end = start + extent.length
  if (extent.length && end <= (box?.end ?? size)) return [start, end]
}

async function itemTable(facts: Inventory, reader: IsobmffReader, box: IsobmffBox, track = false) {
  const source = reader.source
  const meta = await parseIsobmffMeta(reader, box, property)
  checkTable(meta.items.size <= maxEntries && meta.associations.size <= maxEntries)
  if (!track) {
    for (const { id, role, width, height } of itemPictures(meta)) {
      const range = itemRange(meta, id, source.size)
      const grid = meta.items.get(id)?.type === 'grid'
      if (!width || !height) facts.unchecked.add('Item dimensions')
      if (!range && (meta.locations.get(id)?.extents.length ?? 0) <= 1)
        facts.unchecked.add('Item range')
      facts.add({
        role,
        ...(width && height && { width, height }),
        ...(range && !grid && { range }),
      })
      if (role === 'preview') facts.metadata.add('thumbnail')
      if (role !== 'main') continue
      for (const { index } of meta.associations.get(id) ?? []) {
        const p = meta.properties[index - 1]
        if (p?.bits) facts.bits = p.bits
        if (p?.channels === 1) facts.model = 'gray'
        if (p?.profile) {
          const { contentStart, end } = p.profile
          facts.icc(await source.read(contentStart + 4, end - contentStart - 4))
        }
      }
    }
  }
  for (const { type, contentType, id, protectionIndex, contentEncoding } of meta.items.values()) {
    const exif = type === 'Exif'
    if (!exif && !(type === 'mime' && contentType === 'application/rdf+xml')) continue
    facts.metadata.add(exif ? 'exif' : 'xmp')
    const range = itemRange(meta, id, source.size)
    if (!range || protectionIndex || contentEncoding) {
      facts.unchecked.add('Metadata item')
      continue
    }
    const [start, end] = range
    const data = await source.read(start, end - start)
    if (exif) {
      const skip = 4 + uint32BigEndian(data, 0)
      exifFacts(facts, data.subarray(skip), start + skip)
    } else xmpFacts(facts, data)
  }
}

async function tracks(facts: Inventory, reader: IsobmffReader, movie: IsobmffBox) {
  const children = (box: IsobmffBox) => reader.boxes(box.contentStart, box.end)
  for (const track of await children(movie)) {
    if (track.type !== 'trak') continue
    const boxes = await children(track)
    const mdia = boxes.find((b) => b.type === 'mdia')
    if (!mdia) continue
    const media = await children(mdia)
    const handler = media.find((b) => b.type === 'hdlr')
    if (!handler) continue
    const kind = ascii(await reader.payload(handler, 4096), 8, 4)
    if (kind === 'soun') facts.parts.add('audio')
    if (kind !== 'pict' && kind !== 'vide') continue
    const metadata = boxes.find((b) => b.type === 'meta')
    if (metadata) await itemTable(facts, reader, metadata, true)
    const mdhd = media.find((b) => b.type === 'mdhd')
    const minf = media.find((b) => b.type === 'minf')
    const stbl = minf && (await children(minf)).find((b) => b.type === 'stbl')
    const stts = stbl && (await children(stbl)).find((b) => b.type === 'stts')
    if (!mdhd || !stts || facts.delays.length) continue
    const time = await reader.payload(mdhd, 64)
    const scale = uint32BigEndian(time, time[0] === 1 ? 20 : 12)
    const table = await reader.payload(stts, 8 + 8 * maxEntries)
    const n = uint32BigEndian(table, 4)
    checkTable(scale && table.length === 8 + n * 8)
    for (let i = 8; i < table.length; i += 8) {
      const count = uint32BigEndian(table, i)
      const delay = (1000 * uint32BigEndian(table, i + 4)) / scale
      checkTable(count + facts.delays.length <= maxEntries)
      for (let j = 0; j < count; j++) facts.delays.push(delay)
    }
  }
}

export async function containerFacts(facts: Inventory, source: ImageSource) {
  const reader = createIsobmffReader(source, 'Image')
  // Bound even the wide counts in tables that fit in one read.
  const limited: IsobmffReader = {
    ...reader,
    async payload(box, max) {
      const bytes = await reader.payload(box, max)
      if (box.type === 'ipma') checkTable(uint32BigEndian(bytes, 4) <= maxEntries)
      if (box.type === 'iloc' && bytes[0] === 2) checkTable(uint32BigEndian(bytes, 6) <= maxEntries)
      return bytes
    },
  }
  for (const box of await reader.boxes(0, source.size)) {
    if (box.type === 'ftyp') {
      const brands = parseBrands(await reader.payload(box, 4096), 'Image')
      if (brands.some((b) => ['heic', 'heix', 'heim', 'heis'].includes(b)))
        facts.mime = 'image/heic'
    }
    if (box.type === 'meta') await itemTable(facts, limited, box)
    if (box.type === 'moov') await tracks(facts, limited, box)
    if (box.type === 'mini') facts.unchecked.add('Compact image items')
  }
}
