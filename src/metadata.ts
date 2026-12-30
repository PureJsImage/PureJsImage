import { rejectInput } from './errors.ts'

const read16 = (data: Uint8Array, offset: number, littleEndian: boolean): number | undefined => {
  const first = data[offset]
  const second = data[offset + 1]
  if (first === undefined || second === undefined) return undefined
  return littleEndian ? first + second * 256 : first * 256 + second
}

const read32 = (data: Uint8Array, offset: number, littleEndian: boolean): number | undefined => {
  const first = read16(data, offset, littleEndian)
  const second = read16(data, offset + 2, littleEndian)
  if (first === undefined || second === undefined) return undefined
  return littleEndian ? first + second * 65_536 : first * 65_536 + second
}

export const exifOrientation = (
  exif: Uint8Array,
  requireCompleteDirectory = false,
): number | undefined => {
  const littleEndian = exif[0] === 0x49 && exif[1] === 0x49
  const bigEndian = exif[0] === 0x4d && exif[1] === 0x4d
  if (!littleEndian && !bigEndian) return undefined
  if (read16(exif, 2, littleEndian) !== 42) return undefined
  const relativeIfd = read32(exif, 4, littleEndian)
  if (relativeIfd === undefined || relativeIfd + 2 > exif.byteLength) return undefined
  const entries = read16(exif, relativeIfd, littleEndian)
  if (entries === undefined || entries > 4_096) return undefined
  // JPEG probes require the entire directory, including its next-IFD pointer,
  // and reject malformed duplicate orientation fields.
  if (requireCompleteDirectory && relativeIfd + 2 + entries * 12 + 4 > exif.byteLength)
    return undefined
  let orientation: number | undefined
  for (let index = 0; index < entries; index += 1) {
    const entry = relativeIfd + 2 + index * 12
    if (entry + 12 > exif.byteLength) return undefined
    if (read16(exif, entry, littleEndian) !== 0x0112) continue
    if (
      read16(exif, entry + 2, littleEndian) !== 3 ||
      read32(exif, entry + 4, littleEndian) !== 1
    ) {
      if (requireCompleteDirectory) return undefined
      continue
    }
    const value = read16(exif, entry + 8, littleEndian)
    if (value === undefined || value < 1 || value > 8) return undefined
    if (!requireCompleteDirectory) return value
    orientation ??= value
  }
  return orientation
}

export const normalizeExifOrientation = (
  exif: Uint8Array,
  output: Uint8Array = new Uint8Array(exif.byteLength),
): Uint8Array => {
  if (output.byteLength !== exif.byteLength) rejectInput('EXIF scratch length must match input')
  output.set(exif)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const order = output.length >= 2 ? view.getUint16(0) : 0
  if (order !== 0x4949 && order !== 0x4d4d) rejectInput('Preserved EXIF byte order is invalid')
  const little = order === 0x4949
  if (output.length < 4 || view.getUint16(2, little) !== 42)
    rejectInput('Preserved EXIF TIFF header is invalid')
  const ifd = output.length >= 8 ? view.getUint32(4, little) : output.length
  if (ifd + 2 > output.length) rejectInput('Preserved EXIF IFD is out of bounds')
  const entries = view.getUint16(ifd, little)
  if (entries > 4096) rejectInput('Preserved EXIF IFD entry count is invalid')
  for (let index = 0; index < entries; index++) {
    const entry = ifd + 2 + index * 12
    if (entry + 12 > output.length) rejectInput('Preserved EXIF IFD is truncated')
    if (
      view.getUint16(entry, little) !== 0x0112 ||
      view.getUint16(entry + 2, little) !== 3 ||
      view.getUint32(entry + 4, little) !== 1
    )
      continue
    view.setUint16(entry + 8, 1, little)
    return output
  }
  return output
}

export const iccColorSpace = (profile: Uint8Array): 'gray' | 'rgb' | 'other' => {
  if (profile.byteLength < 20) rejectInput('Preserved ICC profile is truncated')
  const signature = String.fromCharCode(
    profile[16] ?? 0,
    profile[17] ?? 0,
    profile[18] ?? 0,
    profile[19] ?? 0,
  )
  if (signature === 'GRAY') return 'gray'
  if (signature === 'RGB ') return 'rgb'
  return 'other'
}
