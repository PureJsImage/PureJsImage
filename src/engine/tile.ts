import type { Area, EngineImage, Samples, SampleType, Tile } from './types.ts'

export const arrays = {
  uint8: Uint8Array,
  uint16: Uint16Array,
  uint32: Uint32Array,
  int8: Int8Array,
  int16: Int16Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
  int64: BigInt64Array,
  uint64: BigUint64Array,
} as const satisfies Record<SampleType, new (length: number) => Samples>

/** Samples that need `bigint`. */
export const is64Bit = (data: Samples): data is BigInt64Array | BigUint64Array =>
  data instanceof BigInt64Array || data instanceof BigUint64Array

type Sized = Pick<EngineImage, 'type' | 'channels'>

export const pixelBytes = ({ type, channels }: Sized) => arrays[type].BYTES_PER_ELEMENT * channels

export const blankTile = (image: Sized, { x, y, width, height }: Area): Tile => {
  const { type, channels } = image
  const data = new arrays[type](width * height * channels)
  return { x, y, width, height, channels, stride: width * channels, data }
}

const covers = (a: Area, b: Area) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** A rectangle of a tile, without copying. */
export function part(tile: Tile, area: Area): Tile {
  if (covers(tile, area)) return tile
  const { stride, channels, data } = tile
  const { x, y, width, height } = area
  const from = (y - tile.y) * stride + (x - tile.x) * channels
  const to = from + (height - 1) * stride + width * channels
  return { x, y, width, height, channels, stride, data: data.subarray(from, to) }
}

const bytesOf = ({ buffer, byteOffset, byteLength }: Samples) =>
  new Uint8Array(buffer, byteOffset, byteLength)

/** Copy the samples that both tiles cover. */
export function copyTile(from: Tile, to: Tile) {
  const x = Math.max(from.x, to.x)
  const y = Math.max(from.y, to.y)
  const bottom = Math.min(from.y + from.height, to.y + to.height)
  const size = from.data.BYTES_PER_ELEMENT
  const bytes = (Math.min(from.x + from.width, to.x + to.width) - x) * from.channels * size
  if (bytes <= 0) return
  const input = bytesOf(from.data)
  const output = bytesOf(to.data)
  for (let row = y; row < bottom; row++) {
    const start = ((row - from.y) * from.stride + (x - from.x) * from.channels) * size
    const end = ((row - to.y) * to.stride + (x - to.x) * to.channels) * size
    output.set(input.subarray(start, start + bytes), end)
  }
}

/** Stored tiles that an area touches. */
export const countTiles = ([wide, tall]: readonly [number, number], area: Area) =>
  (Math.floor((area.x + area.width - 1) / wide) - Math.floor(area.x / wide) + 1) *
  (Math.floor((area.y + area.height - 1) / tall) - Math.floor(area.y / tall) + 1)

/**
 * The size of the tiles that the engine keeps: about `size` pixels a side, in whole stored tiles,
 * so that no stored tile is needed for two of them.
 */
export function gridOf({ tile, forward, width }: EngineImage, size: number) {
  if (!tile) return [size, size] as const
  const whole = (stored: number) => stored * Math.max(1, Math.round(size / stored))
  return [forward ? width : whole(tile[0]), whole(tile[1])] as const
}

/** The kept tiles that an area touches, from top to bottom. */
export function tilesOf(image: EngineImage, area: Area, size: number): Area[] {
  const [wide, tall] = gridOf(image, size)
  const tiles: Area[] = []
  for (let y = Math.floor(area.y / tall) * tall; y < area.y + area.height; y += tall)
    for (let x = Math.floor(area.x / wide) * wide; x < area.x + area.width; x += wide)
      tiles.push({
        x,
        y,
        width: Math.min(wide, image.width - x),
        height: Math.min(tall, image.height - y),
      })
  return tiles
}
