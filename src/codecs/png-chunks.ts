import { invalidInput, limitExceeded, truncatedInput } from '../errors.ts'
import { type ImageSource, readExactly, stableSourceBuffers } from '../source.ts'
import { updateCrc32 } from './crc32.ts'
import { ascii, uint32BigEndian } from './helpers.ts'

export const sourceReadSize = 65_536

export interface PngChunk {
  readonly type: string
  readonly typeBytes: Uint8Array
  readonly dataOffset: number
  readonly length: number
  /** Offset of the next chunk. */
  readonly end: number
}

/**
 * IDAT or fdAT chunks of one image. Only the start is kept, so a file with many chunks needs no
 * index. The decoder reads each chunk header together with the data around it.
 */
export interface ImageDataRun {
  readonly type: 'IDAT' | 'fdAT'
  readonly offset: number
  /** The chunks after this image data have not been checked yet. */
  readonly checkTrailing: boolean
}

const smallFileChunks = 10_000
const bytesPerDataChunk = 256

/**
 * Bounds the time a file can cost through chunk headers alone. A file may use one image data
 * chunk for each row and for every 256 bytes. Encoders write 4 KiB or more into each chunk, or
 * flush once per row, so the size of an image does not matter.
 */
export class PngChunkBudget {
  readonly #rows: number
  #dataChunks = 0
  #dataBytes = 0
  #otherChunks = 0

  constructor(rows: number) {
    this.#rows = rows
  }

  addData(length: number): void {
    this.#dataChunks += 1
    this.#dataBytes += length
    if (
      this.#dataChunks >
      smallFileChunks + this.#rows + Math.floor(this.#dataBytes / bytesPerDataChunk)
    )
      throw limitExceeded(
        `PNG image data is split into too many small chunks. The limit is 10,000 plus one per row and one per ${bytesPerDataChunk} bytes of image data. Save the PNG with larger chunks.`,
      )
  }

  addOther(): void {
    this.#otherChunks += 1
    if (this.#otherChunks > smallFileChunks)
      throw invalidInput(
        'PNG contains too many chunks besides its image data. The limit is 10,000.',
      )
  }
}

const validChunkType = (type: Uint8Array): boolean => {
  if (type.byteLength !== 4) return false
  for (const byte of type) {
    if (!((byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122))) return false
  }
  return ((type[2] ?? 0) & 0x20) === 0
}

const checkedChunkEnd = (offset: number, length: number, size: number, type: string): number => {
  const end = offset + length + 12
  if (!Number.isSafeInteger(end) || end > size)
    throw truncatedInput(`PNG ${type} chunk is truncated`)
  return end
}

export const readChunkHeader = async (source: ImageSource, offset: number): Promise<PngChunk> => {
  const header = await readExactly(source, offset, 8)
  const length = uint32BigEndian(header, 0)
  const type = ascii(header, 4, 4)
  // A Buffer's slice() would still share the source's memory.
  const typeBytes = Uint8Array.from(header.subarray(4, 8))
  if (!validChunkType(typeBytes)) throw invalidInput(`PNG chunk type ${type} is invalid`)
  const end = checkedChunkEnd(offset, length, source.size, type)
  return { type, typeBytes, dataOffset: offset + 8, length, end }
}

/** Returns false for damaged metadata, which the caller skips. Other damaged chunks throw. */
export const validateChunkCrc = async (
  source: ImageSource,
  { type, typeBytes, dataOffset, length }: PngChunk,
): Promise<boolean> => {
  let crc = updateCrc32(0xffffffff, typeBytes)
  let position = 0
  while (position < length) {
    const data = await readExactly(
      source,
      dataOffset + position,
      Math.min(sourceReadSize, length - position),
    )
    crc = updateCrc32(crc, data)
    position += data.byteLength
  }
  const expected = uint32BigEndian(await readExactly(source, dataOffset + length, 4), 0)
  if ((crc ^ 0xffffffff) >>> 0 === expected) return true
  // Transparency and frame data are optional chunks too, but damage in them changes the image.
  if ((typeBytes[0] ?? 0) & 0x20 && type !== 'tRNS' && type !== 'fdAT') return false
  throw invalidInput(`PNG ${type} checksum does not match its data`)
}

export const checkUnknownChunk = ({ type, typeBytes }: PngChunk): void => {
  if (((typeBytes[0] ?? 0) & 0x20) === 0)
    throw invalidInput(`PNG contains unsupported critical chunk ${type}`)
}

const beforeImageData: ReadonlySet<string> = new Set([
  'PLTE',
  'acTL',
  'cHRM',
  'cICP',
  'gAMA',
  'iCCP',
  'sRGB',
  'tRNS',
])

// A still PNG is not searched past its first IDAT when it opens. Its last chunks are checked
// here, after the image data in front of them has been read.
const checkTrailingChunks = async (
  source: ImageSource,
  start: number,
  budget: PngChunkBudget,
  hasExif: boolean,
): Promise<void> => {
  let foundExif = hasExif
  for (let offset = start; offset + 12 <= source.size; ) {
    const chunk = await readChunkHeader(source, offset)
    const { type } = chunk
    if (type === 'IDAT') throw invalidInput('PNG IDAT chunks must be consecutive')
    if (type === 'fcTL' || type === 'fdAT') throw invalidInput(`PNG ${type} chunk is invalid`)
    if (beforeImageData.has(type)) throw invalidInput(`PNG ${type} must precede the image data`)
    budget.addOther()
    const intact = await validateChunkCrc(source, chunk)
    if (type === 'IEND') {
      if (chunk.length !== 0) throw invalidInput('PNG IEND chunk is invalid')
      return
    }
    if (intact && type === 'eXIf') {
      if (foundExif) throw invalidInput('PNG contains multiple eXIf chunks')
      foundExif = true
    } else checkUnknownChunk(chunk)
    offset = chunk.end
  }
  throw truncatedInput('PNG is missing its IEND chunk')
}

// The same grid as BufferedSource. Its first cached block is reused, and later windows pass
// through it without a second copy.
const windowBytes = 262_144

/** Read one run of image data in file order. Every byte is read once, in windows of 256 KiB. */
export const readImageData = async function* (
  source: ImageSource,
  run: ImageDataRun,
  { height, exif }: { readonly height: number; readonly exif: Uint8Array | undefined },
  reuseOutput: boolean,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const stable = stableSourceBuffers in source && source[stableSourceBuffers] === true
  const typeCode = run.type === 'IDAT' ? 0x49444154 : 0x66644154
  // An fdAT chunk starts with a sequence number, which the CRC covers.
  const headerBytes = run.type === 'IDAT' ? 8 : 12
  const budget = new PngChunkBudget(height)
  let snapshot: Uint8Array | undefined
  let window: Uint8Array = new Uint8Array()
  let at = 0
  let offset = run.offset

  // Move the window to `position`. It ends on the grid and holds at least `length` bytes.
  const load = async (position: number, length: number): Promise<void> => {
    const end = Math.ceil((position + length) / windowBytes) * windowBytes
    const data = await readExactly(source, position, Math.min(source.size, end) - position)
    if (stable) window = data
    else {
      // A concurrent read, or the caller, can change these bytes while the window is in use.
      snapshot ??= new Uint8Array(Math.min(source.size, windowBytes + 12))
      snapshot.set(data)
      window = snapshot.subarray(0, data.byteLength)
    }
    at = 0
  }

  let output = new Uint8Array(sourceReadSize)
  let filled = 0
  while (true) {
    if (offset + 12 > source.size) break
    if (at + headerBytes > window.length) await load(offset, headerBytes)
    if (uint32BigEndian(window, at + 4) !== typeCode) {
      // Other chunks may stand between the data of an animation frame. They are already checked.
      if (run.type === 'IDAT') break
      const { type, end } = await readChunkHeader(source, offset)
      if (type === 'fcTL' || type === 'IEND') break
      at += end - offset
      offset = end
      continue
    }
    const length = uint32BigEndian(window, at)
    const end = checkedChunkEnd(offset, length, source.size, run.type)
    if (length < headerBytes - 8) throw invalidInput('PNG fdAT chunk is invalid')
    budget.addData(length + 8 - headerBytes)
    let crc = updateCrc32(0xffffffff, window.subarray(at + 4, at + headerBytes))
    at += headerBytes
    offset += headerBytes
    while (offset < end - 4) {
      if (at >= window.length) await load(offset, 1)
      const amount = Math.min(end - 4 - offset, window.length - at, output.length - filled)
      const data = window.subarray(at, at + amount)
      crc = updateCrc32(crc, data)
      output.set(data, filled)
      filled += amount
      at += amount
      offset += amount
      if (filled === output.length) {
        yield output
        // The web stream can retain its input after its write promise resolves.
        if (!reuseOutput) output = new Uint8Array(sourceReadSize)
        filled = 0
      }
    }
    if (at + 4 > window.length) await load(offset, 4)
    if ((crc ^ 0xffffffff) >>> 0 !== uint32BigEndian(window, at))
      throw invalidInput(
        run.type === 'IDAT'
          ? 'PNG IDAT checksum does not match its data'
          : 'APNG fdAT checksum does not match its data',
      )
    at += 4
    offset = end
  }
  if (filled > 0) yield output.subarray(0, filled)
  if (!run.checkTrailing) return
  // The window usually holds the last chunks too.
  const windowStart = offset - at
  const last = window
  const rest: ImageSource = {
    size: source.size,
    async read(position, length) {
      const start = position - windowStart
      return start >= 0 && start + length <= last.length
        ? last.subarray(start, start + length)
        : source.read(position, length)
    },
  }
  await checkTrailingChunks(rest, offset, budget, exif !== undefined)
}
