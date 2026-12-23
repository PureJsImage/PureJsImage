import { throwIfAborted } from '../abort.ts'
import { crc32 } from '../codecs/crc32.ts'
import { limitExceeded } from '../errors.ts'
import { arrayValue, recordValue, requiredString } from '../scientific/input-values.ts'
import { type Failure, failure, index, load, readLink, save } from './cache.ts'
import { addPart, buildPart, capacity, damaged, type Part, type Store } from './lists.ts'
import { maxScan } from './pack.ts'
import { noPictures } from './picture.ts'
import type { CopyLink, Entry } from './types.ts'

interface Block {
  start: number
  offset: number
  length: number
  views?: number
  count: number
  /** The longest side in pixels, if it is over `largeSide`. */
  large?: number
}

// A view of 512 pixels shows such a picture at less than 1/16 of its size.
const largeSide = 8192

interface CutNote {
  file: string
  message: string
  /** Just this picture of the file could not be read. */
  name?: string
  limit?: number
}

export interface Catalog {
  generation: number
  inventory: string
  count: number
  blocks: Block[]
  parts: Part[]
  removed: number[]
  failed: Failure[]
  /** With `limit`, just that many pictures of the file were read, and it has more. */
  notes: CutNote[]
  links: CopyLink[]
  linked: [string, number][]
  grouped: boolean
}

export function empty(): Catalog {
  return {
    generation: 0,
    inventory: '',
    count: 0,
    blocks: [],
    parts: [],
    removed: [],
    failed: [],
    notes: [],
    links: [],
    linked: [],
    grouped: false,
  }
}
/** Files without pictures were read, so they are no failures. The index keeps them with those. */
export function outcome({ failed, notes }: Catalog) {
  const bare = failed.filter((f) => f.message === noPictures).map((f) => f.file)
  const more = bare.length > 10 ? ` and ${bare.length - 10} more` : ''
  return {
    failed: [
      ...failed
        .filter((f) => f.message !== noPictures)
        .map(({ file, message }) => ({ file, message })),
      ...notes.flatMap(({ file, name, message }) => (name ? [{ file, name, message }] : [])),
    ],
    truncated: notes.flatMap(({ file, limit }) => (limit ? [{ file, read: limit }] : [])),
    notes: [
      ...notes.flatMap((n) => (n.name ? [] : [n.message])),
      ...(bare.length
        ? [
            `No pictures in ${bare.slice(0, 10).join(', ')}${more}. Text and drawings of a PDF are not searched.`,
          ]
        : []),
    ],
  }
}

export function nothingFound({ count, removed, blocks }: Catalog) {
  const pictures = count - removed.length
  const side = Math.max(...blocks.map((b) => b.large ?? 0))
  const large =
    side > 0
      ? ` The largest picture is ${side} pixels long. This search compares views of up to 512 pixels, so it can miss a small part of such a picture. Search that picture with \`locate\`.`
      : ''
  return `No place was confirmed. The search covered ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}. Text and drawings of a PDF are not searched. If you expected a match, check the selected files or try a larger crop with more detail.${large}`
}

/** Files with more pictures that this limit lets us read, and how many the index has. */
export function cutShort({ notes }: Catalog, limit: number) {
  const files = new Map<string, number>()
  for (const { file, limit: read } of notes) if (read && read < limit) files.set(file, read)
  return files
}

// Another number for every change of the fields, so that an index of an earlier version is rebuilt.
const magic = 0x37595043
const header = 64
const maxManifest = 16 * 1024 * 1024

function parse(bytes: Uint8Array, generation: number, offset: number): Catalog {
  const raw = recordValue(
    JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)),
    'catalog',
  )
  // Earlier group reports did not check for separate shots.
  if (raw.grouped === true && raw.linked === undefined) damaged()
  const parts = arrayValue(raw.parts, 'parts').map((value) => {
    const item = recordValue(value, 'part')
    const start = index(item.start),
      end = index(item.end),
      length = index(item.length)
    if (start < header || end < start || end + length > offset) damaged()
    return { start, end, length, crc: index(item.crc), level: index(item.level) }
  })
  let next = 0
  const blocks = arrayValue(raw.blocks, 'blocks').map((value) => {
    const item = recordValue(value, 'block')
    const position = index(item.offset),
      length = index(item.length),
      views = index(item.views ?? 0),
      count = index(item.count),
      start = index(item.start),
      large = index(item.large ?? 0)
    if (
      start !== next ||
      !count ||
      count > 128 ||
      position < header ||
      position + length + views > offset ||
      views > count * maxScan ||
      length > 20 * 1024 * 1024
    )
      damaged()
    next += count
    return {
      offset: position,
      length,
      count,
      start,
      ...(views && { views }),
      ...(large && { large }),
    }
  })
  const count = index(raw.count)
  if (parts.length > 64 || count !== next || count > capacity || typeof raw.inventory !== 'string')
    damaged()
  return {
    generation,
    inventory: raw.inventory,
    parts,
    blocks,
    count,
    removed: arrayValue(raw.removed, 'removed').map(index),
    failed: arrayValue(raw.failed, 'failed').map(failure),
    notes: arrayValue(raw.notes, 'notes').map((v) => {
      const item = recordValue(v, 'note')
      return {
        file: requiredString(item.file, 'file'),
        message: requiredString(item.message, 'message'),
        ...(item.name === undefined ? {} : { name: requiredString(item.name, 'name') }),
        ...(item.limit === undefined ? {} : { limit: index(item.limit) }),
      }
    }),
    linked: arrayValue(raw.linked ?? [], 'linked').map((pair) => {
      const [name, id] = arrayValue(pair, 'member')
      if (index(id) >= count) damaged()
      return [requiredString(name, 'name'), index(id)]
    }),
    links: arrayValue(raw.links, 'links').map(readLink),
    grouped: raw.grouped === true,
  }
}

// Publish a root only after every byte it refers to is durable. A torn
// root leaves the other slot and all the old lists intact.
export async function openCatalog(store: Store) {
  if (store.size < header) damaged()
  const bytes = await store.read(0, header)
  const view = new DataView(bytes.buffer, bytes.byteOffset, header)
  let newest: Catalog | undefined
  for (const at of [0, 32]) {
    const get = (i: number) => view.getUint32(at + i, true)
    if (get(0) !== magic || get(28) !== crc32(bytes.subarray(at, at + 28))) continue
    const generation = get(4),
      offset = view.getFloat64(at + 8, true),
      length = get(16)
    if (
      !Number.isSafeInteger(offset) ||
      offset < header ||
      length > maxManifest ||
      offset + length > store.size ||
      generation <= (newest?.generation ?? 0)
    )
      continue
    if (
      generation === 1 &&
      offset < 1048576 &&
      (get(24) !== crc32(await store.read(header, offset - header)) ||
        (store.size === offset + length && bytes.subarray(32).some((v) => v !== 0)))
    )
      continue
    const data = await store.read(offset, length)
    if (crc32(data) === get(20)) newest = parse(data, generation, offset)
  }
  return newest ?? damaged()
}
// Compact only before the first saved root. Moving its blocks would
// make a checkpoint unreadable if the process stopped during this copy.
async function pack(store: Store, catalog: Catalog, signal?: AbortSignal) {
  if (catalog.generation || !store.truncate || !catalog.parts.some((p) => p.level)) return
  const ranges = [...catalog.blocks, ...catalog.parts]
  const from = (r: Block | Part) => ('offset' in r ? r.offset : r.start)
  ranges.sort((a, b) => from(a) - from(b))
  const buffer = new Uint8Array(2 * 1024 * 1024)
  let offset = header
  for (const r of ranges) {
    const start = from(r)
    const size = 'end' in r ? r.end - r.start + r.length : r.length + (r.views ?? 0)
    if (start < offset) damaged()
    if (start !== offset) {
      for (let i = 0; i < size; i += buffer.length) {
        throwIfAborted(signal)
        const data = await store.read(start + i, Math.min(buffer.length, size - i), buffer)
        await store.write(offset + i, data)
      }
      if ('offset' in r) r.offset = offset
      else {
        r.start = offset
        r.end = offset + size - r.length
      }
    }
    offset += size
  }
  await store.truncate(offset)
}
/** Save what was read so far. A run that gets killed can go on from here the next time. */
export async function saveProgress(store: Store, catalog: Catalog, unfinished: CutNote[]) {
  const part = { ...catalog, inventory: '', grouped: false, links: [], linked: [] }
  part.notes = [...catalog.notes, ...unfinished]
  await write(store, part)
  catalog.generation = part.generation
}

export async function commit(store: Store, catalog: Catalog, signal?: AbortSignal) {
  await pack(store, catalog, signal)
  await write(store, catalog, signal)
}

async function write(store: Store, catalog: Catalog, signal?: AbortSignal) {
  const bytes = new TextEncoder().encode(JSON.stringify(catalog))
  if (bytes.length > maxManifest)
    throw limitExceeded('Split the collection. The list of groups and files exceeds 16 MiB.')
  const offset = store.size
  await store.write(offset, bytes)
  await store.sync()
  throwIfAborted(signal)
  const root = new Uint8Array(32)
  const view = new DataView(root.buffer)
  const put = (i: number, value: number) => view.setUint32(i, value, true)
  put(0, magic)
  put(4, ++catalog.generation)
  view.setFloat64(8, offset, true)
  put(16, bytes.length)
  put(20, crc32(bytes))
  if (catalog.generation === 1 && offset < 1048576)
    put(24, crc32(await store.read(header, offset - header)))
  put(28, crc32(root.subarray(0, 28)))
  await store.write((1 - (catalog.generation % 2)) * 32, root)
  await store.sync()
}

export async function append(
  store: Store,
  catalog: Catalog,
  batch: Entry[],
  points: Map<number, Uint32Array>,
) {
  if (catalog.count + batch.length > capacity)
    throw limitExceeded('Split the collection into indexes with at most 1048576 entries each.')
  for (let i = 0; i < batch.length; i += 128) {
    const entries = batch.slice(i, i + 128)
    const views: Uint8Array[] = []
    const data = save(entries, views)
    const size = views.reduce((n, v) => n + v.length, 0)
    const large = Math.max(...entries.map(({ facts }) => Math.max(facts.width, facts.height)))
    catalog.blocks.push({
      start: catalog.count,
      count: entries.length,
      offset: store.size,
      length: data.length,
      ...(size && { views: size }),
      ...(large > largeSide && { large }),
    })
    catalog.count += entries.length
    await store.write(store.size, data)
    for (const view of views) await store.write(store.size, view)
  }
  if (points.size) await addPart(store, catalog.parts, await buildPart(store, points))
}
export async function readBlock(store: Store, block: Block, wanted?: number[]) {
  const data = await store.read(block.offset, block.length)
  try {
    const start = block.offset + block.length
    const entries = load(data, store, start, start + (block.views ?? 0), wanted)
    if (entries.length !== block.count) damaged()
    return entries
  } catch {
    damaged()
  }
}
export async function selected(store: Store, catalog: Catalog, ids: number[]) {
  const result = new Map<number, Entry>()
  for (const block of catalog.blocks) {
    const wanted = ids.filter((id) => id >= block.start && id < block.start + block.count)
    if (!wanted.length) continue
    const entries = await readBlock(
      store,
      block,
      wanted.map((id) => id - block.start),
    )
    for (const id of wanted) {
      const e = entries[id - block.start]
      if (e) result.set(id, e)
    }
  }
  return result
}
