import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { Image } from '../image-core.ts'
import { selectJpegCredits } from '../jpeg-credits-hook.ts'

export type PhotoCredit = 'artist' | 'copyright'

const artist = 0x013b
const copyright = 0x8298
const fieldWidths = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4]

/** Keep only selected EXIF credits from a JPEG source. Other EXIF is always discarded. */
export const keepPhotoCredits = <Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  fields: readonly PhotoCredit[] = ['artist', 'copyright'],
): Image<Input, Output> => {
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > 2)
    throw invalidInput('Select artist, copyright or both')
  let mask = 0
  for (const field of fields) {
    const bit = field === 'artist' ? 1 : field === 'copyright' ? 2 : 0
    if (!bit) throw invalidInput('Unknown photo credit')
    if (mask & bit) throw invalidInput('Duplicate photo credit')
    mask |= bit
  }
  return image[selectJpegCredits](Object.freeze({ mask, read: selectCredits }))
}

interface Credit {
  readonly directory: number
  readonly entry: number
  readonly tag: number
  readonly offset: number
  readonly bytes: Uint8Array
}

const directoryEnd = (view: DataView, little: boolean, start: number): number => {
  if (start < 8 || start + 2 > view.byteLength) throw invalidInput('Invalid EXIF directory offset')
  const count = view.getUint16(start, little)
  const end = start + 2 + count * 12 + 4
  if (count > 4096 || end > view.byteLength) throw invalidInput('Invalid EXIF directory')
  return end
}

// A damaged credit offset can point into a different field, including a serial
// number in the Exif IFD. Inspect only the layout of the five standard EXIF
// directories (IFD0, thumbnail, Exif, GPS, interoperability), never their text.
const checkCreditRanges = (
  view: DataView,
  little: boolean,
  root: number,
  credits: readonly Credit[],
): void => {
  const check = (offset: number, size: number): void => {
    for (const credit of credits) {
      if (credit.offset < offset + size && offset < credit.offset + credit.bytes.length)
        throw invalidInput('EXIF credit overlaps another field')
    }
  }
  for (const credit of credits)
    for (const other of credits)
      if (
        credit !== other &&
        credit.offset < other.offset + other.bytes.length &&
        other.offset < credit.offset + credit.bytes.length
      )
        throw invalidInput('EXIF fields overlap')
  const directories = new Set([root])
  const link = (offset: number): void => {
    if (!offset) return
    if (directories.has(offset) || directories.size >= 5)
      throw invalidInput('Invalid EXIF directory link')
    directories.add(offset)
  }
  for (const start of directories) {
    const end = directoryEnd(view, little, start)
    for (const credit of credits)
      if (
        (start !== credit.directory || credit.bytes.length > 4) &&
        credit.offset < end &&
        start < credit.offset + credit.bytes.length
      )
        throw invalidInput('EXIF text overlaps a directory')
    link(view.getUint32(end - 4, little))
    let thumbnail = 0
    let length = 0
    for (let entry = start + 2; entry < end - 4; entry += 12) {
      const tag = view.getUint16(entry, little)
      if (credits.some((credit) => credit.directory === start && credit.entry === entry)) continue
      const type = view.getUint16(entry + 2, little)
      const count = view.getUint32(entry + 4, little)
      const value = view.getUint32(entry + 8, little)
      const size = count * (fieldWidths[type] ?? 0)
      if (size > 4) check(value, size)
      if (tag === 0x8769 || tag === 0x8825 || tag === 0xa005) {
        if ((type !== 4 && type !== 13) || count !== 1)
          throw invalidInput('Invalid EXIF directory link')
        link(value)
      }
      if (type !== 4 || count !== 1) continue
      if (tag === 0x0201) thumbnail = value
      if (tag === 0x0202) length = value
    }
    if (thumbnail && length) check(thumbnail, length)
  }
}

/** Only read selected ASCII tags. Check their offsets against the other directories first. */
function readFields(
  exif: Uint8Array,
  rootTags: readonly number[],
  timeTags: readonly number[] = [],
) {
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  if (view.byteLength < 8) throw invalidInput('Missing EXIF header')
  const little = view.getUint16(0) === 0x4949
  if ((!little && view.getUint16(0) !== 0x4d4d) || view.getUint16(2, little) !== 42)
    throw invalidInput('Invalid EXIF header')
  const directory = view.getUint32(4, little)
  const credits: Credit[] = []
  let time: number | undefined
  const read = (start: number, tags: readonly number[]) => {
    const end = directoryEnd(view, little, start)
    for (let entry = start + 2; entry < end - 4; entry += 12) {
      const tag = view.getUint16(entry, little)
      const size = view.getUint32(entry + 4, little)
      const type = view.getUint16(entry + 2, little)
      if (timeTags.length && start === directory && tag === 0x8769) {
        if (time !== undefined || size !== 1 || type !== 4) throw invalidInput('Invalid ExifIFD')
        time = view.getUint32(entry + 8, little)
      }
      if (!tags.includes(tag)) continue
      if (credits.some((credit) => credit.tag === tag)) throw invalidInput('Duplicate EXIF credit')
      if (type !== 2 || size === 0) throw invalidInput('Invalid EXIF credit type or size')
      const offset = size <= 4 ? entry + 8 : view.getUint32(entry + 8, little)
      if (
        offset < 8 ||
        offset + size > view.byteLength ||
        (size > 4 && offset < end && offset + size > start)
      )
        throw invalidInput('Invalid EXIF credit offset')
      const bytes = exif.subarray(offset, offset + size)
      if (bytes[size - 1] !== 0) throw invalidInput('Unterminated EXIF credit')
      credits.push({ directory: start, tag, entry, offset, bytes })
    }
  }
  read(directory, rootTags)
  if (time) read(time, timeTags)
  if (credits.length) checkCreditRanges(view, little, directory, credits)
  return credits
}

export function basicExif(exif: Uint8Array, damaged: () => void) {
  const root = [0x10f, 0x110, artist, copyright]
  const time = [0x9003, 0x9011, 0x9291]
  try {
    return readFields(exif, root, time)
  } catch {
    damaged()
    // Each retry still checks all other fields, including the ones being omitted.
    const safe: Credit[] = []
    for (const tag of [...root, ...time]) {
      try {
        safe.push(...(root.includes(tag) ? readFields(exif, [tag]) : readFields(exif, [], [tag])))
      } catch {
        // Omit this field if its directory or its byte range cannot be trusted.
      }
    }
    return safe
  }
}

const selectCredits = (exif: Uint8Array, mask: number): Uint8Array | undefined => {
  const credits = readFields(
    exif,
    [artist, copyright].filter((tag) => mask & (tag === artist ? 1 : 2)),
  )
  if (!credits.length) return undefined
  for (const { bytes, tag } of credits) {
    let strings = 0
    for (const byte of bytes) {
      if (byte === 0) strings++
      else if (byte < 32 || byte > 126)
        throw unsupportedOperation('EXIF credits require printable ASCII')
    }
    if (strings > (tag === copyright ? 2 : 1)) throw invalidInput('Unexpected EXIF credit data')
  }

  // Build a fresh little-endian TIFF with zeroed padding and no next directory.
  credits.sort((a, b) => a.tag - b.tag)
  const values = 8 + 2 + credits.length * 12 + 4
  let size = values
  for (const { bytes } of credits) if (bytes.length > 4) size += (size % 2) + bytes.length
  if (size > 65535 - 2 - 6) throw limitExceeded('EXIF credits exceed one JPEG APP1 segment')
  const result = new Uint8Array(size)
  const output = new DataView(result.buffer)
  result.set([0x49, 0x49, 42, 0, 8, 0, 0, 0])
  output.setUint16(8, credits.length, true)
  let entry = 10
  let offset = values
  for (const { tag, bytes } of credits) {
    output.setUint16(entry, tag, true)
    output.setUint16(entry + 2, 2, true)
    output.setUint32(entry + 4, bytes.length, true)
    if (bytes.length <= 4) result.set(bytes, entry + 8)
    else {
      offset += offset % 2
      output.setUint32(entry + 8, offset, true)
      result.set(bytes, offset)
      offset += bytes.length
    }
    entry += 12
  }
  return result
}
