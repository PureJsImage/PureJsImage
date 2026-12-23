import type { AbortOptions } from '../abort.ts'
import { hasStableSourceBuffers, type ImageSource, readExactly } from '../source.ts'

/** Rows of uncompressed samples are read together up to this size. */
const joinedBytes = 1_048_576

export interface RawRows {
  /** Position of the first wanted byte. */
  readonly offset: number
  /** Wanted bytes of one row. */
  readonly rowBytes: number
  /** Distance between the starts of two rows. */
  readonly step: number
  readonly rows: number
  /** Largest read. A single row can be larger. */
  readonly maxBytes: number
}

/**
 * Reads rows from top to bottom. Rows that touch each other are joined into large reads. A window
 * that is narrower than the plane still reads only its own bytes, row by row.
 */
export function rawRows(source: ImageSource, layout: RawRows, options: Readonly<AbortOptions>) {
  const { offset, rowBytes, step, rows } = layout
  const joined = step === rowBytes
  const most = Math.floor(Math.min(joinedBytes, layout.maxBytes) / rowBytes)
  let first = 0
  let count = 0
  let held: Uint8Array = new Uint8Array()
  return {
    joined,
    /** Bytes of `wanted` rows. Ask for one row when rows are not joined. */
    async read(row: number, wanted: number): Promise<Uint8Array> {
      if (row + wanted > first + count) {
        first = row
        count = joined ? Math.min(rows - row, Math.max(wanted, most)) : wanted
        held = await readExactly(source, offset + row * step, count * rowBytes, options)
        // Other sources may fill the same buffer again before the next rows are taken.
        if (count > wanted && !hasStableSourceBuffers(source)) held = held.slice()
      }
      const start = (row - first) * rowBytes
      return held.subarray(start, start + wanted * rowBytes)
    },
  }
}
