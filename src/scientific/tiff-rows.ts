import type { AbortOptions } from '../abort.ts'
import type { CropOptions } from '../pipeline.ts'
import type { DecodeCounter, RasterBlock, RasterDecoder } from '../raster.ts'
import type { TiffDirectory } from '../tiff/types.ts'
import { ForwardRows } from './forward-rows.ts'

/**
 * Reads areas of TIFF directories. Reading a part of a compressed strip decodes the strip from its
 * start, so the decoder is kept for the rows below when a read asks for complete rows.
 */
export class TiffRows {
  readonly #strips = new ForwardRows<RasterBlock>()

  /** Gives blocks at their position in the plane. `decoder` belongs to `directory`. */
  async *read(
    directory: TiffDirectory,
    decoder: RasterDecoder,
    area: Readonly<CropOptions & AbortOptions>,
    counter: DecodeCounter | undefined,
  ): AsyncGenerator<RasterBlock> {
    const { x, y, width } = area
    const counted = counter ? { counter } : {}
    const { tile = [0, 0], forward = false } = decoder.storage ?? {}
    if (width === decoder.width && tile[0] >= width && (forward || tile[1] > 1)) {
      const start = async function* (y: number, signal: AbortSignal) {
        const decoder = await directory.createRasterDecoder({ signal })
        const height = decoder.height - y
        yield* decoder.decode({ x: 0, y, width, height, signal, ...counted })
      }
      const alone = forward ? Number.POSITIVE_INFINITY : tile[1]
      yield* this.#strips.read(directory, area, decoder.height, start, alone)
      return
    }
    for await (const block of decoder.decode({ ...area, ...counted }))
      yield { ...block, x: x + block.x, y: y + block.y }
  }
}
