import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import { type LevelTile, levelBytes, levelMaker, levelSizes } from './levels.ts'
import { tiffFields } from './tiff.ts'
import {
  createDirectory,
  directoryBytes,
  encodeDirectories,
  fileHeader,
  needsBigTiff,
  tilePacker,
} from './tiff-file.ts'
import {
  allocate,
  checkImage,
  defaultHoldBytes,
  missingMarkers,
  packedBound,
  packingBytes,
  packTile,
  planeCount,
  sampleBytes,
  tileOrder,
  tileSize,
  unifyMissing,
  type WriterOptions,
} from './tiles.ts'

/**
 * Cloud Optimized GeoTIFF: all directories, then the smallest overview, and the image last.
 *
 * The overviews are complete only after the last tile of the image, and must stand before the first.
 * A small file waits in memory. A larger one takes all tiles twice: the first pass makes the
 * overviews, or finds their compressed sizes when they are too large to keep.
 */
export function createCogWriter(
  sink: ImageSink,
  image: WrittenImage,
  { runtime, tile = 512, compression = 'deflate', holdBytes = defaultHoldBytes }: WriterOptions,
): SampleWriter {
  checkImage(image)
  if (planeCount(image) > 1) throw unsupportedOperation('A COG holds one plane. Choose one.')
  if (compression === 'none') throw unsupportedOperation('A COG is always compressed')
  const grid = tileSize(tile)
  const { channels, type } = image
  const { fields, changes } = tiffFields(image)
  const sizes = levelSizes(image, tile)
  const directories = sizes.map((size, level) =>
    createDirectory(
      image,
      size,
      grid,
      level === 0 ? fields : fields.filter(([tag]) => tag === 42113),
      { reduced: level > 0, compressed: true },
    ),
  )
  const pixelBytes = channels * sampleBytes(type)
  const tileBytes = tile * tile * pixelBytes
  const bound = (first: number) =>
    directories
      .slice(first)
      .reduce((sum, { offsets }) => sum + offsets.length * packedBound(tileBytes), 0)
  const holdAll = bound(0) <= holdBytes
  const holdOverviews = holdAll || bound(1) <= holdBytes
  if (!holdAll && !sink.patch)
    throw unsupportedOperation(
      'This sink cannot replace earlier bytes, which a COG of this size needs. Write to a file or to memory.',
    )
  const big = needsBigTiff(16 + directoryBytes(directories, true) + bound(0))
  // Validators expect the first directory right after the header, which has 8 bytes in a classic TIFF.
  const start = big ? 16 : 8
  const first = start + directoryBytes(directories, big)
  const passes = holdAll ? 1 : 2
  const missing = missingMarkers(image)
  const order = tileOrder(image, grid, passes)
  const scratch = allocate(type, tile * tile * channels)
  const pack = tilePacker(image, tile, tileBytes, runtime)
  const held: Uint8Array[][] = sizes.map(() => [])
  let position = first
  let pass = 1

  const indexOf = ({ level, column, row }: LevelTile) =>
    row * (directories[level]?.across ?? 0) + column
  const place = (level: number, index: number, bytes: number) => {
    const directory = directories[level]
    if (!directory) return
    directory.offsets[index] = position
    directory.counts[index] = bytes
    position += bytes
  }

  /** Give every waiting tile its place, from the smallest level down to `last`. */
  async function writeLevels(last: number) {
    for (let level = sizes.length - 1; level >= last; level--)
      for (const [index, bytes] of directories[level]?.counts.entries() ?? [])
        place(level, index, bytes)
    await sink.write(header())
    if (holdOverviews)
      for (let level = sizes.length - 1; level >= last; level--) {
        for (const data of held[level] ?? []) await sink.write(data)
        held[level] = []
      }
    else {
      // The second pass fills this space.
      const empty = new Uint8Array(1024 * 1024)
      for (let rest = position - first; rest > 0; rest -= empty.length)
        await sink.write(empty.subarray(0, Math.min(rest, empty.length)))
    }
  }
  function header() {
    const output = new Uint8Array(first)
    output.set(fileHeader(start, big).subarray(0, start))
    output.set(encodeDirectories(directories, start, big), start)
    return output
  }

  async function emit(from: LevelTile) {
    const { level } = from
    // The image itself is not needed in the first of two passes.
    if (passes === 2 && pass === 1 && level === 0) return
    const data = await pack(from.data)
    const index = indexOf(from)
    if (pass === 1) {
      const directory = directories[level]
      if (directory) directory.counts[index] = data.length
      if (holdOverviews) held[level]?.push(data)
    } else if (level === 0) {
      place(level, index, data.length)
      await sink.write(data)
    } else {
      const directory = directories[level]
      if (directory?.counts[index] !== data.length)
        throw invalidInput('The image changed between the two passes of the COG writer')
      await sink.patch?.(directory.offsets[index] ?? 0, data)
    }
  }
  const make = levelMaker(image, tile, sizes, emit)

  return {
    tile: grid,
    workingBytes:
      packingBytes(tileBytes) +
      tileBytes +
      levelBytes(sizes, tile, pixelBytes) +
      2 * first +
      (holdAll ? bound(0) : holdOverviews ? bound(1) : 1024 * 1024),
    passes,
    changes,
    async add(from) {
      const { column, row, lastOfPlane } = order.take(from)
      packTile(from, scratch, tile)
      unifyMissing(scratch, missing)
      const { width, height } = from
      const whole = { level: 0, column, row, width, height, data: scratch }
      if (pass === 2 && holdOverviews) await emit(whole)
      else await make(whole)
      if (lastOfPlane && passes === 2 && pass === 1) {
        await writeLevels(1)
        pass = 2
      }
    },
    async finish() {
      order.finish()
      if (holdAll) await writeLevels(0)
      else await sink.patch?.(0, header())
    },
  }
}
