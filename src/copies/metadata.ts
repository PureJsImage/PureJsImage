import { summarizeJpegXlExif } from '../codecs/jpegxl-exif.ts'

// Estimate the standard JPEG quality from the first luminance steps.
// At low quality many steps saturate, so use the low frequencies alone.
function estimate(table: Uint8Array) {
  const base = [16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40]
  let error = Infinity,
    quality = 0
  for (let q = 1; q <= 100; q++) {
    const scale = q < 50 ? Math.floor(5000 / q) : 200 - 2 * q
    let sum = 0
    for (let i = 0; i < base.length; i++) {
      const step = Math.min(255, Math.max(1, Math.round((Number(base[i]) * scale) / 100)))
      sum += Math.abs(step - Number(table[i]))
    }
    if (sum < error) {
      error = sum
      quality = q
    }
  }
  return error <= 16 ? quality : undefined
}

export function metadata(bytes: Uint8Array) {
  let jpegQuality: number | undefined, exifDate: string | undefined
  function date(tiff: Uint8Array) {
    try {
      const t = summarizeJpegXlExif(tiff).timestamps
      return t?.original ?? t?.digitized ?? t?.modified
    } catch {
      return
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 4 <= bytes.length && bytes[i] === 255) {
      while (bytes[i] === 255) i++
      if (i + 3 > bytes.length) break
      const marker = bytes[i++]
      if (marker === 0xda || marker === 0xd9) break
      const length = Number(bytes[i]) * 256 + Number(bytes[i + 1])
      if (length < 2 || i + length > bytes.length) break
      const data = bytes.subarray(i + 2, i + length)
      if (marker === 0xdb && data.length >= 65 && data[0] === 0)
        jpegQuality = estimate(data.subarray(1, 65))
      if (
        marker === 0xe1 &&
        data[0] === 69 &&
        data[1] === 120 &&
        data[2] === 105 &&
        data[3] === 102 &&
        data[4] === 0 &&
        data[5] === 0
      )
        exifDate = date(data.subarray(6))
      i += length
    }
  } else if (bytes[0] === 73 || bytes[0] === 77) exifDate = date(bytes)
  return { ...(jpegQuality ? { jpegQuality } : {}), ...(exifDate ? { exifDate } : {}) }
}
