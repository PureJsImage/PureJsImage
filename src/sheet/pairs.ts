import { throwIfAborted } from '../abort.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { Matrix } from '../locate/fit.ts'
import { arrange, lengthOf, needed } from './arrange.ts'
import { drawSheet } from './draw.ts'
import { pngOf, sheetPng } from './png.ts'
import { readPatch, type Source } from './read.ts'
import type { Patch, Place, Row, Size } from './types.ts'

/** A picture that shows places next to each other. */
export interface SheetPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png'
  readonly width: number
  readonly height: number
}

/** One place of the first picture in another one. */
export interface Pair {
  readonly title?: string
  readonly label: string
  readonly source: Source
  readonly size: Size
  /** From the first picture to this one. Without it, the two are only shown side by side. */
  readonly matrix: Matrix | undefined
  /** A place that was not accepted. */
  readonly rejected?: boolean
}

/** Fit a whole picture into the frame of another one. */
function sideBySide(first: Size, second: Size): Matrix {
  const scale = Math.max(second.width / first.width, second.height / first.height)
  return {
    ...{ a: scale, b: 0, c: 0, d: scale },
    tx: (second.width - first.width * scale) / 2,
    ty: (second.height - first.height * scale) / 2,
  }
}

/** Draw the whole first picture, the same place in each other one, and the difference. */
export async function pairSheet(
  first: Source,
  size: Size,
  pairs: readonly Pair[],
  header: readonly string[],
  platform: FormatPlatform,
): Promise<SheetPicture> {
  const places = pairs.map(({ title, label, matrix, rejected, size: other }): Place => {
    const box = { x: 0, y: 0, ...size }
    const used = matrix ?? sideBySide(size, other)
    return {
      ...(title ? { title } : {}),
      ...(rejected ? { rejected } : {}),
      ...(matrix ? {} : { apart: true }),
      ...{ label, box, matrix: used, framed: false },
      finest: Math.max(1, lengthOf(used, box)),
    }
  })
  // Fail before anything is read when there is no encoder.
  const png = await pngOf(platform)
  const arrangement = arrange(places, header, () => size)
  const { rows } = arrangement
  const own = rows.flatMap((row) => needed(row, 0, size) ?? [])
  const area = { x: 0, y: 0, ...size }
  // Every row shows the same picture, so it is read once, for the largest of them.
  const step = Math.min(...own.map(({ step }) => step))
  const patch = await readPatch(first, size, { area, step }, platform)
  const others: (Patch | undefined)[] = []
  const drawn: Row[] = []
  for (const [i, row] of rows.entries()) {
    const pair = pairs[i]
    const part = pair && needed(row, 1, pair.size)
    try {
      others.push(part && (await readPatch(pair.source, pair.size, part, platform)))
      drawn.push(row)
    } catch (error) {
      // One file that cannot be read alone must not hide the other places.
      throwIfAborted(first.options.signal)
      if (pairs.length === 1) throw error
      others.push(undefined)
      drawn.push({ ...row, label: `${row.label}  cannot be read again`, apart: true })
    }
  }
  const canvas = drawSheet({ ...arrangement, rows: drawn }, (row, picture) =>
    picture ? others[row] : patch,
  )
  const { width, height } = canvas
  return { bytes: await sheetPng(canvas, png, platform), mimeType: 'image/png', width, height }
}
