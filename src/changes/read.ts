import { sourceFacts } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import { pictureAt } from '../inspect/pictures.ts'
import { previewImage } from '../inspect/preview.ts'
import { type SelectionOptions, selectedDataset, selectPlane } from '../inspect/selection.ts'
import { readPixels } from '../pipeline.ts'
import { orderedPixelBlocks, pixelStorage } from '../pixel.ts'
import type { View } from './pair.ts'
import { type Planes, Shrinker } from './planes.ts'

/** A picture of an open file. It is decoded each time it is read. */
export interface Picture extends View {
  readonly format: string
  /** Images in the file. Only the chosen one is read. */
  readonly frames: number
}

/** The usual row with transparent pixels, on white or black paper. True when some are transparent. */
function paintBytes(row: Uint8Array, out: Uint8Array, ground: number) {
  let least = 255
  for (let p = 0, i = 0; i < out.length; p += 4, i += 3) {
    const cover = row[p + 3] ?? 0
    if (cover < least) least = cover
    const paper = ground * (255 - cover) + 127
    out[i] = ((row[p] ?? 0) * cover + paper) / 255
    out[i + 1] = ((row[p + 1] ?? 0) * cover + paper) / 255
    out[i + 2] = ((row[p + 2] ?? 0) * cover + paper) / 255
  }
  return least < 255
}

/** The same for any pixel format, as red, green and blue from 0 to 255. */
function paint(row: Uint8Array, channels: number, bytes: number, out: Uint8Array, ground: number) {
  const view = new DataView(row.buffer, row.byteOffset, row.length)
  const sample =
    bytes === 1
      ? (p: number) => row[p] ?? 0
      : bytes === 2
        ? (p: number) => view.getUint16(p) / 257
        : (p: number) => view.getFloat32(p) * 255
  const step = channels * bytes
  const colors = channels > 2 ? bytes : 0
  const alpha = channels === 4 ? 3 * bytes : channels === 2 ? bytes : 0
  let least = 1
  for (let p = 0, i = 0; i < out.length; p += step, i += 3) {
    const cover = alpha ? Math.min(1, sample(p + alpha) / 255) : 1
    if (cover < least) least = cover
    for (let k = 0; k < 3; k++) {
      const v = ground + (sample(p + k * colors) - ground) * cover
      out[i + k] = v < 0 ? 0 : v > 255 ? 255 : v + 0.5
    }
  }
  return least < 1
}

function plainRow(row: Uint8Array, channels: number, out: Uint8Array) {
  if (channels === 3) out.set(row)
  else for (let x = 0, i = 0; i < out.length; x++, i += 3) out.fill(row[x] ?? 0, i, i + 3)
}

export async function pictureOf(
  session: Session,
  platform: FormatPlatform,
  options: SelectionOptions = {},
): Promise<Picture> {
  const { opened } = session
  if (session.inspection.pdf && options.dataset === undefined && options.page === undefined)
    throw invalidInput('This is a PDF file. Compare it with one other PDF file.')
  let size: { width: number; height: number }
  let [reduces, frames] = [false, 1]
  if (opened.kind === 'image') {
    const photo = pictureAt(opened, options.dataset)
    size = options.region ?? photoGeometry(photo.metadata)
    frames = photo.metadata.frames ?? 1
    reduces = !!photo.codec[sourceFacts]?.decodesEighth
  } else {
    const dataset = await selectedDataset(session, options)
    const { request } = selectPlane(session, dataset, options)
    size = request
  }
  const { width, height } = size
  let clear = false

  async function read(wide: number, high: number, ground = 255): Promise<Planes> {
    // A JPEG is quicker at a part of its size.
    const by = reduces ? [8, 4, 2].find((n) => wide * n <= width && high * n <= height) : undefined
    const edge = Math.max(width, height)
    const bounds = by
      ? { width: Math.ceil(width / by), height: Math.ceil(height / by) }
      : { width: edge, height: edge }
    const { image } = await previewImage(session, options, platform, bounds)
    let planes: Planes | undefined
    const comparing = { ...options, compare: true }
    await image[readPixels](comparing, async (blocks, width, height, format) => {
      const shrinker = new Shrinker(width, height, Math.min(wide, width), Math.min(high, height))
      const { channels, bytesPerSample } = pixelStorage(format)
      const length = width * channels * bytesPerSample
      const rgb = new Uint8Array(3 * width)
      const plain = bytesPerSample === 1 && (channels === 1 || channels === 3)
      for await (const block of orderedPixelBlocks(blocks, width, height, format, options.signal)) {
        try {
          for (let y = 0; y < block.height; y++) {
            const row = block.data.subarray(y * block.stride, y * block.stride + length)
            if (plain) plainRow(row, channels, rgb)
            else if (bytesPerSample === 1 && channels === 4)
              clear = paintBytes(row, rgb, ground) || clear
            else clear = paint(row, channels, bytesPerSample, rgb, ground) || clear
            shrinker.add(block.y + y, rgb)
          }
        } finally {
          block.release?.()
        }
      }
      planes = shrinker.finish()
    })
    if (image.damage) throw invalidInput(image.damage.message)
    if (!planes) throw invalidInput('The decoder returned no pixels.')
    return planes
  }
  const drawn = session.inspection.reader?.id === 'purejsimage/pdf-pages'
  const measured = opened.kind !== 'image' && !drawn
  const format = session.inspection.format ?? 'unknown'
  const isClear = () => clear
  return { width, height, format, frames, drawn, ...(measured ? { measured } : {}), read, isClear }
}
