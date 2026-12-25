import { arrays } from '../../../engine/tile.ts'
import type { SampleType, Tile } from '../../../engine/types.ts'
import type { ColorTable } from '../../sample-display.ts'
import { dicomTag } from './constants.ts'
import { type DicomElement, findDicomElement } from './elements.ts'

/** A lookup table of a file. Numbers outside it get its first or its last entry. */
export interface DicomLookupTable {
  /** The number that belongs to the first entry. */
  readonly first: number
  readonly entries: Uint16Array
  /** The largest number that an entry can hold. */
  readonly highest: number
}

const viewOf = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  new DataView(buffer, byteOffset, byteLength)

function words(data: Uint8Array) {
  const view = viewOf(data)
  return Uint16Array.from({ length: data.length >> 1 }, (_, i) => view.getUint16(2 * i, true))
}

/** The entries of a complete table, or nothing when its length is wrong. */
function entriesOf(data: Uint8Array, count: number, bits: number) {
  // An odd number of bytes has a padding byte.
  if (bits <= 8 && data.length === count + (count & 1))
    return Uint16Array.from(data).slice(0, count)
  return data.length === 2 * count ? words(data) : undefined
}

/**
 * Expand a segmented table (PS3.3 C.7.9.2). A segment lists entries, draws a line to its last entry,
 * or repeats earlier segments. Nothing is written past the length that the file states.
 */
function expanded(data: Uint8Array, count: number, bits: number): Uint16Array | undefined {
  const wide = bits > 8
  const source = wide ? words(data) : data
  const entries = new Uint16Array(count)
  let filled = 0

  /** Expand segments from `at` on. Gives false for a segment that the standard does not allow. */
  const expand = (at: number, segments: number, nested: boolean): boolean => {
    // A padding byte or word can follow the last segment.
    for (let done = 0; done < segments && at + 1 < source.length; done++) {
      const kind = source[at] ?? 0
      const length = source[at + 1] ?? 0
      at += 2
      if (kind === 2) {
        const low = wide ? source[at] : (source[at] ?? 0) | ((source[at + 1] ?? 0) << 8)
        const high = wide ? source[at + 1] : (source[at + 2] ?? 0) | ((source[at + 3] ?? 0) << 8)
        at += wide ? 2 : 4
        // The offset counts bytes. A repeated segment cannot repeat others.
        const offset = (high ?? 0) * 65536 + (low ?? 0)
        if (nested || !filled || !expand(wide ? offset / 2 : offset, length, true)) return false
        continue
      }
      // Every segment adds entries, so the count bounds the work.
      if (kind > 2 || !length || filled + length > count) return false
      if (kind === 0) {
        if (at + length > source.length) return false
        entries.set(source.subarray(at, at + length), filled)
        at += length
      } else {
        const end = source[at++]
        const start = entries[filled - 1]
        if (start === undefined || end === undefined) return false
        for (let i = 1; i <= length; i++)
          entries[filled + i - 1] = Math.round(start + ((end - start) * i) / length)
      }
      filled += length
    }
    return true
  }
  return expand(0, source.length, false) && filled === count ? entries : undefined
}

interface TableTags {
  readonly descriptor: number
  readonly data: number
  readonly segmented?: number
}

/** Read a table. Nothing when it is missing or damaged. `signed`: the numbers it takes can be below 0. */
export function dicomLookupTable(
  elements: readonly DicomElement[],
  { descriptor, data, segmented }: TableTags,
  signed: boolean,
): DicomLookupTable | undefined {
  const stated = findDicomElement(elements, descriptor)
  if (stated?.value?.length !== 6) return
  const view = viewOf(stated.value)
  // 65536 entries do not fit in the field, and 0 stands for them.
  const count = view.getUint16(0, true) || 65536
  const first = signed || stated.vr === 'SS' ? view.getInt16(2, true) : view.getUint16(2, true)
  const bits = view.getUint16(4, true)
  if (bits < 8 || bits > 16) return
  const plain = findDicomElement(elements, data)?.value
  const packed = segmented === undefined ? undefined : findDicomElement(elements, segmented)?.value
  const entries = plain?.length
    ? entriesOf(plain, count, bits)
    : packed && expanded(packed, count, bits)
  if (!entries) return
  const highest = 2 ** bits - 1
  // Some files state 8 bits and write 16.
  const wrong = bits === 8 && entries.some((entry) => entry > highest)
  return { first, entries, highest: wrong ? 65535 : highest }
}

const palettes = [
  [dicomTag.redPaletteDescriptor, dicomTag.redPaletteData, dicomTag.segmentedRedPaletteData],
  [dicomTag.greenPaletteDescriptor, dicomTag.greenPaletteData, dicomTag.segmentedGreenPaletteData],
  [dicomTag.bluePaletteDescriptor, dicomTag.bluePaletteData, dicomTag.segmentedBluePaletteData],
] as const

/** The colors that stored numbers stand for, as samples of a source. */
const samplesOf = (first: number, colors: Uint8Array) => (stored: SampleType) => ({
  type: 'uint8' as const,
  components: (['red', 'green', 'blue'] as const).map((kind) => ({ id: kind, kind, missing: [] })),
  // The numbers and their colors are in memory together.
  image: { scratch: arrays[stored].BYTES_PER_ELEMENT },
  convert({ data: numbers, ...place }: Tile): Tile {
    const data = new Uint8Array(3 * numbers.length)
    const last = colors.length / 3 - 1
    for (let i = 0, to = 0; i < numbers.length; i++, to += 3) {
      const from = 3 * Math.max(0, Math.min(last, Number(numbers[i]) - first))
      data[to] = colors[from] ?? 0
      data[to + 1] = colors[from + 1] ?? 0
      data[to + 2] = colors[from + 2] ?? 0
    }
    return { ...place, channels: 3, stride: 3 * place.stride, data }
  },
})

const meaning = {
  colors:
    'The file stores positions in a color table. These are the colors of the table. Set "stored" to true for the positions.',
  numbers:
    'These numbers are positions in the color table of the file. Set "kind" to "color" when you open it for the colors.',
}

/** The colors of a PALETTE COLOR image, or nothing when a table is missing or damaged. */
export function dicomColorTable(elements: readonly DicomElement[]): ColorTable | undefined {
  const tables = palettes.map(([descriptor, data, segmented]) =>
    dicomLookupTable(elements, { descriptor, data, segmented }, false),
  )
  const [red] = tables
  if (!red) return
  const { first, entries } = red
  const colors = new Uint8Array(3 * entries.length)
  // Some files state 16 bits and write 8. Real 16-bit colors have an entry above 255.
  const wide = tables.some((table) => table?.entries.some((entry) => entry > 255))
  for (const [channel, table] of tables.entries()) {
    if (table?.first !== first || table.entries.length !== entries.length) return
    for (let i = 0; i < entries.length; i++) {
      const entry = table.entries[i] ?? 0
      colors[3 * i + channel] = wide ? entry >> 8 : entry
    }
  }
  return { first, colors, samples: samplesOf(first, colors), meaning }
}
