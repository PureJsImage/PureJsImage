import type { PixelsResult } from '../blocks/results/pixels.ts'
import { present, presentWide } from '../blocks/shared/markers.ts'
import type { Samples, SampleType } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { WrittenImage } from '../programs/writer.ts'
import type { ImageView } from '../view/view.ts'
import { takeChannel } from './ome-zarr.ts'
import { json, meaningChanges, omeZarrMetadata } from './ome-zarr-metadata.ts'
import {
  allocate,
  bytesOf,
  isFloat,
  isWide,
  missingMarkers,
  packTile,
  unifyMissing,
} from './tiles.ts'
import { conversionsOf, lengthUnit } from './units.ts'

/** A Zarr store that is only read. Its files are made when somebody asks for them. */
export interface ZarrStore {
  /**
   * The bytes of a file such as `zarr.json` or `0/c/3/5`. A slash at the start is allowed. Gives
   * nothing when there is no such file, and fails when the tile cannot be made.
   */
  get(
    key: string,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<Uint8Array | undefined>
}

const markersOf = ({ components }: PixelsResult) => [
  ...new Set(components.flatMap(({ missing = [] }) => missing.map(Number))),
]

/** Where the pixels of each level lie on one axis, from the first tile of the level. */
function sidesOf(tiles: readonly PixelsResult[], axis: 0 | 1) {
  const places = tiles.map(({ axes }, level) => {
    const { coordinates } = axes[axis] ?? {}
    if (coordinates?.type === 'linear') return coordinates
    return { origin: (2 ** level - 1) / 2, step: 2 ** level }
  })
  const [first = { origin: 0, step: 1 }] = places
  const unit = lengthUnit(tiles[0]?.axes[axis]?.unit)?.name
  const size = unit ? Math.abs(first.step) : 1
  // OME-Zarr has no axis that goes down, so such an axis starts at 0.
  const start = unit && first.step > 0 ? first.origin : 0
  const sides = places.map(({ origin, step }) => ({
    step: (size * step) / first.step,
    start: start + (size * (origin - first.origin)) / first.step,
  }))
  return { unit, sides }
}

/**
 * Samples of a smaller level as level 0 has them. A blur can be too small to do anything there, and
 * then the level keeps the type of the file.
 */
function inType(
  { data }: PixelsResult,
  gone: readonly number[],
  type: SampleType,
  markers: readonly number[],
  marker: number | undefined,
): Samples {
  const whole = !isFloat(type)
  const to = allocate(type, data.length)
  if (isWide(to)) {
    const reserved = markers.filter(Number.isInteger).map(BigInt)
    const absent = gone.filter(Number.isInteger).map(BigInt)
    for (let i = 0; i < to.length; i++) {
      const value = data[i] ?? 0
      if (
        typeof value === 'bigint'
          ? absent.includes(value)
          : Number.isNaN(value) || gone.includes(value)
      )
        to[i] = BigInt(marker ?? 0)
      else {
        to[i] = typeof value === 'bigint' ? value : BigInt(Math.round(value))
        const rounded = to[i] ?? 0n
        if (reserved.length) to[i] = presentWide(to, rounded, rounded, 1n, reserved)
      }
    }
    return to
  }
  for (let i = 0; i < to.length; i++) {
    const value = Number(data[i])
    if (Number.isNaN(value)) to[i] = marker ?? (whole ? 0 : value)
    else if (gone.includes(value)) to[i] = marker ?? (whole ? value : Number.NaN)
    else {
      to[i] = whole ? Math.round(value) : value
      if (markers.length) to[i] = present(to, to[i] ?? 0, value, markers)
    }
  }
  return to
}

/** `zarrStore` of `purejsimage/blocks`, which loads this file on use. */
export function viewStore(view: ImageView): ZarrStore {
  const { width, height, kind, levels, tileSize: tile } = view
  const whole = tile * tile

  /** The first tile of every level says what the level holds and where it lies. */
  async function describe() {
    const tiles = await Promise.all(
      levels.map(async (_, level) => (await view.tile({ level, x: 0, y: 0 })).pixels()),
    )
    const [first] = tiles
    const smallest = tiles.at(-1)
    if (!first || !smallest) throw invalidInput('This view has no levels')
    const { sampleType: type } = first
    const channels = first.components.length
    const markers = markersOf(first)
    const image: WrittenImage = {
      ...{ width, height, kind, type, channels },
      place: { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 },
      ...(markers.length ? { missing: markers } : {}),
      ...conversionsOf(first.components),
    }
    const [unclear] = meaningChanges(image)
    if (unclear) throw invalidInput(`${unclear.message} Open the image without "stored".`)
    const missing = missingMarkers(image)
    // A decimal marker can change when the writer stores it as float32.
    const reserved = missing.marker === undefined ? [] : [missing.marker, ...missing.others]
    const [x, y] = [sidesOf(tiles, 0), sidesOf(tiles, 1)]
    const none = { step: 1, start: 0 }
    const grid = {
      units: { x: x.unit, y: y.unit },
      levels: levels.map((_, i) => ({ x: x.sides[i] ?? none, y: y.sides[i] ?? none })),
    }
    const metadata = omeZarrMetadata(image, { sizes: levels, grid, tile, together: true })

    /** All channels of a tile, one after another, each with the size of a chunk. */
    function planes(pixels: PixelsResult) {
      const { width, height, components } = pixels
      if (components.length !== channels) throw invalidInput('The levels differ in their channels')
      const gone = markersOf(pixels)
      const same = pixels.sampleType === type && String(gone) === String(markers)
      const data = same ? pixels.data : inType(pixels, gone, type, reserved, missing.marker)
      const together = allocate(type, whole * channels)
      packTile(
        { x: 0, y: 0, width, height, channels, stride: width * channels, data },
        together,
        tile,
      )
      unifyMissing(together, missing)
      if (channels === 1) return together
      const apart = allocate(type, together.length)
      for (let c = 0; c < channels; c++)
        takeChannel(together, apart.subarray(c * whole, (c + 1) * whole), c, channels)
      return apart
    }
    const shown = planes(smallest)
    for (let c = 0; c < channels; c++)
      metadata.measure(shown.subarray(c * whole), smallest.width, smallest.height, tile, c)
    return { ...metadata, planes }
  }
  let known: ReturnType<typeof describe> | undefined
  async function facts() {
    known ??= describe()
    try {
      return await known
    } catch (error) {
      // The next request may find more memory.
      known = undefined
      throw error
    }
  }

  async function chunk(level: number, x: number, y: number, signal: AbortSignal | undefined) {
    const { planes } = await facts()
    const made = await view.tile({ level, x, y, ...(signal ? { signal } : {}) })
    return bytesOf(planes(made.pixels()))
  }

  return {
    async get(key, { signal } = {}) {
      const name = key.replace(/^\//u, '')
      const [, level, rest = name] = /^(\d+)\/(.+)$/u.exec(name) ?? []
      const at = Number(level ?? 0)
      const size = levels[at]
      if (!size) return
      if (rest === 'zarr.json') {
        const { array, group } = await facts()
        return json(level === undefined ? group() : array(at))
      }
      const [, first, second, third] = /^c\/(\d+)\/(\d+)(?:\/(\d+))?$/u.exec(rest) ?? []
      if (level === undefined || first === undefined) return
      const { leading } = await facts()
      if ((third !== undefined) !== leading.length > 0) return
      // All channels are in one chunk.
      if (third !== undefined && Number(first) !== 0) return
      const [y, x] = [Number(third === undefined ? first : second), Number(third ?? second)]
      return x < size.columns && y < size.rows ? chunk(at, x, y, signal) : undefined
    },
  }
}
