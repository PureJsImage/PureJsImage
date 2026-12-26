import { linearToSrgb } from '../../../src/codecs/icc.ts'
import type { PixelColorSemantics } from '../../../src/color.ts'
import type { PixelBlock, PixelFormat } from '../../../src/pixel.ts'
import type { JpegXlWorkbenchPreviewPlan } from './jpegxl-workbench-types.ts'

export type JpegXlWorkbenchPreviewMode = 'srgb' | 'linear'

export const jpegXlWorkbenchPreviewMode = (
  semantics: PixelColorSemantics | undefined,
): JpegXlWorkbenchPreviewMode => {
  if (
    !semantics ||
    (semantics.family !== 'gray' && semantics.family !== 'rgb') ||
    semantics.primaries !== 'srgb' ||
    semantics.matrix !== 'identity' ||
    semantics.range !== 'full' ||
    (semantics.alpha !== 'none' && semantics.alpha !== 'straight') ||
    (semantics.transfer.kind !== 'srgb' && semantics.transfer.kind !== 'linear')
  ) {
    throw new Error('Workbench preview does not support the decoded color semantics')
  }
  return semantics.transfer.kind
}

export const linearJpegXlWorkbenchPreviewByte = (value: number): number =>
  Math.max(0, Math.min(255, Math.round(linearToSrgb(Math.max(0, Math.min(1, value))) * 255)))

const isJpegXlWorkbenchPreviewPixelFormat = (
  format: PixelFormat,
): format is 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16' | 'rgbf32' | 'rgbaf32' =>
  format === 'gray8' ||
  format === 'gray16' ||
  format === 'rgb8' ||
  format === 'rgb16' ||
  format === 'rgba8' ||
  format === 'rgba16' ||
  format === 'rgbf32' ||
  format === 'rgbaf32'

interface EffectiveDisplayRange {
  readonly black: number
  readonly inverseWidth: number
}

type JpegXlWorkbenchPreviewRanges = readonly [
  EffectiveDisplayRange,
  EffectiveDisplayRange,
  EffectiveDisplayRange,
  EffectiveDisplayRange,
]

const channelCount = (format: PixelBlock['format']): 1 | 3 | 4 =>
  format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3

const jpegXlWorkbenchPreviewRanges = (block: PixelBlock): JpegXlWorkbenchPreviewRanges => {
  if (!isJpegXlWorkbenchPreviewPixelFormat(block.format)) {
    throw new Error(`Workbench preview does not support ${block.format}`)
  }
  const channels = channelCount(block.format)
  const storageWhite = block.format.endsWith('f32') ? 1 : block.format.endsWith('16') ? 65_535 : 255
  const fallback = Object.freeze({ black: 0, inverseWidth: 1 / storageWhite })
  if (block.displayRanges !== undefined) {
    if (
      block.displayRanges.length !== channels ||
      block.displayRanges.some(
        ({ black, white }) => !Number.isFinite(black) || !Number.isFinite(white) || white <= black,
      )
    ) {
      throw new Error('Workbench preview display ranges are invalid')
    }
  }
  const range = (channel: number): EffectiveDisplayRange => {
    const selected = block.displayRanges?.[channels === 1 ? 0 : channel]
    return selected === undefined
      ? fallback
      : Object.freeze({
          black: selected.black,
          inverseWidth: 1 / (selected.white - selected.black),
        })
  }
  return Object.freeze([range(0), range(1), range(2), range(3)])
}

interface PreviewTable {
  readonly size: number
  readonly mode: JpegXlWorkbenchPreviewMode
  readonly black: number
  readonly inverseWidth: number
  readonly bytes: Uint8ClampedArray
}

const previewByte = (
  value: number,
  range: EffectiveDisplayRange,
  mode: JpegXlWorkbenchPreviewMode,
): number => {
  const normalized = Math.max(0, Math.min(1, (value - range.black) * range.inverseWidth))
  return mode === 'linear'
    ? linearJpegXlWorkbenchPreviewByte(normalized)
    : Math.round(normalized * 255)
}

export interface JpegXlWorkbenchPreviewWriter {
  readonly rgba: Uint8ClampedArray<ArrayBuffer>
  /** Write the preview pixels whose source sample lies in this decoder block. */
  readonly write: (block: PixelBlock) => void
}

/** For each preview position, the source position under its center. */
const sourcePositions = (count: number, sourceCount: number): Int32Array => {
  const positions = new Int32Array(count)
  for (let index = 0; index < count; index += 1) {
    positions[index] = Math.min(sourceCount - 1, Math.floor(((index + 0.5) * sourceCount) / count))
  }
  return positions
}

/** The first position at or after `source`. Positions never decrease. */
const firstPosition = (positions: Int32Array, source: number): number => {
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((positions[middle] ?? 0) < source) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * Convert decoder blocks to preview pixels. A photo of 12 MP has more than 4 million preview
 * pixels, so integer samples use one lookup table per channel and each format has its own loop.
 */
export const createJpegXlWorkbenchPreviewWriter = (
  plan: JpegXlWorkbenchPreviewPlan,
  mode: JpegXlWorkbenchPreviewMode,
): JpegXlWorkbenchPreviewWriter => {
  const rgba = new Uint8ClampedArray(plan.width * plan.height * 4)
  const columns = sourcePositions(plan.width, plan.logicalWidth)
  const rows = sourcePositions(plan.height, plan.logicalHeight)
  const opaque = new Uint8ClampedArray(65_536).fill(255)
  let tables: readonly PreviewTable[] = []

  // The blocks of one picture share their display ranges, so a table is made once.
  const table = (
    size: number,
    range: EffectiveDisplayRange,
    tableMode: JpegXlWorkbenchPreviewMode,
  ): Uint8ClampedArray => {
    for (const known of tables) {
      if (
        known.size === size &&
        known.mode === tableMode &&
        known.black === range.black &&
        known.inverseWidth === range.inverseWidth
      )
        return known.bytes
    }
    const bytes = new Uint8ClampedArray(size)
    for (let value = 0; value < size; value += 1)
      bytes[value] = previewByte(value, range, tableMode)
    tables = [...tables.slice(-3), { ...range, size, mode: tableMode, bytes }]
    return bytes
  }

  const write = (block: PixelBlock): void => {
    const ranges = jpegXlWorkbenchPreviewRanges(block)
    const { data, stride, format, x: blockX, y: blockY } = block
    const left = firstPosition(columns, blockX)
    const right = firstPosition(columns, blockX + block.width)
    const top = firstPosition(rows, blockY)
    const bottom = firstPosition(rows, blockY + block.height)
    const channels = channelCount(format)
    const green = channels === 1 ? 0 : 1
    const blue = channels === 1 ? 0 : 2

    if (format.endsWith('f32')) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      for (let y = top; y < bottom; y += 1) {
        const row = ((rows[y] ?? 0) - blockY) * stride
        let target = (y * plan.width + left) * 4
        for (let x = left; x < right; x += 1) {
          const at = row + ((columns[x] ?? 0) - blockX) * channels * 4
          rgba[target] = previewByte(view.getFloat32(at), ranges[0], mode)
          rgba[target + 1] = previewByte(view.getFloat32(at + 4), ranges[1], mode)
          rgba[target + 2] = previewByte(view.getFloat32(at + 8), ranges[2], mode)
          rgba[target + 3] =
            channels === 4 ? previewByte(view.getFloat32(at + 12), ranges[3], 'srgb') : 255
          target += 4
        }
      }
      return
    }

    const size = format.endsWith('16') ? 65_536 : 256
    const reds = table(size, ranges[0], mode)
    const greens = table(size, ranges[1], mode)
    const blues = table(size, ranges[2], mode)
    // Without an alpha channel, look the first sample up in a table that holds only 255.
    const alphas = channels === 4 ? table(size, ranges[3], 'srgb') : opaque
    const alpha = channels === 4 ? 3 : 0

    if (size === 256) {
      for (let y = top; y < bottom; y += 1) {
        const row = ((rows[y] ?? 0) - blockY) * stride
        let target = (y * plan.width + left) * 4
        for (let x = left; x < right; x += 1) {
          const at = row + ((columns[x] ?? 0) - blockX) * channels
          rgba[target] = reds[data[at] ?? 0] ?? 0
          rgba[target + 1] = greens[data[at + green] ?? 0] ?? 0
          rgba[target + 2] = blues[data[at + blue] ?? 0] ?? 0
          rgba[target + 3] = alphas[data[at + alpha] ?? 0] ?? 0
          target += 4
        }
      }
      return
    }
    for (let y = top; y < bottom; y += 1) {
      const row = ((rows[y] ?? 0) - blockY) * stride
      let target = (y * plan.width + left) * 4
      for (let x = left; x < right; x += 1) {
        const at = row + ((columns[x] ?? 0) - blockX) * channels * 2
        const g = at + green * 2
        const b = at + blue * 2
        const a = at + alpha * 2
        rgba[target] = reds[((data[at] ?? 0) << 8) | (data[at + 1] ?? 0)] ?? 0
        rgba[target + 1] = greens[((data[g] ?? 0) << 8) | (data[g + 1] ?? 0)] ?? 0
        rgba[target + 2] = blues[((data[b] ?? 0) << 8) | (data[b + 1] ?? 0)] ?? 0
        rgba[target + 3] = alphas[((data[a] ?? 0) << 8) | (data[a + 1] ?? 0)] ?? 0
        target += 4
      }
    }
  }
  return Object.freeze({ rgba, write })
}
