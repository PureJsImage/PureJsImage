import { throwIfAborted } from '../abort.ts'
import type { ImageDecoder } from '../codec.ts'
import { blankTile } from '../engine/tile.ts'
import type { Area, EngineImage, ImageKind, Place, SampleType, Tile } from '../engine/types.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { halfFloat } from '../float16.ts'
import { xyAxes } from '../inspect/describe.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import { type SelectionOptions, selectedDataset, selectPlane } from '../inspect/selection.ts'
import {
  normalizedPixelFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  type PixelBlock,
  pixelStorage,
} from '../pixel.ts'
import { type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import { swapSampleBytes } from '../sample-bytes.ts'
import {
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisDescriptor,
  type ScientificSpatialReference,
} from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { nativeView } from '../scientific/numeric-tile.ts'
import { sampleNoData } from '../scientific/scalar-no-data.ts'
import { Budget, photoPlane, photoRanges, sampleType, usesCodec } from './grid.ts'
import { pieceReader } from './pieces.ts'
import { orient } from './shared/orient.ts'
import type { Markers } from './shared/window.ts'
import {
  type Component,
  type Context,
  type Layout,
  ownImage,
  type Range,
  type Step,
} from './step.ts'

/** What the file really decoded, to compare with a plan. */
export interface Decoded {
  readonly tiles: number
  readonly starts: number
}

export interface SourceOptions extends SelectionOptions {
  /** What the samples mean, when the file does not say it: a mask, or numbered objects. */
  readonly kind?: ImageKind
}

/** Other ways to decode a photo, for a view. */
export interface PhotoDecode {
  /** Decode at 1 / 8 of the size, which costs much less than decoding all of it. */
  readonly smaller?: 8
  /** A smaller copy that the file stores. */
  readonly level?: number
  /** Start at the first row that is read, if the decoder can. The rows above cost less then. */
  readonly jumps?: boolean
}

export interface Source {
  /** The complete plane. `band` is the part of a turned photo that is in memory at once. */
  step(band: number): Step
  /** A photo as it lies in the file, before it is turned. */
  readonly stored?: Step
  /** True when a photo can be decoded from any row on. */
  readonly regions?: boolean
  /** True when a smaller band needs less memory. */
  readonly turned: boolean
  /** Bytes that the reader keeps for itself, taken from the working memory. */
  readonly readerBytes: number
  /** Omitted when the reader does not say how the file is stored. */
  readonly decoded?: () => Decoded
  close(): Promise<void>
}

const context: Context = { step: 0, block: 'open', images: new Map() }
const reading = 'source'
/** Counted apart from `open.region`, which copies a part of it. */
const sourceImage = (image: Omit<EngineImage, 'name'>): EngineImage => ({
  ...ownImage(context, image),
  name: reading,
})
const mib = 2 ** 20

/** Only one read at a time, in the order of the calls. */
function queue() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }
}

const engineType = (type: RasterSampleType): SampleType => (type === 'float16' ? 'float32' : type)

/** Big-endian samples without gaps, as a tile in the byte order of this machine. */
function nativeTile(area: Area, channels: number, type: RasterSampleType, bytes: Uint8Array): Tile {
  const { x, y, width, height } = area
  const place = { x, y, width, height, channels, stride: width * channels }
  if (type === 'float16') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const data = new Float32Array(bytes.byteLength / 2)
    for (let i = 0; i < data.length; i++) data[i] = halfFloat(view.getUint16(2 * i))
    return { ...place, data }
  }
  swapSampleBytes(bytes, rasterSampleBytes(type))
  return { ...place, data: nativeView(bytes, type) }
}

interface Shape {
  readonly key: string
  readonly width: number
  readonly height: number
  readonly type: RasterSampleType
  readonly place: Place
  readonly components: readonly Component[]
  readonly layout: Layout
  readonly ranges?: readonly Range[]
}

/** The first step of every program. */
function sourceStep(
  { key, width, height, type, place, components, layout, ranges }: Shape,
  stored: Pick<EngineImage, 'compute' | 'tile' | 'forward'>,
  kind: ImageKind | undefined,
): Step {
  const color = /^red,green,blue(?:,alpha)?$/u.test(components.map((item) => item.kind).join())
  const drawn = kind === 'mask' || kind === 'labels'
  if ((drawn && components.length !== 1) || (kind === 'color' && !color))
    throw invalidInput(`This image cannot be read as "${kind}".`)
  const known = kind === 'mask' ? ([[0, 1]] as const) : drawn ? undefined : ranges
  return {
    image: sourceImage({
      ...stored,
      key: kind ? `${key} as ${kind}` : key,
      width,
      height,
      place,
      channels: components.length,
      type: engineType(type),
      kind: kind ?? (color ? 'color' : 'values'),
      ...missingNumbers(components),
      keep: true,
      inputs: [],
      values: [],
      needs: (area) => area,
    }),
    components,
    layout,
    ...(known ? { ranges: known } : {}),
    automatic: [],
    notes: [],
  }
}

/** The markers of all components, when they are plain numbers. */
function missingNumbers(components: readonly Component[]) {
  const missing = [...new Set(components.flatMap((component) => component.missing))].map(Number)
  return missing.length ? { missing } : {}
}

export async function openSource(
  session: Session,
  select: SourceOptions,
  platform: PreviewPlatform,
  decode: PhotoDecode = {},
): Promise<Source> {
  const photo = usesCodec(session, select)
  return photo
    ? photoSource(session, photo, select, platform, decode)
    : nativeSource(session, select)
}

/** 7981 / 3991 is meant to be 2, because the lengths of levels are rounded. */
function meant(full: number, level: number) {
  const near = Math.round(full / level)
  return Math.abs(full - near * level) < near ? near : full / level
}

type Axes = Layout['axes']

function placeOf(
  reference: ScientificSpatialReference | undefined,
  [across, down]: Axes,
  factorX: number,
  factorY: number,
): Place {
  const { crs, pixelToModel: map } = reference ?? {}
  if (crs && map && map[1] === 0 && map[3] === 0) {
    const space = `${crs.authority ?? crs.kind} ${crs.code ?? crs.name ?? ''}`.trim()
    return { space, x: map[2], y: map[5], stepX: map[0], stepY: map[4] }
  }
  const { coordinates: x, unit } = across
  const { coordinates: y } = down
  if (unit && unit === down.unit && x.type === 'linear' && y.type === 'linear')
    return {
      space: unit,
      x: x.origin - x.step / 2,
      y: y.origin - y.step / 2,
      stepX: x.step,
      stepY: y.step,
    }
  return { space: 'pixels', x: 0, y: 0, stepX: factorX, stepY: factorY }
}

async function nativeSource(session: Session, select: SourceOptions): Promise<Source> {
  const dataset = await selectedDataset(session, select)
  const { region: _region, kind, ...choice } = select
  const { request } = selectPlane(session, dataset, choice)
  const { displayAxes, fixedIndices, resolutionLevel } = request
  const { descriptor, storage } = dataset
  const [horizontal, vertical] = displayAxes
  const axis = (id: string, level = resolutionLevel) =>
    resolveScientificAxisAtResolutionLevel(descriptor, id, level)
  const axes: Axes = [axis(horizontal), axis(vertical)]
  const [{ length: width }, { length: height }] = axes
  const fullWidth = axis(horizontal, 0).length
  const fullHeight = axis(vertical, 0).length
  const { sampleType: type, noDataValue } = descriptor
  const reference =
    descriptor.levels.find(({ level }) => level === resolutionLevel)?.spatialReference ??
    descriptor.spatialReference
  const markers = {
    sampleType: type,
    ...(noDataValue === undefined ? {} : { noDataValue }),
    ...(reference ? { spatialReference: reference } : {}),
  }
  const components = descriptor.components.map(({ id, kind, name, unit }, i) => {
    const found = sampleNoData(markers, i)
    const wide = type === 'int64' || type === 'uint64'
    const missing: Markers = wide
      ? [found.exactSample, found.exactSpatial].filter((marker) => marker !== undefined)
      : [found.sample, found.spatial].filter((marker) => !Number.isNaN(marker))
    return {
      id,
      kind,
      missing: [...new Set(missing)],
      ...(name ? { name } : {}),
      ...(unit ? { unit } : {}),
    }
  })
  const factorX = meant(fullWidth, width)
  const factorY = meant(fullHeight, height)
  // A map transform describes the plane of its own two axes only.
  const map = xyAxes(descriptor)
  const mapped = displayAxes.every((id) => map?.includes(id)) ? reference : undefined
  const stored = await storage?.plane({ displayAxes, fixedIndices, resolutionLevel })
  // A reader that does not say how the file is stored may decode a large part for every tile.
  const { maxWorkingBytes } = session.inspection.limits
  const readerBytes = stored ? 0 : Math.min(64 * mib, Math.floor(maxWorkingBytes / 4))
  const plane = { ...request, x: 0, y: 0, width, height }
  const pieces =
    stored === undefined
      ? {
          descriptor,
          readPlane: pieceReader(
            dataset,
            plane,
            session.meter,
            new Budget(readerBytes),
            readerBytes,
          ),
        }
      : dataset
  const alone = queue()
  const read = async (area: Area, signal?: AbortSignal) => {
    const { x, y, width, height } = area
    const bytes = new Uint8Array(width * height * components.length * rasterSampleBytes(type))
    const part = { ...plane, x, y, width, height, ...(signal ? { signal } : {}) }
    await copyNativePlane(pieces, part, bytes, width)
    return nativeTile(area, components.length, type, bytes)
  }
  const white = type === 'uint8' ? 255 : 65535
  const bytesOfColor = type === 'uint8' || type === 'uint16'
  const start = storage && { tiles: storage.counts.tiles, starts: storage.counts.starts }
  const step = sourceStep(
    {
      key: reading,
      width,
      height,
      type,
      components,
      place: placeOf(mapped, axes, factorX, factorY),
      layout: {
        x: 0,
        y: 0,
        scaleX: fullWidth / width,
        scaleY: fullHeight / height,
        factorX,
        factorY,
        axes,
      },
      ...(components[0]?.kind === 'red' && bytesOfColor
        ? { ranges: components.map((): Range => [0, white]) }
        : {}),
    },
    {
      ...(stored ? { tile: stored.tile, forward: stored.forward } : {}),
      compute: (area, _inputs, _values, signal) =>
        stored && !stored.forward ? read(area, signal) : alone(() => read(area, signal)),
    },
    kind,
  )
  return {
    step: () => step,
    turned: false,
    readerBytes,
    ...(stored && storage && start
      ? {
          decoded: () => ({
            tiles: storage.counts.tiles - start.tiles,
            starts: storage.counts.starts - start.starts,
          }),
        }
      : {}),
    async close() {},
  }
}

/** Rows of one step of a decoder that does not say how the file is stored. */
const photoRows = 16

/** The same picture at 1 / `scale` of its size, straight from the decoder. */
function smallerDecoder(decoder: ImageDecoder, scale: 8): ImageDecoder {
  const { storage } = decoder
  const width = Math.ceil(decoder.width / scale)
  const tall = Math.max(1, Math.floor((storage?.tile[1] ?? scale) / scale))
  return {
    width,
    height: Math.ceil(decoder.height / scale),
    pixelFormat: decoder.pixelFormat,
    capabilities: decoder.capabilities,
    ...(storage ? { storage: { ...storage, tile: [width, tall] } } : {}),
    decode: (request) => decoder.decode({ ...request, scaleDenominator: scale }),
  }
}

/**
 * Read a photo in the stored tiles that its decoder states. Most photos can only be decoded from
 * top to bottom, and a tile above the last one starts the decoder again.
 */
async function photoSource(
  session: Session,
  photo: NonNullable<ReturnType<typeof usesCodec>>,
  select: SourceOptions,
  platform: PreviewPlatform,
  { smaller, level, jumps }: PhotoDecode,
): Promise<Source> {
  const { codec, source, metadata } = photo
  const { region: _region, kind, ...choice } = select
  const { signal: lifetime } = select
  if (!codec.createDecoder) throw unsupportedOperation('This codec has no pixel decoder.')
  const plane = await photoPlane(session, photo, choice)
  const { codecLimits } = plane
  const options = { ...plane.decoder, ...(level === undefined ? {} : { resolutionLevel: level }) }
  const full = await codec.createDecoder(source, codecLimits, options)
  const decoder = smaller ? smallerDecoder(full, smaller) : full
  const { orientation } = plane.geometry
  const geometry =
    smaller || level
      ? photoGeometry({ ...metadata, orientation, width: decoder.width, height: decoder.height })
      : plane.geometry
  const { width, height, swap, flipX, flipY } = geometry
  if (decoder.width !== (swap ? height : width) || decoder.height !== (swap ? width : height))
    throw invalidInput('The decoded picture does not match its header')
  // XYZ colors need conversion before their channels mean anything. Keep all other samples.
  const colors = pixelStorage(decoder.pixelFormat)
  const convert = colors.layout === 'planar' || /^(?:xyz|y)f32$/u.test(decoder.pixelFormat)
  const format = convert ? normalizedPixelFormat(decoder.pixelFormat) : decoder.pixelFormat
  const storage = pixelStorage(format)
  const type = sampleType(storage)
  const { channels } = storage
  const rowBytes = decoder.width * channels * storage.bytesPerSample
  const { tile = [decoder.width, photoRows], forward = true } = decoder.storage ?? {}
  const counter = { tiles: 0, starts: 0 }
  // The first row that the decoder gives, and the next one.
  let top = 0
  let position = 0
  let rows: AsyncGenerator<PixelBlock> | undefined
  let block: PixelBlock | undefined

  async function stop() {
    const active = rows
    block?.release?.()
    block = undefined
    rows = undefined
    top = position = 0
    await active?.return(undefined)
  }
  function decode(area: Area, signal: AbortSignal | undefined) {
    const { width, height } = area
    const part = height < decoder.height || width < decoder.width ? area : {}
    const pixels = decoder.decode({
      ...part,
      counter,
      runtime: platform.runtime,
      ...(signal ? { signal } : {}),
    })
    const converted = convert ? normalizePixelBlocks(pixels, decoder.pixelFormat, options) : pixels
    return orderedPixelBlocks(converted, width, height, format, signal)
  }
  const whole = { x: 0, y: 0, width: decoder.width, height: decoder.height }
  /** The rows from `area.y`, from the decoder that is running when it has not passed them. */
  async function readBelow(area: Area, signal?: AbortSignal) {
    const bytes = new Uint8Array(area.height * rowBytes)
    try {
      if (area.y < position) await stop()
      if (jumps && decoder.capabilities.regionDecode && area.y > position + area.height) {
        await stop()
        top = area.y
        position = top
      }
      rows ??= decode({ ...whole, y: top, height: decoder.height - top }, lifetime)
      while (position < area.y + area.height) {
        if (!block) {
          throwIfAborted(signal)
          const next = await rows.next()
          if (next.done) throw invalidInput('Incomplete pixel rows')
          block = next.value
        }
        const { height, stride, data } = block
        const y = top + block.y
        const end = Math.min(y + height, area.y + area.height)
        for (let row = Math.max(position, area.y); row < end; row++) {
          const from = (row - y) * stride
          bytes.set(data.subarray(from, from + rowBytes), (row - area.y) * rowBytes)
        }
        position = Math.max(position, end)
        if (position < y + height) break
        block.release?.()
        block = undefined
      }
    } catch (error) {
      await stop()
      throw error
    }
    return nativeTile(area, channels, type, bytes)
  }
  /** Any rectangle, for files whose tiles can be decoded alone. */
  async function readPart(area: Area, signal?: AbortSignal) {
    const across = area.width * channels * storage.bytesPerSample
    const bytes = new Uint8Array(area.height * across)
    for await (const block of decode(area, signal)) {
      const { y, height, stride, data } = block
      for (let row = 0; row < height; row++)
        bytes.set(data.subarray(row * stride, row * stride + across), (y + row) * across)
      block.release?.()
    }
    return nativeTile(area, channels, type, bytes)
  }

  const alone = queue()
  const kinds =
    channels === 1
      ? (['intensity'] as const)
      : (['red', 'green', 'blue', 'alpha'] as const).slice(0, channels)
  const axis = (id: string, length: number): ScientificAxisDescriptor => ({
    id,
    length,
    kind: 'space',
    coordinates: { type: 'index' },
  })
  const upright = { scaleX: 1, scaleY: 1, factorX: 1, factorY: 1, x: 0, y: 0 }
  const place = { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 }
  const stored = sourceStep(
    {
      key: reading,
      width: decoder.width,
      height: decoder.height,
      type,
      place,
      components: kinds.map((kind) => ({ id: kind, kind, missing: [] })),
      layout: { ...upright, axes: [axis('x', decoder.width), axis('y', decoder.height)] },
      ranges: photoRanges(decoder, storage),
    },
    {
      tile,
      forward,
      compute: (area, _inputs, _values, signal) =>
        forward ? alone(() => readBelow(area, signal)) : readPart(area, signal),
    },
    kind,
  )
  const turned = forward && (swap || flipY)
  return {
    turned,
    stored,
    regions: decoder.capabilities.regionDecode,
    readerBytes: 0,
    ...(decoder.storage ? { decoded: () => counter } : {}),
    close: stop,
    step(band) {
      if (!swap && !flipX && !flipY) return stored
      const { image } = stored
      const { forward: _forward, tile: _tile, ...shape } = image
      return {
        ...stored,
        layout: { ...upright, axes: [axis('x', width), axis('y', height)] },
        image: sourceImage({
          ...shape,
          key: `${image.key} turned`,
          width,
          height,
          // Every tile needs all rows of the file, so the tiles are as large as memory allows.
          ...(turned ? { tile: [width, Math.ceil(height * band)] } : {}),
          inputs: [image],
          needs: (area) => geometry.stored(area),
          compute(area, [tile]) {
            if (!tile) throw invalidInput('A turned photo needs its stored pixels')
            const output = blankTile(image, area)
            const { buffer } = output.data
            orient(tile, area, geometry, new Uint8Array(buffer))
            return output
          },
        }),
      }
    },
  }
}
