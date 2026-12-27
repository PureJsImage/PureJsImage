import { throwIfAborted } from '../abort.ts'
import { limitExceeded } from '../errors.ts'
import type { SessionMeter } from '../inspect/source.ts'
import type { CropOptions } from '../pipeline.ts'
import type { RasterBlock } from '../raster.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'
import type {
  NormalizedScientificPlaneReadRequest,
  ScientificDataset,
  ScientificPlaneStorage,
} from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import type { ImageSource } from '../source.ts'

/** Memory that a reader keeps for itself. */
export class Budget {
  available: number
  /** Give back memory that is only held to save time. */
  release = () => {}
  constructor(bytes: number) {
    this.available = bytes
  }
  reserve(bytes: number) {
    if (bytes > this.available) this.release()
    if (!Number.isSafeInteger(bytes) || bytes > this.available)
      throw limitExceeded(
        `This needs ${bytes.toLocaleString('en-US')} more bytes and ${this.available.toLocaleString('en-US')} are left within maxWorkingBytes.`,
      )
    this.available -= bytes
  }
}

/**
 * The bytes of each file that one read took, as sorted pairs of a start and an end. A plane can
 * need one read for each row, so the pairs share one array.
 */
type Taken = ReadonlyMap<ImageSource, readonly number[]>
interface Read {
  readonly area: CropOptions
  readonly taken: Taken
}
interface Piece {
  readonly area: CropOptions
  readonly data: Uint8Array
}

function add(spans: number[], start: number, end: number) {
  const last = spans.length - 1
  if (last > 0 && start >= (spans[last - 1] ?? 0) && start <= (spans[last] ?? 0))
    spans[last] = Math.max(spans[last] ?? 0, end)
  else spans.push(start, end)
}

/** Sort and join, so that bytes read twice count once. */
function sorted(spans: readonly number[]): readonly number[] {
  if (spans.every((value, i) => i === 0 || value >= (spans[i - 1] ?? 0))) return spans
  const pairs = Array.from({ length: spans.length / 2 }, (_, i) => spans.slice(2 * i, 2 * i + 2))
  const result: number[] = []
  for (const [start = 0, end = 0] of pairs.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)))
    add(result, start, end)
  return result
}

/** Count the bytes in both lists. */
function common(a: readonly number[], b: readonly number[]) {
  let bytes = 0
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const endA = a[i + 1] ?? 0
    const endB = b[j + 1] ?? 0
    bytes += Math.max(0, Math.min(endA, endB) - Math.max(a[i] ?? 0, b[j] ?? 0))
    if (endA < endB) i += 2
    else j += 2
  }
  return bytes
}

function count(taken: Taken) {
  let bytes = 0
  for (const spans of taken.values()) bytes += common(spans, spans)
  return bytes
}

/** Whether a read took nearly all of its bytes from the same place as an earlier one. */
function repeats(before: Taken, now: Taken) {
  const bytes = count(now)
  let again = 0
  for (const [source, spans] of now) again += common(spans, before.get(source) ?? [])
  return bytes > 0 && again >= 0.75 * bytes
}

const smallest = 256

/** The smallest piece of complete stored tiles that is not less than 256 pixels. */
const whole = (tile: number) => tile * Math.ceil(smallest / tile)

/** Double `size` until one aligned block holds both positions. */
function holding(a: number, b: number, size: number) {
  let block = Math.max(size, smallest)
  while (Math.floor(a / block) !== Math.floor(b / block)) block *= 2
  return block
}

/**
 * Whether no 256 pixel block of the plane holds part of both areas. Neighbouring reads with a
 * margin overlap, so they repeat bytes even when every stored part is small.
 */
function apart(a: CropOptions, b: CropOptions) {
  const block = (position: number) => Math.floor(position / smallest)
  return (
    block(a.x + a.width - 1) < block(b.x) ||
    block(b.x + b.width - 1) < block(a.x) ||
    block(a.y + a.height - 1) < block(b.y) ||
    block(b.y + b.height - 1) < block(a.y)
  )
}

const middle = ({ x, y, width, height }: CropOptions) => [x + width / 2, y + height / 2] as const

const overlap = (a: CropOptions, b: CropOptions): CropOptions => {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return {
    x,
    y,
    width: Math.min(a.x + a.width, b.x + b.width) - x,
    height: Math.min(a.y + a.height, b.y + b.height) - y,
  }
}
const covers = (a: CropOptions, b: CropOptions) => {
  const { width, height } = overlap(a, b)
  return width === b.width && height === b.height
}

/**
 * Read rectangles of one plane without decoding a stored part of the file again for every tile.
 *
 * Many readers decode a large part, often the complete file, to return a few pixels. Such a reader
 * takes the same bytes from the file for the next tile. When that happens, both tiles come from one
 * stored part, so the next read asks for the aligned block that holds both and keeps it. The block
 * doubles until the next one takes other bytes. No format is named here. A reader that takes only
 * what a tile needs never repeats bytes, and its reads pass through unchanged.
 *
 * A reader that states its stored tiles needs no learning. Its pieces are complete stored tiles.
 */
export function pieceReader(
  dataset: ScientificDataset,
  plane: NormalizedScientificPlaneReadRequest,
  meter: SessionMeter,
  budget: Budget,
  windowBytes: number,
  tile?: ScientificPlaneStorage['tile'],
) {
  const { sampleType, components } = dataset.descriptor
  const pixelBytes = rasterSampleBytes(sampleType) * components.length
  const size = ({ width, height }: CropOptions) => width * height * pixelBytes
  const unitWidth = tile ? whole(tile[0]) : smallest
  const unitHeight = tile ? whole(tile[1]) : smallest
  // Zero until bytes repeat. Reads pass through until then.
  let pieceWidth = tile ? unitWidth : 0
  let pieceHeight = tile ? unitHeight : 0
  let largest = windowBytes
  // The last few reads, and the first read of the last row of tiles.
  const recent: Read[] = []
  let first: Read | undefined
  // The oldest piece comes first.
  const held = new Set<Piece>()
  let kept = 0

  function drop(piece: Piece) {
    if (!held.delete(piece)) return
    kept -= size(piece.area)
    budget.available += size(piece.area)
  }
  budget.release = () => {
    for (const piece of held) drop(piece)
  }

  function learn(area: CropOptions, bytes: Taken) {
    if (tile) return
    const below = first !== undefined && area.y >= first.area.y + first.area.height
    const before =
      below && first && apart(first.area, area)
        ? first
        : recent.findLast((read) => apart(read.area, area))
    let taken = bytes
    // When nothing was read, the reader may keep the stored bytes and decode them again. That
    // costs little when the bytes are fewer than the samples they gave, so leave those readers.
    if (before && !taken.size && count(before.taken) > size(before.area)) taken = before.taken
    if (before && repeats(before.taken, taken)) {
      const [x, y] = middle(area)
      const [earlierX, earlierY] = middle(before.area)
      pieceWidth = holding(earlierX, x, pieceWidth)
      pieceHeight = holding(earlierY, y, pieceHeight)
    }
    const read = { area, taken }
    recent.push(read)
    // A row of tiles with margins can take four reads for each tile.
    if (recent.length > 16) recent.shift()
    if (!first || below || area.y < first.area.y) first = read
  }

  async function* noted(request: NormalizedScientificPlaneReadRequest) {
    const taken = new Map<ImageSource, number[]>()
    meter.observe = (source, offset, length) => {
      const spans = taken.get(source) ?? []
      add(spans, offset, offset + length)
      taken.set(source, spans)
    }
    try {
      yield* dataset.readPlane(request)
    } finally {
      meter.observe = undefined
    }
    learn(request, new Map([...taken].map(([source, spans]) => [source, sorted(spans)])))
  }

  async function load(area: CropOptions, request: NormalizedScientificPlaneReadRequest) {
    const bytes = size(area)
    budget.reserve(bytes)
    kept += bytes
    try {
      const data = new Uint8Array(bytes)
      const source = { descriptor: dataset.descriptor, readPlane: noted }
      await copyNativePlane(source, { ...request, ...area }, data, area.width)
      const piece = { area, data }
      held.add(piece)
      return piece
    } catch (error) {
      kept -= bytes
      budget.available += bytes
      throw error
    }
  }

  /** Put a rectangle together from pieces. Without memory for one piece this returns nothing. */
  async function assemble(request: NormalizedScientificPlaneReadRequest) {
    const { signal } = request
    const limit = Math.min(largest, (budget.available + kept) / 2)
    let width = pieceWidth
    let height = pieceHeight
    const area = (x: number, y: number) => overlap({ x, y, width, height }, plane)
    while (size(area(0, 0)) > limit) {
      if (height > unitHeight) height /= 2
      else if (width > unitWidth) width /= 2
      else return
    }
    const output = new Uint8Array(size(request))
    const stride = request.width * pixelBytes
    const left = Math.floor(request.x / width) * width
    const top = Math.floor(request.y / height) * height
    for (let y = top; y < request.y + request.height; y += height)
      for (let x = left; x < request.x + request.width; x += width) {
        const part = overlap(area(x, y), request)
        let piece = [...held].find((item) => covers(item.area, part))
        if (piece) {
          held.delete(piece)
          held.add(piece)
        } else {
          const next = area(x, y)
          for (const item of held) {
            const shared = overlap(item.area, request)
            // A piece one tile high serves only this row. Taller ones are kept for later rows.
            const passed = height === unitHeight && (shared.width <= 0 || shared.height <= 0)
            if (passed || kept + size(next) > limit) drop(item)
          }
          try {
            piece = await load(next, request)
          } catch {
            throwIfAborted(signal)
            // A reader can refuse a large area, or a part outside this tile can be damaged.
            largest = size(next) - 1
            return
          }
        }
        const pitch = piece.area.width * pixelBytes
        const from = (part.y - piece.area.y) * pitch + (part.x - piece.area.x) * pixelBytes
        const to = (part.y - request.y) * stride + (part.x - request.x) * pixelBytes
        for (let row = 0; row < part.height; row++) {
          const start = from + row * pitch
          const end = start + part.width * pixelBytes
          output.set(piece.data.subarray(start, end), to + row * stride)
        }
      }
    return output
  }

  return async function* read(
    request: NormalizedScientificPlaneReadRequest,
  ): AsyncGenerator<RasterBlock> {
    const data = pieceWidth ? await assemble(request) : undefined
    if (!data) {
      yield* noted(request)
      return
    }
    const { x, y, width, height } = request
    const format = { sampleType, channels: components.length, planar: false }
    yield { x, y, width, height, stride: width * pixelBytes, format, data }
  }
}
