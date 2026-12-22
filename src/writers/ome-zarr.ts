import { crc32 } from '../codecs/crc32.ts'
import type { Samples, SampleType } from '../engine/types.ts'
import type { SampleWriter, WrittenAxis, WrittenImage } from '../programs/writer.ts'
import type { ImageRuntime } from '../runtime.ts'
import type { EntrySink } from './entries.ts'
import { type LevelTile, levelBytes, levelMaker, levelSizes } from './levels.ts'
import { omeChanges, stackAxes, unevenChanges } from './ome.ts'
import {
  allocate,
  bytesOf,
  checkImage,
  isFloat,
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
import { lengthUnit, pixelScale, timeUnit } from './units.ts'

const colors = ['00FF00', 'FF00FF', '00FFFF', 'FFFF00', 'FF0000', '0000FF'] as const
const redGreenBlue = ['FF0000', '00FF00', '0000FF', 'FFFFFF'] as const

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
  const { t, c, z } = stackAxes(image)
  // Channels inside a pixel become planes of the channel axis.
  const channel: WrittenAxis | undefined =
    c || channels > 1 ? { ...c, name: 'c', length: (c?.length ?? 1) * channels } : undefined
  const leading = [t, channel, z].filter((axis) => axis !== undefined)
  const sizes = levelSizes(image, tile)
  const missing = missingMarkers(image)
  const order = tileOrder(image, grid)
  const scratch = allocate(type, tile * tile * channels)
  const single = allocate(type, channels > 1 ? tile * tile : 0)
  const tileBytes = scratch.byteLength
  const lowest = new Float64Array(channel?.length ?? 1).fill(Number.POSITIVE_INFINITY)
  const highest = new Float64Array(channel?.length ?? 1).fill(Number.NEGATIVE_INFINITY)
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
  /** Range of the samples of the smallest level, for viewers. */
  function measure(data: Samples, width: number, height: number, stride: number, at: number) {
    let low = lowest[at] ?? 0
    let high = highest[at] ?? 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const value = Number(data[y * stride + x])
        if (value === missing.marker) continue
        if (value < low) low = value
        if (value > high) high = value
      }
    lowest[at] = low
    highest[at] = high
  }
  const make = levelMaker(image, tile, sizes, emit)

  const array = (level: number) => {
    const size = sizes[level] ?? image
    return {
      zarr_format: 3,
      node_type: 'array',
      shape: [...leading.map(({ length }) => length), size.height, size.width],
      data_type: type,
      chunk_grid: {
        name: 'regular',
        configuration: { chunk_shape: [...leading.map(() => 1), tile, tile] },
      },
      chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      fill_value: fillValue(missing.marker, type),
      codecs: [
        {
          name: 'bytes',
          ...(sampleBytes(type) > 1 && { configuration: { endian: 'little' } }),
        },
        { name: 'gzip', configuration: { level: 6 } },
      ],
      attributes: {},
      dimension_names: [...leading.map(({ name }) => name), 'y', 'x'],
    }
  }

  function group() {
    const scale = pixelScale(image)
    const space = scale && lengthUnit(scale.unit)?.name
    const unit = (axis: WrittenAxis) =>
      // Without a step, a unit would say that the planes are one unit apart.
      axis.step
        ? (axis.name === 't' ? timeUnit(axis.unit) : lengthUnit(axis.unit))?.name
        : undefined
    const typeOf = (name: string) => (name === 't' ? 'time' : name === 'c' ? 'channel' : 'space')
    const described = (name: string, unit?: string) => ({
      name,
      type: typeOf(name),
      ...(unit && { unit }),
    })
    const [x, y] = [Math.abs(scale?.x ?? 1), Math.abs(scale?.y ?? 1)]
    return {
      zarr_format: 3,
      node_type: 'group',
      attributes: {
        ...(image.description && { description: image.description }),
        ome: {
          version: '0.5',
          multiscales: [
            {
              name: 'image',
              type: image.kind === 'labels' ? 'nearest' : 'mean',
              axes: [
                ...leading.map((axis) => described(axis.name, unit(axis))),
                described('y', space),
                described('x', space),
              ],
              datasets: sizes.map((_, level) => {
                const factor = 2 ** level
                return {
                  path: String(level),
                  coordinateTransformations: [
                    {
                      type: 'scale',
                      scale: [
                        ...leading.map(({ step }) => Math.abs(step || 1)),
                        y * factor,
                        x * factor,
                      ],
                    },
                    {
                      type: 'translation',
                      // The middle of the first sample moves when samples are joined.
                      translation: [
                        ...leading.map(({ start }) => start ?? 0),
                        (scale?.startY ?? 0) + ((factor - 1) / 2) * y,
                        (scale?.startX ?? 0) + ((factor - 1) / 2) * x,
                      ],
                    },
                  ],
                }
              }),
            },
          ],
          ...(channel && (channel.labels || channels > 1) && { omero: { channels: display() } }),
        },
      },
    }
  }
  function display() {
    const { kind } = image
    const palette = kind === 'color' && channels >= 3 ? redGreenBlue : colors
    const names = kind === 'color' && channels >= 3 ? ['red', 'green', 'blue', 'alpha'] : []
    return Array.from(lowest, (low, index) => {
      const inside = index % channels
      const name = [
        c?.labels?.[(index - inside) / channels],
        channels > 1 ? (names[inside] ?? String(inside)) : undefined,
      ]
      const [start, end] = low <= (highest[index] ?? 0) ? [low, highest[index] ?? 0] : [0, 1]
      const [min, max] = kind === 'color' && type === 'uint8' ? [0, 255] : [start, end]
      return {
        label: name.filter((part) => part !== undefined).join(' '),
        color: palette[(channels > 1 ? inside : index) % palette.length],
        active: true,
        window: { min, max, start: min, end: max },
      }
    })
  }
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

  const changes = [
    ...omeChanges(image, 'OME-Zarr'),
    ...unevenChanges(t, 'OME-Zarr'),
    ...unevenChanges(z, 'OME-Zarr'),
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

function takeChannel(from: Samples, to: Samples, inside: number, channels: number) {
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

function fillValue(marker: number | undefined, type: SampleType) {
  if (marker === undefined) return 0
  if (Number.isFinite(marker))
    return Math.abs(marker) <= Number.MAX_SAFE_INTEGER || isFloat(type) ? marker : 0
  return Number.isNaN(marker) ? 'NaN' : marker > 0 ? 'Infinity' : '-Infinity'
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
