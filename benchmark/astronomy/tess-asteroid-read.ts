// Reads a TESS moving target cutout with the public imports, as an application does.
// The benchmark, the offline test and the browser test share this file.
import { createCelestialWcs } from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'

export const tessFields = [
  'TIME',
  'TIMECORR',
  'TGT_RA',
  'TGT_DEC',
  'QUALITY',
  'TGT_X',
  'TGT_Y',
  'FLUX',
  'FLUX_ERR',
] as const
export type TessField = (typeof tessFields)[number]

/** Zero-based detector pixels of the asteroid, and the lower corner of each 15 x 15 crop. */
export interface TessPositions {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly cornerX: ArrayLike<number>
  readonly cornerY: ArrayLike<number>
}

export interface TessRows extends TessPositions {
  readonly rows: number
  readonly sourceBytesRead: number
}

const batchRows = 128
const cropSamples = 15 * 15
const canonicalNan = 0x7ff8_0000_0000_0000n

const numeric = (value: unknown): number => {
  if (value === null) return Number.NaN
  if (typeof value !== 'number') throw new Error(`Expected a number, found ${typeof value}`)
  return value
}

/**
 * Gives each batch of each field to `write` as little-endian float64 numbers with one form of NaN.
 * The bytes are only valid during the call.
 */
export const readTessRows = async (
  input: Parameters<typeof openFits>[0],
  write: (field: TessField, samples: Uint8Array<ArrayBuffer>) => void,
): Promise<TessRows> => {
  const file = await openFits(input)
  const image = file.hdus[2]
  if (!image) throw new Error('The file has no HDU 2')
  const wcs = createCelestialWcs(image)
  const table = await file.openTable(1)
  const rows = table.rowCount
  const [x, y, cornerX, cornerY] = Array.from({ length: 4 }, () => new Float64Array(rows))
  if (!x || !y || !cornerX || !cornerY) throw new Error('Missing position arrays')
  const batch = new DataView(new ArrayBuffer(batchRows * cropSamples * 8))
  for (let start = 0; start < rows; start += batchRows) {
    const count = Math.min(batchRows, rows - start)
    const cells = await table.readRows({ start, count, columns: tessFields })
    for (const [index, field] of tessFields.entries()) {
      const samples = field === 'FLUX' || field === 'FLUX_ERR' ? cropSamples : 1
      let offset = 0
      for (const row of cells) {
        const cell = row[index]
        const values = samples === 1 ? [cell] : cell
        if (!Array.isArray(values) || values.length !== samples)
          throw new Error(`${field} does not hold ${samples} numbers in each row`)
        for (const value of values) {
          const number = numeric(value)
          if (Number.isNaN(number)) batch.setBigUint64(offset, canonicalNan, true)
          else batch.setFloat64(offset, number, true)
          offset += 8
        }
      }
      write(field, new Uint8Array(batch.buffer, 0, offset))
    }
    for (const [index, row] of cells.entries()) {
      const [, , ra, dec, , offsetX, offsetY] = row
      const pixel = wcs.skyToPixel(numeric(ra), numeric(dec))
      x[start + index] = pixel.x
      y[start + index] = pixel.y
      cornerX[start + index] = Math.round(pixel.x - numeric(offsetX))
      cornerY[start + index] = Math.round(pixel.y - numeric(offsetY))
    }
  }
  return { rows, sourceBytesRead: file.sourceBytesRead, x, y, cornerX, cornerY }
}

/** The largest distance in pixels, and the number of crops whose corner differs. */
export const comparePositions = (actual: TessPositions, expected: TessPositions) => {
  const rows = expected.x.length
  for (const list of [actual.x, actual.y, actual.cornerX, actual.cornerY, expected.y])
    if (list.length !== rows) throw new Error('The two sides have a different number of rows')
  let maxPixels = 0
  let otherCorners = 0
  for (let i = 0; i < rows; i++) {
    const distance = Math.hypot(
      (actual.x[i] ?? Number.NaN) - (expected.x[i] ?? Number.NaN),
      (actual.y[i] ?? Number.NaN) - (expected.y[i] ?? Number.NaN),
    )
    maxPixels = Math.max(maxPixels, Number.isNaN(distance) ? Number.POSITIVE_INFINITY : distance)
    if (actual.cornerX[i] !== expected.cornerX[i] || actual.cornerY[i] !== expected.cornerY[i])
      otherCorners++
  }
  return { maxPixels, otherCorners }
}
