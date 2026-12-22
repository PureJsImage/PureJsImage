import { throwIfAborted } from '../abort.ts'
import type { DecoderOptions, ImageDecoder } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { photoGeometry, xyAxes } from '../inspect/describe.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import {
  checkedRegion,
  type SelectionOptions,
  selectedDataset,
  selectPlane,
} from '../inspect/selection.ts'
import type { CropOptions } from '../pipeline.ts'
import {
  normalizedPixelFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  type PixelBlock,
  type PixelStorageDescriptor,
  pixelBytesPerPixel,
  pixelStorage,
} from '../pixel.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { storageCounter } from '../scientific/plane-storage.ts'
import { namedReads } from './definitions.ts'
import { pieceReader } from './pieces.ts'

/** Values shown as black and white. */
export type Range = readonly [black: number, white: number]

/** The one image type that every block receives: a lazy plane with units and a position. */
export interface Grid {
  /** Two axes and one level. Nothing is read until a tile is requested. */
  readonly dataset: ScientificDataset
  readonly axes: readonly [string, string]
  readonly width: number
  readonly height: number
  /** Position of the first pixel in the selected plane, in pixels of the selected level. */
  readonly x: number
  readonly y: number
  /** Full-resolution pixels under one pixel of this grid. */
  readonly scaleX: number
  readonly scaleY: number
  /** Known display range of each component. Omitted for measured samples. */
  readonly ranges?: readonly Range[]
}

export interface Source {
  /** The complete plane. */
  readonly grid: Grid
  /** The rectangle chosen in `open`, in pixels of the selected level. */
  readonly region?: CropOptions
  close(): Promise<void>
}

/** Every buffer outside the tile runtime is reserved here first. */
export class Budget {
  available: number
  /** Give back memory that is only held to save time. */
  release = () => {}
  constructor(bytes: number) {
    this.available = bytes
  }
  reserve(bytes: number) {
    if (bytes > this.available) this.release()
    if (!Number.isSafeInteger(bytes) || bytes > this.available)
      throw limitExceeded(
        `This needs ${bytes.toLocaleString('en-US')} more bytes and ${this.available.toLocaleString('en-US')} are left within maxWorkingBytes.`,
      )
    this.available -= bytes
  }
  async use<T>(bytes: number, work: () => Promise<T>): Promise<T> {
    this.reserve(bytes)
    try {
      return await work()
    } finally {
      this.available += bytes
    }
  }
}

export interface SourceSettings {
  readonly platform: PreviewPlatform
  readonly budget: Budget
  readonly tileSize: number
  /** Rows that all steps together read above and below a tile. */
  readonly margin: number
}

// Some pictures cannot be read once from top to bottom: turned photos, and files whose reader
// decodes a large part for every tile. Hold this much and decode once more for each further part.
const windowBytes = 64 * 1024 * 1024

const capabilities = (axes: readonly [string, string]) =>
  ({
    regionReads: true,
    resolutionLevels: false,
    planeReads: { kind: 'ordered-axis-pairs', pairs: [axes] },
  }) as const

/** Ordinary pictures of a TIFF or JP2 also open as stored samples when a plane is requested. */
export function usesCodec({ opened }: Session, { at, axes, channel, level }: SelectionOptions) {
  if (opened.kind !== 'image') return
  const plane = at || axes || channel !== undefined || level !== undefined
  if (!plane) return opened
  if (opened.native) return
  throw invalidInput('Use a frame and an optional crop for an ordinary image')
}

type Photo = NonNullable<ReturnType<typeof usesCodec>>

export async function photoPlane(
  { inspection }: Session,
  { codec, source, metadata }: Photo,
  select: SelectionOptions,
) {
  const { limits } = inspection
  const { frame = 0, region, signal } = select
  const { frames = 1 } = metadata
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frames)
    throw invalidInput('Choose a frame listed by inspect')
  if (metadata.unsupportedPreview) throw unsupportedOperation(metadata.unsupportedPreview)
  const issue = imageConstraint(metadata, limits)
  if (issue) throw limitExceeded(issue)
  const decoder: DecoderOptions = {
    colorOutput: 'srgb',
    ...(codec.format === 'jpegxl' && metadata.hasAlpha ? { alphaOutput: 'straight' } : {}),
    ...(frames > 1 || metadata.animation ? { frame } : {}),
    ...(signal ? { signal } : {}),
  }
  const codecLimits = imageLimits(limits, codec.format)
  // TIFF pages may carry different sizes and orientation tags.
  const geometry = photoGeometry(
    frame > 0 && codec.format === 'tiff'
      ? await codec.metadata(source, codecLimits, decoder)
      : metadata,
  )
  const crop = checkedRegion(region)
  if (crop && (crop.x + crop.width > geometry.width || crop.y + crop.height > geometry.height))
    throw invalidInput('Crop is outside the displayed image')
  return { geometry, crop, decoder, codecLimits }
}

/** Check the selection against the headers. No pixels are decoded. */
export async function checkSelection(session: Session, select: SelectionOptions) {
  const photo = usesCodec(session, select)
  if (photo) await photoPlane(session, photo, select)
  else selectPlane(session, await selectedDataset(session, select), select)
}

export async function openSource(
  session: Session,
  select: SelectionOptions,
  settings: SourceSettings,
): Promise<Source> {
  const photo = usesCodec(session, select)
  return photo
    ? photoSource(session, photo, select, settings)
    : nativeSource(session, select, settings.budget)
}

/**
 * A reader may return a small view of a large buffer, or padded rows. The tile runtime counts the
 * whole buffer and refuses more bytes than it asked for, so copy the rows of such a block.
 */
async function* packed(blocks: AsyncIterable<RasterBlock>, limit: number) {
  for await (const block of blocks) {
    if (block.data.buffer.byteLength <= limit) {
      yield block
      continue
    }
    const { x, y, width, height, stride, format, data } = block
    const { sampleType, channels, planar } = format
    const rowBytes = width * rasterSampleBytes(sampleType) * (planar ? 1 : channels)
    const planes = planar ? channels : 1
    const from = block.planeStride ?? stride * height
    const planeStride = rowBytes * height
    const copy = new Uint8Array(planes * planeStride)
    for (let plane = 0; plane < planes; plane++)
      for (let row = 0; row < height; row++) {
        const start = plane * from + row * stride
        copy.set(data.subarray(start, start + rowBytes), plane * planeStride + row * rowBytes)
      }
    block.release?.()
    const strides = planar ? { stride: rowBytes, planeStride } : { stride: rowBytes }
    yield { x, y, width, height, ...strides, format, data: copy }
  }
}

async function nativeSource(
  session: Session,
  select: SelectionOptions,
  budget: Budget,
): Promise<Source> {
  const dataset = await selectedDataset(session, select)
  const { request } = selectPlane(session, dataset, select)
  const { displayAxes: axes, resolutionLevel } = request
  const { descriptor: source } = dataset
  const [horizontal, vertical] = axes
  const axis = (id: string, level = resolutionLevel) =>
    resolveScientificAxisAtResolutionLevel(source, id, level)
  const { length: width } = axis(horizontal)
  const { length: height } = axis(vertical)
  const reference =
    source.levels.find(({ level }) => level === resolutionLevel)?.spatialReference ??
    source.spatialReference
  // A map transform only describes the plane of its own two axes. The no-data marker always holds.
  const map = xyAxes(source)
  const {
    pixelToModel: _forward,
    modelToPixel: _inverse,
    bounds: _bounds,
    ...marker
  } = reference ?? {}
  const spatialReference = axes.every((id) => map?.includes(id)) ? reference : marker
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: axes.map((id) => axis(id)),
    sampleType: source.sampleType,
    components: source.components,
    capabilities: capabilities(axes),
    ...(source.noDataValue === undefined ? {} : { noDataValue: source.noDataValue }),
    ...(reference ? { spatialReference } : {}),
  })
  const pixelBytes = rasterSampleBytes(source.sampleType) * source.components.length
  const plane = { ...request, x: 0, y: 0, width, height }
  const stored = await dataset.storage?.plane(plane)
  const read = pieceReader(dataset, plane, session.meter, budget, windowBytes, stored?.tile)
  // Colors have a fixed scale. Measured samples get one from their own values when shown.
  const white = source.sampleType === 'uint8' ? 255 : 65535
  const color =
    source.components[0]?.kind === 'red' && ['uint8', 'uint16'].includes(source.sampleType)
  return {
    grid: {
      dataset: {
        descriptor,
        ...(dataset.storage && stored
          ? { storage: { plane: async () => stored, counts: dataset.storage.counts } }
          : {}),
        readPlane(input) {
          const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(
            descriptor,
            input,
          )
          const area = { ...plane, x, y, width, height, ...(signal ? { signal } : {}) }
          return reading(packed(read(area), width * height * pixelBytes))
        },
      },
      axes,
      width,
      height,
      x: 0,
      y: 0,
      scaleX: axis(horizontal, 0).length / width,
      scaleY: axis(vertical, 0).length / height,
      ...(color ? { ranges: source.components.map((): Range => [0, white]) } : {}),
    },
    ...(select.region ? { region: request } : {}),
    async close() {},
  }
}

// A damaged file is not the fault of the step that asked for its pixels.
const reading = <T>(blocks: AsyncIterable<T>) => namedReads(0, 'open', blocks)

export function sampleType({
  sampleType,
  bytesPerSample,
}: PixelStorageDescriptor): RasterSampleType {
  if (sampleType === 'floating-point')
    return bytesPerSample === 2 ? 'float16' : bytesPerSample === 4 ? 'float32' : 'float64'
  if (sampleType === 'signed-integer') return bytesPerSample === 1 ? 'int8' : 'int16'
  if (bytesPerSample === 1) return 'uint8'
  return bytesPerSample === 2 ? 'uint16' : bytesPerSample === 4 ? 'uint32' : 'uint64'
}

export function photoRanges(
  decoder: ImageDecoder,
  storage: PixelStorageDescriptor,
): readonly Range[] {
  const levels = 2 ** (8 * storage.bytesPerSample)
  return Array.from({ length: storage.channels }, (_, channel): Range => {
    if (storage.sampleType === 'floating-point') return [0, 1]
    if (storage.sampleType === 'signed-integer') return [-levels / 2, levels / 2 - 1]
    const bits = decoder.execution?.sampleBitDepths[channel] ?? 8 * storage.bytesPerSample
    return [0, 2 ** bits - 1]
  })
}

/**
 * Read a photo forward once and keep only a band of rows. An upright photo needs one decode for
 * each pass over its tiles. Reading above the band starts the decoder again.
 */
async function photoSource(
  session: Session,
  photo: Photo,
  select: SelectionOptions,
  { platform, budget, tileSize, margin }: SourceSettings,
): Promise<Source> {
  const { codec, source } = photo
  const { signal } = select
  if (!codec.createDecoder) throw unsupportedOperation('This codec has no pixel decoder.')
  const { geometry, crop, decoder: options, codecLimits } = await photoPlane(session, photo, select)
  const decoder = await codec.createDecoder(source, codecLimits, options)
  const { width, height, swap, flipX, flipY } = geometry
  if (decoder.width !== (swap ? height : width) || decoder.height !== (swap ? width : height))
    throw invalidInput('The decoded picture does not match its header')
  // XYZ colors need conversion before their channels mean anything. Keep all other samples.
  const colors = pixelStorage(decoder.pixelFormat)
  const convert = colors.layout === 'planar' || /^(?:xyz|y)f32$/u.test(decoder.pixelFormat)
  const format = convert ? normalizedPixelFormat(decoder.pixelFormat) : decoder.pixelFormat
  const storage = pixelStorage(format)
  const bytes = pixelBytesPerPixel(format)
  const stride = width * bytes
  const upright = !swap && !flipY
  const rows = Math.min(
    height,
    upright
      ? tileSize + 2 * margin
      : Math.max(tileSize + 4 * margin, Math.floor(windowBytes / stride)),
  )
  budget.reserve(rows * stride)
  const held = new Uint8Array(rows * stride)
  // Display rows from `first` up to `end` are in memory. Row `y` is kept at `y % rows`.
  let first = 0
  let end = 0
  let stored: AsyncGenerator<PixelBlock> | undefined
  let block: PixelBlock | undefined
  // A turned photo needs a pass over the whole file for every read outside the window.
  const counts = storageCounter()
  const partRows = upright ? (decoder.storage?.tile[1] ?? 1) : height

  async function stop() {
    const active = stored
    block?.release?.()
    block = undefined
    stored = undefined
    await active?.return(undefined)
  }
  function start() {
    counts.starts++
    const pixels = decoder.decode({ runtime: platform.runtime, ...(signal ? { signal } : {}) })
    return orderedPixelBlocks(
      convert ? normalizePixelBlocks(pixels, decoder.pixelFormat, options) : pixels,
      decoder.width,
      decoder.height,
      format,
      signal,
    )
  }
  const position = (y: number) => (y % rows) * stride

  async function advance(bottom: number) {
    stored ??= start()
    while (end < bottom) {
      if (!block) {
        const next = await stored.next()
        if (next.done) throw invalidInput('Incomplete pixel rows')
        block = next.value
      }
      const from = (end - block.y) * block.stride
      const to = position(end)
      held.set(block.data.subarray(from, from + stride), to)
      if (flipX) reverse(held.subarray(to, to + stride), bytes)
      end++
      if (end % partRows === 0 || end === height) counts.tiles++
      first = Math.max(first, end - rows)
      if (end === block.y + block.height) {
        block.release?.()
        block = undefined
      }
    }
  }

  // Pass over the whole stored picture and keep the pixels that land in the window.
  async function turn(top: number) {
    first = top
    end = top + rows
    const area = geometry.stored({ x: 0, y: top, width, height: rows })
    for await (const pixels of start()) {
      const { y, height: count, stride: pitch, data } = pixels
      const last = Math.min(y + count, area.y + area.height)
      for (let row = Math.max(y, area.y); row < last; row++) {
        const from = (row - y) * pitch
        for (let column = area.x; column < area.x + area.width; column++) {
          const across = swap ? row : column
          const down = swap ? column : row
          const to =
            position(flipY ? height - 1 - down : down) +
            (flipX ? width - 1 - across : across) * bytes
          for (let b = 0; b < bytes; b++) held[to + b] = data[from + column * bytes + b] ?? 0
        }
      }
      pixels.release?.()
    }
    counts.tiles++
  }

  async function hold(top: number, bottom: number) {
    if (top >= first && bottom <= end) return
    if (bottom - top > rows) throw limitExceeded('A tile is taller than the decoded band.')
    try {
      // Another block may still read `margin` rows above this request.
      if (!upright) return await turn(Math.max(0, Math.min(top - margin, height - rows)))
      if (top < first) {
        await stop()
        first = end = 0
      }
      await advance(bottom)
    } catch (error) {
      first = end = 0
      await stop()
      throw error
    }
  }

  const type = sampleType(storage)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', length: width, kind: 'space', coordinates: { type: 'index' } },
      { id: 'y', length: height, kind: 'space', coordinates: { type: 'index' } },
    ],
    sampleType: type,
    components: (storage.channels === 1
      ? (['intensity'] as const)
      : (['red', 'green', 'blue', 'alpha'] as const).slice(0, storage.channels)
    ).map((kind) => ({ id: kind, kind })),
    capabilities: capabilities(['x', 'y']),
  })
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(input) {
      const { x, y, width, height } = normalizeScientificPlaneReadRequest(descriptor, input)
      throwIfAborted(input.signal)
      await hold(y, y + height)
      const rowBytes = width * bytes
      const data = new Uint8Array(height * rowBytes)
      for (let row = 0; row < height; row++) {
        const from = position(y + row) + x * bytes
        data.set(held.subarray(from, from + rowBytes), row * rowBytes)
      }
      const format = { sampleType: type, channels: storage.channels, planar: false }
      yield { x, y, width, height, stride: rowBytes, format, data }
    },
  }
  return {
    grid: {
      dataset: {
        descriptor,
        storage: { counts, plane: async () => ({ tile: [width, partRows], forward: true }) },
        readPlane: (input) => reading(dataset.readPlane(input)),
      },
      axes: ['x', 'y'],
      width,
      height,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      ranges: photoRanges(decoder, storage),
    },
    ...(crop ? { region: crop } : {}),
    close: stop,
  }
}

function reverse(row: Uint8Array, bytes: number) {
  for (let left = 0, right = row.length - bytes; left < right; left += bytes, right -= bytes)
    for (let b = 0; b < bytes; b++) {
      const value = row[left + b] ?? 0
      row[left + b] = row[right + b] ?? 0
      row[right + b] = value
    }
}
