import type { ImageCodec } from '../codec.ts'
import type { Area } from '../engine/types.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { Arrangement } from './arrange.ts'
import type { ImageView, ViewTile } from './view.ts'

// The engine has checked the size of the image, and a picture has at most a few megapixels.
const limits = {
  maxPixels: Number.MAX_SAFE_INTEGER,
  maxDecodedBytes: Number.MAX_SAFE_INTEGER,
  maxInputBytes: Number.MAX_SAFE_INTEGER,
}
const mimeType = 'application/octet-stream'
/** Between strips. */
const between = [128, 128, 128, 255] as const

/** Whether the first value of some pixel is missing. A picture shows it black, like a low one. */
function hasHoles(tile: ViewTile, part: Area) {
  const { data, components } = tile.pixels()
  const [{ missing = [] } = {}] = components
  const float = data instanceof Float32Array || data instanceof Float64Array
  if (!float && !missing.length) return false
  const step = components.length
  for (let y = part.y; y < part.y + part.height; y++) {
    const end = step * (y * tile.width + part.x + part.width)
    for (let i = step * (y * tile.width + part.x); i < end; i += step) {
      const value = data[i] ?? 0
      if (float && !Number.isFinite(value)) return true
      for (let m = 0; m < missing.length; m++) if (value === missing[m]) return true
    }
  }
  return false
}

/** A rectangle of a level as an image. It reads one row of tiles at a time. */
function tilesAsImage(
  view: ImageView,
  level: number,
  area: Area,
  /** Gets each tile, and the rectangle of it that is drawn. */
  seen: (tile: ViewTile, part: Area) => void,
): ImageCodec {
  const { tileSize } = view
  const { width, height } = area
  async function* decode() {
    const right = area.x + width
    const lower = area.y + height
    for (let row = Math.floor(area.y / tileSize); row * tileSize < lower; row++) {
      const top = Math.max(area.y, row * tileSize)
      const rows = Math.min(lower, (row + 1) * tileSize) - top
      const data = new Uint8Array(4 * width * rows)
      const reads: Promise<void>[] = []
      for (let column = Math.floor(area.x / tileSize); column * tileSize < right; column++) {
        const read = async () => {
          const tile = await view.tile({ level, x: column, y: row })
          const start = Math.max(area.x, column * tileSize)
          const end = Math.min(right, column * tileSize + tile.width)
          const from = { x: start - column * tileSize, y: top - row * tileSize }
          seen(tile, { ...from, width: end - start, height: rows })
          for (let y = 0; y < rows; y++) {
            const from = 4 * ((top - row * tileSize + y) * tile.width + start - column * tileSize)
            const line = tile.rgba.subarray(from, from + 4 * (end - start))
            data.set(line, 4 * (y * width + start - area.x))
          }
        }
        reads.push(read())
      }
      await Promise.all(reads)
      const y = top - area.y
      yield { x: 0, y, width, height: rows, stride: 4 * width, format: 'rgba8' as const, data }
    }
  }
  return {
    format: 'tiles',
    mimeTypes: [mimeType],
    minimumBytes: 0,
    detect: () => true,
    metadata: async () => ({ width, height, format: 'tiles', mimeType, hasAlpha: true }),
    createDecoder: async () => ({
      width,
      height,
      pixelFormat: 'rgba8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: false,
        progressive: false,
      },
      decode,
    }),
  }
}

/** The last level that has at least the pixels that a picture of this scale needs. */
export function levelFor(view: ImageView, scale: number) {
  const found = view.levels.findLastIndex((level) => level.scale <= scale * (1 + 1e-9))
  return Math.max(0, found)
}

export interface Drawn {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
  readonly tile: ViewTile | undefined
  /** Some sample in the picture is missing in the file. */
  readonly holes: boolean
}

/**
 * Draw all pieces of a picture. `origin` is where the view starts in the image. It reads the
 * smallest level with enough pixels, and only the tiles under each piece.
 */
export async function drawPieces(
  view: ImageView,
  origin: Pick<Area, 'x' | 'y'>,
  { width, height, pieces, scale }: Arrangement,
  platform: FormatPlatform,
): Promise<Drawn> {
  const level = levelFor(view, scale)
  const size = view.levels[level] ?? { width: view.width, height: view.height, scale: 1 }
  let tile: ViewTile | undefined
  let holes = false
  let rgba: Uint8Array | undefined
  for (const { area, at } of pieces) {
    const x = Math.floor((area.x - origin.x) / size.scale)
    const y = Math.floor((area.y - origin.y) / size.scale)
    const part = {
      x,
      y,
      width: Math.min(size.width - x, Math.ceil(area.width / size.scale)),
      height: Math.min(size.height - y, Math.ceil(area.height / size.scale)),
    }
    const codec = tilesAsImage(view, level, part, (made, drawn) => {
      tile ??= made
      holes ||= hasHoles(made, drawn)
    })
    const library = createImageLibraryForPlatform([codec], platform)
    const opened = await library.open(new Uint8Array(1), { limits })
    const kernel = scale < 1 ? 'nearest' : 'lanczos3'
    const same = part.width === at.width && part.height === at.height
    const { data } = await (same
      ? opened
      : opened.resize({ width: at.width, height: at.height, fit: 'fill', kernel })
    ).toRaw({ format: 'rgba8' })
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    if (pieces.length === 1) {
      rgba = bytes
      break
    }
    if (!rgba) {
      rgba = new Uint8Array(4 * width * height)
      for (let i = 0; i < rgba.length; i++) rgba[i] = between[i & 3] ?? 0
    }
    for (let row = 0; row < at.height; row++)
      rgba.set(
        bytes.subarray(4 * row * at.width, 4 * (row + 1) * at.width),
        4 * ((at.y + row) * width + at.x),
      )
  }
  return { width, height, rgba: rgba ?? new Uint8Array(0), tile, holes }
}
