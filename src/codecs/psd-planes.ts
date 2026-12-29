import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, truncatedInput, unsupportedOperation } from '../errors.ts'
import { needsHost } from '../host-globals.ts'
import {
  hasStableSourceBuffers,
  type ImageSource,
  MemorySource,
  readExactly,
  SourceReader,
} from '../source.ts'
import { cancelReader } from '../stream-cancel.ts'
import { type PsdFile, type Span, uint16, uint32 } from './psd-file.ts'
import { zipSpans } from './psd-zip.ts'

/** The rows of one channel. Reading on is cheap. An earlier row may start the channel again. */
export interface Plane {
  /** Fill `output` with `count` rows from `row` on, without gaps. */
  read(row: number, count: number, output: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface PlaneShape {
  readonly width: number
  readonly height: number
  readonly depth: number
}

export const planeRowBytes = ({ width, depth }: PlaneShape): number =>
  Math.ceil((width * depth) / 8)

const readAhead = 65_536
const cutOff = () => truncatedInput('The pixels of this PSD are cut off')

// Channel readers take turns. Only keep read-ahead bytes if another channel cannot overwrite them.
function channelReader(source: ImageSource, start: number) {
  if (!(source instanceof MemorySource) && !hasStableSourceBuffers(source))
    return (offset: number, length: number) => readExactly(source, offset, length)
  const reader = new SourceReader(source, start, readAhead)
  return (offset: number, length: number) => {
    reader.position = offset
    return reader.read(length)
  }
}

class RawPlane implements Plane {
  readonly #read: ReturnType<typeof channelReader>
  readonly #offset: number
  readonly #rowBytes: number

  constructor(source: ImageSource, offset: number, rowBytes: number) {
    this.#read = channelReader(source, offset)
    this.#offset = offset
    this.#rowBytes = rowBytes
  }

  async read(row: number, count: number, output: Uint8Array): Promise<void> {
    const position = this.#offset + row * this.#rowBytes
    output.set(await this.#read(position, count * this.#rowBytes))
  }

  async close(): Promise<void> {}
}

/** Unpack one row. A run that goes past the row means that the file is damaged. */
export function unpackRow(
  packed: Uint8Array,
  start: number,
  end: number,
  output: Uint8Array,
  offset: number,
  length: number,
): void {
  const stop = offset + length
  let at = start
  let to = offset
  while (to < stop) {
    if (at >= end) throw invalidInput('A packed row of this PSD is too short')
    const control = packed[at++] ?? 0
    if (control === 128) continue
    if (control < 128) {
      const count = control + 1
      if (at + count > end || to + count > stop)
        throw invalidInput('A packed row of this PSD runs over its end')
      // A copy of a few bytes is faster without a view.
      if (count < 24) for (let i = 0; i < count; i++) output[to + i] = packed[at + i] ?? 0
      else output.set(packed.subarray(at, at + count), to)
      at += count
      to += count
    } else {
      const count = 257 - control
      if (at >= end || to + count > stop)
        throw invalidInput('A packed row of this PSD runs over its end')
      output.fill(packed[at++] ?? 0, to, to + count)
      to += count
    }
  }
}

class PackedPlane implements Plane {
  readonly #read: ReturnType<typeof channelReader>
  readonly #lengths: Uint32Array
  readonly #offset: number
  readonly #rowBytes: number
  #row = 0
  #position: number

  constructor(source: ImageSource, offset: number, lengths: Uint32Array, rowBytes: number) {
    this.#read = channelReader(source, offset)
    this.#lengths = lengths
    this.#offset = offset
    this.#position = offset
    this.#rowBytes = rowBytes
  }

  async read(row: number, count: number, output: Uint8Array): Promise<void> {
    const lengths = this.#lengths
    if (row < this.#row) {
      this.#row = 0
      this.#position = this.#offset
    }
    while (this.#row < row) this.#position += lengths[this.#row++] ?? 0
    let bytes = 0
    for (let i = 0; i < count; i++) bytes += lengths[row + i] ?? 0
    const packed = await this.#read(this.#position, bytes)
    let start = 0
    for (let i = 0; i < count; i++) {
      const end = start + (lengths[row + i] ?? 0)
      unpackRow(packed, start, end, output, i * this.#rowBytes, this.#rowBytes)
      start = end
    }
    this.#row = row + count
    this.#position += bytes
  }

  async close(): Promise<void> {}
}

// A source error must reach the caller even when we can retry the ZIP layout.
class ZipError extends ImageError {}

/** Bytes out of a zlib stream, in order. */
class Inflater {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>
  readonly #signal: AbortSignal | undefined
  #sourceError: unknown
  #chunk: Uint8Array = new Uint8Array()
  #at = 0

  constructor(source: ImageSource, { offset, length }: Span, signal: AbortSignal | undefined) {
    this.#signal = signal
    let stream: DecompressionStream
    try {
      stream = new DecompressionStream('deflate')
    } catch {
      throw new ImageError(
        'UNSUPPORTED_OPERATION',
        'ZIP in a PSD requires DecompressionStream with deflate. Save with PackBits (RLE) or without compression.',
        { details: { missing: 'DecompressionStream' } },
      )
    }
    needsHost('ReadableStream')
    let position = offset
    const end = offset + length
    const packed = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        pull: async (controller) => {
          try {
            if (position >= end) return controller.close()
            throwIfAborted(signal)
            const bytes = await source.read(position, Math.min(32_768, end - position))
            throwIfAborted(signal)
            if (!bytes.length) throw cutOff()
            position += bytes.length
            controller.enqueue(Uint8Array.from(bytes))
          } catch (error) {
            this.#sourceError = error
            controller.error(error)
          }
        },
      },
      { highWaterMark: 0 },
    )
    this.#reader = packed.pipeThrough(stream).getReader()
  }

  /** Copy the next `length` bytes into `output`, or pass over them when it is left out. */
  async take(length: number, output?: Uint8Array): Promise<void> {
    let done = 0
    while (done < length) {
      if (this.#at === this.#chunk.length) await this.#next()
      const part = Math.min(length - done, this.#chunk.length - this.#at)
      if (output) output.set(this.#chunk.subarray(this.#at, this.#at + part), done)
      this.#at += part
      done += part
    }
  }

  async finish(): Promise<void> {
    if (this.#at === this.#chunk.length) await this.#next(true)
    if (this.#at !== this.#chunk.length) throw invalidInput('Extra ZIP data in a PSD channel')
  }

  async #next(atEnd = false): Promise<void> {
    let next: ReadableStreamReadResult<Uint8Array>
    try {
      throwIfAborted(this.#signal)
      next = await this.#reader.read()
      throwIfAborted(this.#signal)
    } catch (error) {
      throwIfAborted(this.#signal)
      if (this.#sourceError) throw this.#sourceError
      if (error instanceof ImageError) throw error
      throw new ZipError(
        'INVALID_INPUT',
        'Cannot read the ZIP data of this PSD. Save with PackBits (RLE) or without compression. Try "dataset" for a different picture.',
      )
    }
    if (next.done) {
      if (atEnd) return
      throw new ZipError('TRUNCATED_INPUT', 'The ZIP data of this PSD is cut off')
    }
    this.#chunk = next.value
    this.#at = 0
  }

  async close(): Promise<void> {
    await cancelReader(this.#reader)
  }
}

/** Undo the differences between neighbors in one row. */
function undoPrediction(row: Uint8Array, width: number, depth: number, scratch: Uint8Array): void {
  if (depth === 16) {
    for (let at = 2; at < row.length; at += 2) {
      const value = uint16(row, at - 2) + uint16(row, at)
      row[at] = value >>> 8
      row[at + 1] = value
    }
    return
  }
  for (let at = 1; at < row.length; at++) row[at] = (row[at - 1] ?? 0) + (row[at] ?? 0)
  if (depth !== 32) return
  // The first bytes of all numbers come first, then the second ones, and so on.
  scratch.set(row)
  for (let x = 0; x < width; x++)
    for (let byte = 0; byte < 4; byte++) row[4 * x + byte] = scratch[byte * width + x] ?? 0
}

class ZipPlane implements Plane {
  readonly #open: () => Inflater
  /** Bytes of other channels that come first in the same stream. */
  readonly #before: number
  readonly #shape: PlaneShape
  readonly #rowBytes: number
  readonly #predicted: boolean
  readonly #last: boolean
  readonly #scratch: Uint8Array
  #stream: Inflater | undefined
  #row = 0

  constructor(
    source: ImageSource,
    span: Span,
    before: number,
    shape: PlaneShape,
    predicted: boolean,
    signal: AbortSignal | undefined,
    last = false,
  ) {
    this.#last = last
    this.#open = () => new Inflater(source, span, signal)
    this.#before = before
    this.#shape = shape
    this.#rowBytes = planeRowBytes(shape)
    this.#predicted = predicted
    this.#scratch = new Uint8Array(predicted && shape.depth === 32 ? this.#rowBytes : 0)
  }

  async read(row: number, count: number, output: Uint8Array): Promise<void> {
    if (row < this.#row) await this.close()
    if (!this.#stream) {
      this.#stream = this.#open()
      this.#row = 0
      await this.#stream.take(this.#before)
    }
    await this.#stream.take((row - this.#row) * this.#rowBytes)
    const bytes = count * this.#rowBytes
    await this.#stream.take(bytes, output)
    if (this.#last && row + count === this.#shape.height) await this.#stream.finish()
    if (this.#predicted)
      for (let at = 0; at < bytes; at += this.#rowBytes)
        undoPrediction(
          output.subarray(at, at + this.#rowBytes),
          this.#shape.width,
          this.#shape.depth,
          this.#scratch,
        )
    this.#row = row + count
  }

  async close(): Promise<void> {
    await this.#stream?.close()
    this.#stream = undefined
    this.#row = 0
  }
}

/** Packed rows of one channel, with the place after them. */
async function packedLengths(
  reader: SourceReader,
  height: number,
  rowBytes: number,
  wide: boolean,
  keep: boolean,
): Promise<{ readonly lengths?: Uint32Array; readonly total: number }> {
  const lengths = keep ? new Uint32Array(height) : undefined
  const size = wide ? 4 : 2
  // Twice the row is the most that a careless writer needs. More would only fill the memory.
  const maximum = 2 * rowBytes + 256
  let total = 0
  for (let row = 0; row < height; ) {
    const rows = Math.min(height - row, 4096)
    const table = await reader.read(rows * size)
    for (let i = 0; i < rows; i++) {
      const length = wide ? uint32(table, 4 * i) : uint16(table, 2 * i)
      if (length > maximum)
        throw invalidInput(`Row ${row + i} of this PSD says that it is packed into ${length} bytes`)
      if (lengths) lengths[row + i] = length
      total += length
    }
    row += rows
  }
  return { ...(lengths ? { lengths } : {}), total }
}

const unknownCompression = (value: number) =>
  unsupportedOperation(`PSD compression ${value} is not supported. Known are 0, 1, 2 and 3`)

/** Open some channels of the merged picture. All of its channels share one compression. */
export async function mergedPlanes(
  source: ImageSource,
  file: PsdFile,
  wanted: readonly number[],
  { signal }: Readonly<AbortOptions> = {},
): Promise<readonly Plane[]> {
  const { height, channels, big, picture } = file
  const rowBytes = planeRowBytes(file)
  if (picture + 2 > source.size) throw cutOff()
  const reader = new SourceReader(source, picture, readAhead)
  const compression = uint16(await reader.read(2), 0)
  const start = picture + 2
  const planeBytes = rowBytes * height
  if (compression === 0) {
    if (start + planeBytes * (Math.max(...wanted) + 1) > source.size) throw cutOff()
    return wanted.map((channel) => new RawPlane(source, start + channel * planeBytes, rowBytes))
  }
  if (compression === 1) {
    const tableEnd = start + channels * height * (big ? 4 : 2)
    if (tableEnd > source.size) throw cutOff()
    const planes = new Map<number, Plane>()
    let offset = tableEnd
    for (let channel = 0; channel <= Math.max(...wanted); channel++) {
      throwIfAborted(signal)
      const keep = wanted.includes(channel)
      const { lengths, total } = await packedLengths(reader, height, rowBytes, big, keep)
      if (offset + total > source.size) throw cutOff()
      if (lengths) planes.set(channel, new PackedPlane(source, offset, lengths, rowBytes))
      offset += total
    }
    return wanted.map((channel) => {
      const plane = planes.get(channel)
      if (!plane) throw invalidInput('This PSD has no such channel')
      return plane
    })
  }
  if (compression !== 2 && compression !== 3) throw unknownCompression(compression)
  const span = { offset: start, length: source.size - start }
  const predicted = compression === 3
  if (channels === 1) return [new ZipPlane(source, span, 0, file, predicted, signal, true)]

  // Try a shared stream first. A separate stream ends after the first channel.
  // Only then walk the Deflate codes. Reuse the boundaries for later channels.
  let spans: Span[] | undefined
  return wanted.map((channel) => {
    let plane = new ZipPlane(
      source,
      span,
      channel * planeBytes,
      file,
      predicted,
      signal,
      channel === channels - 1,
    )
    let separate = false
    return {
      async read(row, count, output) {
        if (!spans) {
          try {
            return await plane.read(row, count, output)
          } catch (error) {
            if (!(error instanceof ZipError)) throw error
            const parts = await zipSpans(source, start, planeBytes, channels, signal)
            if (parts.length === 1) throw error
            spans = parts
          }
        }
        if (!separate) {
          const part = spans[channel]
          if (!part) throw invalidInput('Missing PSD channel')
          await plane.close()
          plane = new ZipPlane(source, part, 0, file, predicted, signal, true)
          separate = true
        }
        return plane.read(row, count, output)
      },
      close: () => plane.close(),
    }
  })
}

/** Open one channel of a layer. It has its own compression. */
export async function layerPlane(
  source: ImageSource,
  span: Span,
  shape: PlaneShape,
  big: boolean,
  { signal }: Readonly<AbortOptions> = {},
): Promise<Plane> {
  const { height } = shape
  const rowBytes = planeRowBytes(shape)
  const { offset, length } = span
  const short = () => invalidInput('A layer of this PSD has fewer pixels than its size needs')
  if (length < 2) throw short()
  const reader = new SourceReader(source, offset, Math.min(readAhead, length))
  const compression = uint16(await reader.read(2), 0)
  const start = offset + 2
  if (compression === 0) {
    if (length - 2 < rowBytes * height) throw short()
    return new RawPlane(source, start, rowBytes)
  }
  if (compression === 1) {
    const table = height * (big ? 4 : 2)
    if (length - 2 < table) throw short()
    const { lengths, total } = await packedLengths(reader, height, rowBytes, big, true)
    if (!lengths || length - 2 - table < total) throw short()
    return new PackedPlane(source, start + table, lengths, rowBytes)
  }
  if (compression !== 2 && compression !== 3) throw unknownCompression(compression)
  const packed = { offset: start, length: length - 2 }
  return new ZipPlane(source, packed, 0, shape, compression === 3, signal)
}
