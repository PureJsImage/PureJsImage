import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type { CropOptions } from '../pipeline.ts'
import {
  type DecodeCounter,
  type RasterBlock,
  type RasterSampleType,
  rasterSampleBytes,
} from '../raster.ts'
import { type ZarrArrayMetadata, type ZarrStore, zarrChunkShape } from './core.ts'

/** Array axes that a plane shows. */
export interface ZarrPlaneAxes {
  readonly horizontal: number
  readonly vertical: number
}

/** Chunks are the smallest part that is decoded, also when a shard holds many of them. */
export const zarrPlaneStorage = (
  array: ZarrArrayMetadata,
  { horizontal, vertical }: ZarrPlaneAxes,
) => {
  const chunk = zarrChunkShape(array)
  const width = chunk[horizontal]
  const height = chunk[vertical]
  return width && height ? { tile: [width, height] as const, forward: false } : undefined
}

const transpose = (
  input: Uint8Array,
  width: number,
  height: number,
  sampleBytes: number,
): Uint8Array => {
  const output = new Uint8Array(input.byteLength)
  let source = 0
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const target = (y * width + x) * sampleBytes
      for (let byte = 0; byte < sampleBytes; byte++) output[target + byte] = input[source++] ?? 0
    }
  }
  return output
}

/** Reads a plane in blocks of complete rows. `fixed` holds one index for every array axis. */
export async function* readZarrPlane(
  store: ZarrStore,
  array: ZarrArrayMetadata,
  { horizontal, vertical }: ZarrPlaneAxes,
  fixed: readonly number[],
  plane: Readonly<CropOptions & AbortOptions>,
  limits: {
    readonly maxBytes: number
    readonly rowsPerBlock: number
    readonly sampleType?: RasterSampleType
  },
  counter: DecodeCounter,
  signal = plane.signal,
): AsyncGenerator<RasterBlock> {
  const { x, y, width, height } = plane
  const sampleBytes = rasterSampleBytes(array.dataType)
  const stride = width * sampleBytes
  const mostRows = Math.max(1, Math.floor(limits.maxBytes / stride))
  const format = Object.freeze({
    sampleType: limits.sampleType ?? array.dataType,
    channels: 1,
    planar: false,
  })
  const chunkRows = zarrChunkShape(array)[vertical] ?? 1
  const start = [...fixed]
  const shape = fixed.map(() => 1)
  start[horizontal] = x
  shape[horizontal] = width
  const bottom = y + height
  const session = store.createReadSession(counter)
  try {
    for (let top = y; top < bottom; ) {
      throwIfAborted(signal)
      // A read that ends inside a chunk would decode that chunk again for the rows below.
      const chunks = Math.max(1, Math.floor(((top % chunkRows) + limits.rowsPerBlock) / chunkRows))
      const end = (Math.floor(top / chunkRows) + chunks) * chunkRows
      const rows = Math.min(end, bottom, top + mostRows) - top
      start[vertical] = top
      shape[vertical] = rows
      const bytes = await store.readRegion(array, start, shape, signal, session)
      // All other axes have extent one, so only the relative order of these two matters.
      const turned = horizontal < vertical && width > 1 && rows > 1
      const data = turned ? transpose(bytes, width, rows, sampleBytes) : bytes
      for (let row = 0; row < rows; row += limits.rowsPerBlock) {
        throwIfAborted(signal)
        const height = Math.min(limits.rowsPerBlock, rows - row)
        const part = data.subarray(row * stride, (row + height) * stride)
        yield Object.freeze({
          x,
          y: top + row,
          width,
          height,
          stride,
          format,
          data: part,
          release() {
            part.fill(0)
          },
        })
      }
      top += rows
    }
  } finally {
    session.release()
  }
}
