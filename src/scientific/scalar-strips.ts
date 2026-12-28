import { invalidInput } from '../errors.ts'
import type { EvidenceContext } from '../evidence.ts'
import type { NormalizedScientificPlaneReadRequest, ScientificDataset } from './dataset.ts'
import type { MultidimensionalRasterDataset, RasterPlaneRequest } from './legacy-dataset.ts'
import {
  type NumericArray,
  type NumericSampleType,
  type NumericTile,
  nativeView,
  rasterBlockToNumericTile,
  resolveNumericTileSource,
  validateNumericTile,
} from './numeric-tile.ts'
import { type ScalarNoData, usableScalar } from './scalar-no-data.ts'
import { TileBand } from './tile-band.ts'

type Region = Pick<NormalizedScientificPlaneReadRequest, 'x' | 'y' | 'width' | 'height'>

/** Borrowed until the next strip. Full-width input keeps its original storage and stride. */
export interface ScalarStrip extends Region {
  readonly data: Exclude<NumericArray, BigInt64Array | BigUint64Array>
  readonly rowStrideElements: number
}

// FastTwoSum recovers the exact rounding remainder when the larger term goes first.
// Sum absolute remainders so cancellation cannot hide lost low bits.
export function additionError(a: number, b: number, sum: number) {
  return Math.abs(Math.abs(a) >= Math.abs(b) ? a - sum + b : b - sum + a)
}

// The correction planes are unused until all their inputs have been summed.
// Store the scaled error there, including when several peaks share one background.
export interface ErrorTarget {
  readonly planes: number
  readonly scale: number
}

export function addError(
  sums: Float64Array,
  offset: number,
  pixels: number,
  targets: readonly ErrorTarget[],
  error: number,
) {
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]
    if (target) {
      const at = offset + target.planes * pixels
      sums[at] = (sums[at] ?? 0) + target.scale * error
    }
  }
}

/** Keep the arithmetic shared by both plane reducers in one synchronous loop. */
export function accumulateScalarStrip(
  strip: ScalarStrip,
  missing: ScalarNoData,
  sums: Float64Array,
  offset: number,
  errors?: readonly ErrorTarget[],
  pixels = 0,
) {
  const { width, height, rowStrideElements, data } = strip
  for (let row = 0; row < height; row++) {
    let index = row * rowStrideElements
    for (let x = 0; x < width; x++, offset++) {
      const value = data[index++] ?? Number.NaN
      const sum = sums[offset] ?? 0
      const next = sum + value
      if (errors) {
        const error = additionError(sum, value, next)
        if (error) addError(sums, offset, pixels, errors, error)
      }
      sums[offset] = usableScalar(value, missing) ? next : Number.NaN
    }
  }
}

const numericValues = (data: NumericArray) => {
  if (data instanceof BigInt64Array || data instanceof BigUint64Array) {
    throw invalidInput('Scientific 64-bit integer values must be exactly convertible to float64')
  }
  return data
}

const maxBandBytes = 8 * 1024 * 1024

// Partial tiles arrive left to right, possibly split vertically across multiple reads.
// Only release complete rows to statistics, display and derived datasets.
async function* scalarStrips(
  read: (region: Region) => AsyncIterable<NumericTile>,
  region: Region,
): AsyncGenerator<ScalarStrip> {
  const { x, width } = region
  let y = region.y
  let band: TileBand | undefined
  let scratch: Uint8Array | undefined
  let sampleType: NumericSampleType | undefined
  let stripHeight = 0
  let slab = 0
  for await (const tile of read(region)) {
    try {
      validateNumericTile(tile)
      sampleType ??= tile.sampleType
      if (
        tile.componentCount !== 1 ||
        sampleType !== tile.sampleType ||
        tile.x < x ||
        tile.y < y ||
        tile.x + tile.width > x + width ||
        tile.y + tile.height > region.y + region.height
      )
        throw invalidInput('Incompatible scalar plane block')
      const data = numericValues(tile.data)
      if (!band && tile.width === width) {
        if (tile.y !== y) throw invalidInput('Scientific rows are out of order')
        yield { x, y, width, height: tile.height, data, rowStrideElements: tile.rowStrideElements }
        y += tile.height
        continue
      }
      const size = data.BYTES_PER_ELEMENT
      const rows = Math.floor(maxBandBytes / (width * size))
      if (!band && y === region.y && rows > 0 && tile.height > rows) {
        slab = rows
        break
      }
      if (!band) {
        band = new TileBand(scratch)
        stripHeight = tile.height
        scratch = undefined
      }
      const block = {
        width: tile.width,
        height: tile.height,
        stride: tile.rowStrideElements * size,
        data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      }
      if (band.append(block, tile.x - x, tile.y - y, width * size, size, maxBandBytes)) {
        scratch = band.data
        const values = numericValues(nativeView(scratch, sampleType))
        // Preserve the reader's strip height so spectral math does not retain
        // a full band for every channel when tiles are tall.
        for (let row = 0; row < band.height; row += stripHeight) {
          const height = Math.min(stripHeight, band.height - row)
          yield {
            x,
            y: y + row,
            width,
            height,
            rowStrideElements: width,
            data: values.subarray(row * width, (row + height) * width),
          }
        }
        y += band.height
        band = undefined
      }
    } finally {
      tile.release()
    }
  }
  if (slab) {
    // Samples stored column by column come in tiles as high as the region. Ask for fewer rows.
    const bottom = region.y + region.height
    for (; y < bottom; y += slab)
      yield* scalarStrips(read, { ...region, y, height: Math.min(slab, bottom - y) })
    return
  }
  if (band || y !== region.y + region.height)
    throw invalidInput('Scientific dataset emitted an incomplete plane')
}

export function readScalarStrips(
  dataset: ScientificDataset,
  request: NormalizedScientificPlaneReadRequest,
  evidence?: EvidenceContext,
): AsyncIterable<ScalarStrip> {
  const { sampleType } = dataset.descriptor
  const conversion =
    sampleType === 'uint64' || sampleType === 'int64'
      ? { targetSampleType: 'float64' as const }
      : {}
  const source = resolveNumericTileSource(dataset, {
    ...conversion,
    ...(evidence === undefined ? {} : { evidence }),
  })
  return scalarStrips(
    ({ x, y, width, height }) =>
      source.readNumericTiles({ ...request, ...conversion, x, y, width, height }),
    request,
  )
}

export function readLegacyScalarStrips(
  dataset: MultidimensionalRasterDataset,
  request: Readonly<RasterPlaneRequest>,
): AsyncIterable<ScalarStrip> {
  async function* tiles({ x, y, width, height }: Region) {
    for await (const block of dataset.readPlane({ ...request, x, y, width, height })) {
      const type = block.format.sampleType
      yield rasterBlockToNumericTile(block, {
        ...(type === 'uint64' || type === 'int64' ? { targetSampleType: 'float64' } : {}),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
    }
  }
  return scalarStrips(tiles, {
    x: request.x ?? 0,
    y: request.y ?? 0,
    width: request.width ?? dataset.sizeX,
    height: request.height ?? dataset.sizeY,
  })
}
