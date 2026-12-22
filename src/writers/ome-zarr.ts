import { crc32 } from '../codecs/crc32.ts'
import type { Samples } from '../engine/types.ts'
import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageRuntime } from '../runtime.ts'
import type { EntrySink } from './entries.ts'
import { type LevelTile, levelBytes, levelMaker, levelSizes } from './levels.ts'
import { omeChanges, stackAxes, unevenChanges } from './ome.ts'
import { gridOf, json, meaningChanges, omeZarrMetadata } from './ome-zarr-metadata.ts'
import {
  allocate,
  bytesOf,
  checkImage,
  missingMarkers,
  packedBound,
  packingBytes,
  packTile,
  sampleBytes,
  tileOrder,
  tileSize,
  unifyMissing,
  type WriterOptions,
} from './tiles.ts'

/**
 * OME-Zarr 0.5: one Zarr v3 array for each level, one gzip file for each tile, and the metadata of
 * the group last. A folder without it is an unfinished output.
 */
export function createOmeZarrWriter(
  entries: EntrySink,
  image: WrittenImage,
  { runtime, tile = 256 }: Pick<WriterOptions, 'runtime' | 'tile'>,
): SampleWriter {
  checkImage(image)
  const grid = tileSize(tile)
  const { channels, type, axes = [] } = image
  const { t, z } = stackAxes(image)
  const sizes = levelSizes(image, tile)
  const { leading, measure, array, group } = omeZarrMetadata(image, {
    ...{ sizes, tile, gzip: true },
    grid: gridOf(image, sizes),
  })
  const missing = missingMarkers(image)
  const order = tileOrder(image, grid)
  const scratch = allocate(type, tile * tile * channels)
  const single = allocate(type, channels > 1 ? tile * tile : 0)
  const tileBytes = scratch.byteLength
  let plane = 0

  /** Position of the current plane on each axis. The planes may arrive in another order. */
  function indices(inside: number) {
    const at: Record<string, number> = {}
    let rest = plane
    for (const { name, length } of [...axes].reverse()) {
      at[name] = rest % length
      rest = Math.floor(rest / length)
    }
    at.c = (at.c ?? 0) * channels + inside
    return at
  }
  async function emit({ level, column, row, width, height, data }: LevelTile) {
    for (let inside = 0; inside < channels; inside++) {
      const samples = channels > 1 ? single : data
      if (channels > 1) takeChannel(data, single, inside, channels)
      const at = indices(inside)
      if (level === sizes.length - 1) measure(samples, width, height, tile, at.c ?? 0)
      const path = [...leading.map(({ name }) => at[name] ?? 0), row, column].join('/')
      await entries.put(`${level}/c/${path}`, await gzip(bytesOf(samples), runtime))
    }
  }
  const make = levelMaker(image, tile, sizes, emit)

  const changes = [
    ...omeChanges(image, 'OME-Zarr'),
    ...unevenChanges(t, 'OME-Zarr'),
    ...unevenChanges(z, 'OME-Zarr'),
    ...meaningChanges(image),
  ]
  if (z?.step && z.step < 0)
    changes.push({
      code: 'POSITION_DROPPED',
      message:
        'The planes along z go down. Their order is kept, and OME-Zarr states them as going up.',
    })
  if (missing.marker !== undefined)
    changes.push({
      code: 'METADATA_DROPPED',
      message: `OME-Zarr has no field for missing samples. Their marker ${missing.marker} is the fill value of the arrays.`,
    })
  return {
    tile: grid,
    workingBytes:
      packingBytes(tileBytes) +
      packedBound(tileBytes) +
      tileBytes +
      levelBytes(sizes, tile, channels * sampleBytes(type)),
    passes: 1,
    changes,
    async add(from) {
      const position = order.take(from)
      plane = position.plane
      packTile(from, scratch, tile)
      unifyMissing(scratch, missing)
      const { column, row } = position
      const { width, height } = from
      await make({ level: 0, column, row, width, height, data: scratch })
    },
    async finish() {
      order.finish()
      for (let level = 0; level < sizes.length; level++)
        await entries.put(`${level}/zarr.json`, json(array(level)))
      await entries.put('zarr.json', json(group()))
    },
  }
}

/** One channel of samples that lie next to each other. */
export function takeChannel(from: Samples, to: Samples, inside: number, channels: number) {
  const size = from.BYTES_PER_ELEMENT
  // Copy whole samples, whatever their type.
  const view = ({ buffer, byteOffset, byteLength }: Samples) =>
    size === 1
      ? new Uint8Array(buffer, byteOffset, byteLength)
      : size === 2
        ? new Uint16Array(buffer, byteOffset, byteLength / 2)
        : new Uint32Array(buffer, byteOffset, byteLength / 4)
  const input = view(from)
  const output = view(to)
  const words = size === 8 ? 2 : 1
  for (let i = 0, at = inside * words; i < output.length; i += words, at += channels * words) {
    output[i] = input[at] ?? 0
    if (words === 2) output[i + 1] = input[at + 1] ?? 0
  }
}

/** The same compressed bytes as zlib, with the header and the checksum of gzip. */
async function gzip(data: Uint8Array, runtime: ImageRuntime) {
  const zlib = await runtime.deflate(data, { level: 6, strategy: 'default' })
  const output = new Uint8Array(zlib.length + 12)
  output.set([31, 139, 8, 0, 0, 0, 0, 0, 0, 255])
  output.set(zlib.subarray(2, zlib.length - 4), 10)
  const view = new DataView(output.buffer)
  view.setUint32(output.length - 8, crc32(data), true)
  view.setUint32(output.length - 4, data.length, true)
  return output
}
