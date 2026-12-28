import type { Samples, SampleType } from '../engine/types.ts'
import type { Change } from '../programs/types.ts'
import type { WrittenAxis, WrittenImage } from '../programs/writer.ts'
import type { Size } from './levels.ts'
import { stackAxes } from './ome.ts'
import { isFloat, missingMarkers, sampleBytes } from './tiles.ts'
import { lengthUnit, pixelScale, timeUnit } from './units.ts'

const colors = ['00FF00', 'FF00FF', '00FFFF', 'FFFF00', 'FF0000', '0000FF'] as const
const redGreenBlue = ['FF0000', '00FF00', '0000FF', 'FFFFFF'] as const

/** Size of a pixel, and the middle of the first one. */
interface Side {
  readonly step: number
  readonly start: number
}

export interface Grid {
  /** Names of units in OME-Zarr. */
  readonly units: { readonly x?: string | undefined; readonly y?: string | undefined }
  readonly levels: readonly { readonly x: Side; readonly y: Side }[]
}

/** Every level has pixels of twice the size. */
export function gridOf(image: WrittenImage, sizes: readonly Size[]): Grid {
  const scale = pixelScale(image)
  const unit = scale && lengthUnit(scale.unit)?.name
  const side = (size = 1, start = 0) => {
    const step = Math.abs(size)
    // The middle of the first sample moves when samples are joined.
    return (factor: number) => ({ step: step * factor, start: start + ((factor - 1) / 2) * step })
  }
  const [x, y] = [side(scale?.x, scale?.startX), side(scale?.y, scale?.startY)]
  return {
    units: { x: unit, y: unit },
    levels: sizes.map((_, level) => ({ x: x(2 ** level), y: y(2 ** level) })),
  }
}

interface Layout {
  readonly sizes: readonly Size[]
  readonly grid: Grid
  /** Side of a chunk. */
  readonly tile: number
  readonly gzip?: boolean
  /** One chunk holds all planes of a tile. */
  readonly together?: boolean
}

/** What every sample stands for. Nothing when the channels have rules of their own. */
function oneConversion({ conversions = [] }: WrittenImage) {
  const [first] = conversions
  const same = conversions.every(
    ({ scale, offset, unit }) =>
      scale === first?.scale && offset === first.offset && unit === first.unit,
  )
  return same ? first : undefined
}

export function meaningChanges(image: WrittenImage): Change[] {
  const { conversions = [] } = image
  if (!conversions.length || oneConversion(image)) return []
  const rules = conversions.map(
    ({ scale, offset, unit }, i) =>
      `channel ${i} is ${scale} times the number plus ${offset}${unit ? ` ${unit}` : ''}`,
  )
  const message = `OME-Zarr has one scale and one unit for all channels, and these differ: ${rules.join(', ')}.`
  return [{ code: 'UNITS_DROPPED', message }]
}

/** Attributes of an array as in NetCDF, which GDAL and xarray read. */
function meaning(image: WrittenImage, marker?: number) {
  const { scale = 1, offset = 0, unit } = oneConversion(image) ?? {}
  return {
    ...(scale === 1 && offset === 0 ? {} : { scale_factor: scale, add_offset: offset }),
    ...(unit ? { units: unit } : {}),
    ...(Number.isFinite(marker) ? { _FillValue: marker } : {}),
  }
}

export const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

/** The `zarr.json` of an OME-Zarr 0.5 image and of its levels. */
export function omeZarrMetadata(
  image: WrittenImage,
  { sizes, grid, tile, gzip = false, together = false }: Layout,
) {
  const { channels, type } = image
  const { t, c, z } = stackAxes(image)
  // Channels inside a pixel become planes of the channel axis.
  const channel: WrittenAxis | undefined =
    c || channels > 1 ? { ...c, name: 'c', length: (c?.length ?? 1) * channels } : undefined
  const leading = [t, channel, z].filter((axis) => axis !== undefined)
  const missing = missingMarkers(image)
  const lowest = new Float64Array(channel?.length ?? 1).fill(Number.POSITIVE_INFINITY)
  const highest = new Float64Array(channel?.length ?? 1).fill(Number.NEGATIVE_INFINITY)

  /** Range of the samples of the smallest level, for viewers. */
  function measure(data: Samples, width: number, height: number, stride: number, at: number) {
    let low = lowest[at] ?? 0
    let high = highest[at] ?? 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const sample = data[y * stride + x]
        if (typeof sample === 'bigint' && image.wideMissing?.includes(sample)) continue
        const value = Number(sample)
        if (value === missing.marker) continue
        if (value < low) low = value
        if (value > high) high = value
      }
    lowest[at] = low
    highest[at] = high
  }
  const array = (level: number) => {
    const size = sizes[level] ?? image
    return {
      zarr_format: 3,
      node_type: 'array',
      shape: [...leading.map(({ length }) => length), size.height, size.width],
      data_type: type,
      chunk_grid: {
        name: 'regular',
        configuration: {
          chunk_shape: [...leading.map(({ length }) => (together ? length : 1)), tile, tile],
        },
      },
      chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      fill_value: fillValue(missing.marker, type),
      codecs: [
        {
          name: 'bytes',
          ...(sampleBytes(type) > 1 && { configuration: { endian: 'little' } }),
        },
        ...(gzip ? [{ name: 'gzip', configuration: { level: 6 } }] : []),
      ],
      // In Zarr v3 the fill of an unwritten chunk can also be a valid sample.
      attributes: meaning(image, missing.marker),
      dimension_names: [...leading.map(({ name }) => name), 'y', 'x'],
    }
  }

  function group() {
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
                described('y', grid.units.y),
                described('x', grid.units.x),
              ],
              datasets: grid.levels.map(({ x, y }, level) => ({
                path: String(level),
                coordinateTransformations: [
                  {
                    type: 'scale',
                    scale: [...leading.map(({ step }) => Math.abs(step || 1)), y.step, x.step],
                  },
                  {
                    type: 'translation',
                    translation: [...leading.map(({ start }) => start ?? 0), y.start, x.start],
                  },
                ],
              })),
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
  return { leading, measure, array, group }
}

function fillValue(marker: number | undefined, type: SampleType) {
  // GDAL takes samples of this value as missing, and zero is often a real one.
  if (marker === undefined) return isFloat(type) ? 'NaN' : 0
  if (Number.isFinite(marker))
    return Math.abs(marker) <= Number.MAX_SAFE_INTEGER || isFloat(type) ? marker : 0
  return Number.isNaN(marker) ? 'NaN' : marker > 0 ? 'Infinity' : '-Infinity'
}
