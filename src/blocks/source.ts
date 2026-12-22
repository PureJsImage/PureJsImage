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
  pixelStorage,
} from '../pixel.ts'
import { type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import { swapSampleBytes } from '../sample-bytes.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisDescriptor,
  type ScientificSpatialReference,
} from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { nativeView } from '../scientific/native-view.ts'
import { storesSouthFirst } from '../scientific/north-up.ts'
import { sampleNoData } from '../scientific/scalar-no-data.ts'
import type { Inside } from './definitions.ts'
import { photoPlane, photoRanges, sampleType, smallerFormat, usesCodec } from './photo.ts'
import { Budget, pieceReader } from './pieces.ts'
import { RowReader } from './rows.ts'
import { pixelPlace } from './shared/align.ts'
import { orient } from './shared/orient.ts'
import type { Markers } from './shared/window.ts'
import {
  type Component,
  type Context,
  cutAxis,
  type Layout,
  type MapPlace,
  type OtherAxis,
  ownImage,
  type Range,
  type SmallerPhoto,
  type SmallerSize,
  type Step,
} from './step.ts'

/** What the file really decoded, to compare with a plan. */
export interface Decoded {
  readonly tiles: number
  readonly starts: number
}

export interface SourceOptions extends Omit<SelectionOptions, 'at'> {
  /** What the samples mean, when the file does not say it: a mask, or numbered objects. */
  readonly kind?: ImageKind
  /** Keep one value of each pixel, as the `component` block does. */
  readonly component?: number
  /** One index for each axis. `all` opens every plane, for `project` and OME files. */
  readonly at?: Readonly<Record<string, number | 'all'>>
}

type Plane = NormalizedScientificPlaneReadRequest
type PlaneSelection = SelectionOptions & Pick<SourceOptions, 'kind'>

/** One plane to read, and the axes whose planes are all read. */
export function planeChoice({ at, ...select }: SourceOptions): {
  readonly select: PlaneSelection
  readonly all: readonly string[]
} {
  if (!at) return { select, all: [] }
  const one = Object.entries(at).map(([axis, index]) => [axis, index === 'all' ? 0 : index])
  return {
    select: { ...select, at: Object.fromEntries(one) },
    all: Object.keys(at).filter((axis) => at[axis] === 'all'),
  }
}

/** What a source needs to know about the run that it belongs to. */
export interface SourceSettings {
  /** Loaded for a photo only. */
  readonly platform: () => Promise<PreviewPlatform>
  /** The number of the file in this run. */
  readonly file: number
  /** The key of the pixels, from the text that names the plane. Equal keys mean equal samples. */
  readonly keyOf: (plane: string) => string
  /** Images that are open at the same time. They share the memory of readers. */
  readonly count: number
  /** The step that reads this image, when it is a second one. */
  readonly inside?: Inside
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
  /** The smallest stored level whose longer side is at least this long. Omitted for a photo. */
  readonly levelFor?: (side: number) => number
  /** A photo as it lies in the file, before it is turned. */
  readonly stored?: Step
  /** True when a photo can be decoded from any row on. */
  readonly regions?: boolean
  /** True when a smaller band needs less memory. */
  readonly turned: boolean
  /** Bytes that the reader keeps for itself, taken from the working memory. */
  readonly readerBytes: number
  /**
   * What was decoded so far, also for other images of the same file. Omitted when the reader does
   * not say how the file is stored.
   */
  readonly counts?: Decoded
  close(): Promise<void>
}

export const openContext = (inside?: Inside): Context => ({
  step: 0,
  block: 'open',
  images: new Map(),
  ...(inside ? { inside } : {}),
})
/** Counted apart from `open.region`, which copies a part of it. */
const sourceImage = (image: Omit<EngineImage, 'name'>, inside?: Inside): EngineImage => ({
  ...ownImage(openContext(inside), image),
  name: 'source',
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
  readonly inside?: Inside | undefined
}

/** The first step of every program. */
function sourceStep(
  { key, width, height, type, place, components, layout, ranges, inside }: Shape,
  stored: Pick<EngineImage, 'compute' | 'tile' | 'forward' | 'ahead'>,
  kind: ImageKind | undefined,
): Step {
  const color = /^red,green,blue(?:,alpha)?$/u.test(components.map((item) => item.kind).join())
  const drawn = kind === 'mask' || kind === 'labels'
  if ((drawn && components.length !== 1) || (kind === 'color' && !color))
    throw invalidInput(`This image cannot be read as "${kind}".`)
  const known = kind === 'mask' ? ([[0, 1]] as const) : drawn ? undefined : ranges
  const image: Omit<EngineImage, 'name'> = {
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
  }
  return {
    image: sourceImage(image, inside),
    components,
    layout,
    ...(known ? { ranges: known } : {}),
    stored: image.type,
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
  options: SourceOptions,
  settings: SourceSettings,
  decode: PhotoDecode = {},
): Promise<Source> {
  const { select, all } = planeChoice(options)
  const photo = usesCodec(session, select)
  return photo
    ? photoSource(session, photo, select, settings, decode)
    : nativeSource(session, select, settings, all)
}

/** 7981 / 3991 is meant to be 2, because the lengths of levels are rounded. */
function meant(full: number, level: number) {
  const near = Math.round(full / level)
  return Math.abs(full - near * level) < near ? near : full / level
}

type Axes = Layout['axes']

/** The coordinate system of a file that lies on a map. */
function mapOf(reference: ScientificSpatialReference | undefined): MapPlace | undefined {
  if (!reference) return
  const { crs, pixelToModel: map, metadata } = reference
  const { authority, code, kind, name } = crs
  if (kind === 'unknown' && !authority && !name && !map) return
  const wkt = metadata?.wkt
  return {
    ...(authority?.toUpperCase() === 'EPSG' && Number(code) > 0 ? { epsg: Number(code) } : {}),
    ...(typeof wkt === 'string' ? { wkt } : {}),
    straight: map !== undefined && map[1] === 0 && map[3] === 0,
  }
}

/**
 * The grid of a map. A turned map counts along its own rows and columns, in pixels that are
 * `factorX` and `factorY` times smaller than those of `reference`.
 */
function mapPlace(
  reference: ScientificSpatialReference | undefined,
  factorX: number,
  factorY: number,
): Place | undefined {
  const { crs, pixelToModel, pixelInterpretation } = reference ?? {}
  if (!crs || !pixelToModel) return
  const [a, b, c, d, e, f] = pixelToModel
  // Whole numbers are the corners of pixels, or their centers when the samples are points.
  const half = pixelInterpretation === 'pixel-is-point' ? 0.5 : 0
  const space = `${crs.authority ?? crs.kind} ${crs.code ?? crs.name ?? ''}`.trim()
  if (b === 0 && d === 0) return { space, x: c - half * a, y: f - half * e, stepX: a, stepY: e }
  const size = a * e - b * d
  if (!size) return
  return {
    space: `${space} along ${[a / factorX, b / factorY, d / factorX, e / factorY].join(', ')}`,
    x: ((c * e - f * b) / size - half) * factorX,
    y: ((f * a - c * d) / size - half) * factorY,
    stepX: factorX,
    stepY: factorY,
  }
}

/**
 * Axes that count to the east and to the north lie on a map, also when the file names no coordinate
 * system. The grid is missing when the coordinates are not evenly spaced.
 */
function compass([across, down]: Axes):
  | { readonly map: MapPlace; readonly place?: Place }
  | undefined {
  if (across.direction !== 'east' || down.direction !== 'north') return
  const { coordinates: x, unit = '' } = across
  const { coordinates: y, unit: other = '' } = down
  const degrees = [unit, other].every((name) => /^deg/iu.test(name))
  if (x.type !== 'linear' || y.type !== 'linear' || (unit !== other && !degrees))
    return { map: { straight: false } }
  return {
    map: { straight: true },
    place: {
      space: degrees ? 'geographic' : `projected in ${unit || 'an unknown unit'}`,
      x: x.origin - x.step / 2,
      y: y.origin - y.step / 2,
      stepX: x.step,
      stepY: y.step,
    },
  }
}

const placeOfAxes = (axes: Axes) => compass(axes)?.place ?? axisPlace(axes)

/** The grid that both axes measure in one unit. */
function axisPlace([across, down]: Axes): Place | undefined {
  const { coordinates: x, unit } = across
  const { coordinates: y } = down
  if (!unit || unit !== down.unit || /^(?:px|pixels?)$/iu.test(unit)) return
  if (x.type !== 'linear' || y.type !== 'linear') return
  return {
    space: unit,
    x: x.origin - x.step / 2,
    y: y.origin - y.step / 2,
    stepX: x.step,
    stepY: y.step,
  }
}

/**
 * Where a level lies. Its lengths are rounded, so a file can give 59.9925 m for a pixel of twice
 * 30 m. Whole multiples of the full resolution are meant, unless the level starts elsewhere.
 */
function levelPlace(full: Place, own: Place | undefined, factorX: number, factorY: number): Place {
  const apart = (a: number, b: number, step: number) => Math.abs((a - b) / step) > 0.01
  if (
    own &&
    (own.space !== full.space ||
      apart(own.x, full.x, full.stepX) ||
      apart(own.y, full.y, full.stepY))
  )
    return own
  return { ...full, stepX: full.stepX * factorX, stepY: full.stepY * factorY }
}

async function nativeSource(
  session: Session,
  select: PlaneSelection,
  { file, keyOf, count, inside }: SourceSettings,
  all: readonly string[],
): Promise<Source> {
  const dataset = await selectedDataset(session, select)
  const { region: _region, kind, ...choice } = select
  const { request, selection } = selectPlane(session, dataset, choice)
  const { displayAxes, resolutionLevel } = request
  const { descriptor, storage } = dataset
  const [horizontal, vertical] = displayAxes
  const axis = (id: string, level = resolutionLevel) =>
    resolveScientificAxisAtResolutionLevel(descriptor, id, level)
  const axes: Axes = [axis(horizontal), axis(vertical)]
  const [{ length: width }, { length: height }] = axes
  const fullWidth = axis(horizontal, 0).length
  const fullHeight = axis(vertical, 0).length
  const { sampleType: type, noDataValue } = descriptor
  const referenceAt = (at: number) =>
    descriptor.levels.find(({ level }) => level === at)?.spatialReference ??
    (at === resolutionLevel ? descriptor.spatialReference : undefined)
  const reference = referenceAt(resolutionLevel)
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
  const usual = xyAxes(descriptor)
  const mapped = displayAxes.every((id) => usual?.includes(id))
  const map =
    (mapped ? mapOf(reference ?? descriptor.spatialReference) : undefined) ?? compass(axes)?.map
  const southFirst = storesSouthFirst(descriptor, displayAxes, resolutionLevel)
  const placeAt = (level: number, factorX = 1, factorY = 1) => {
    const own = descriptor.levels.find((item) => item.level === level)?.spatialReference
    const map = own ? mapPlace(own, factorX, factorY) : mapPlace(descriptor.spatialReference, 1, 1)
    return (
      (mapped ? map : undefined) ?? placeOfAxes([axis(horizontal, level), axis(vertical, level)])
    )
  }
  const full = placeAt(0) ?? pixelPlace(file, fullWidth, fullHeight)
  const place = levelPlace(full, placeAt(resolutionLevel, factorX, factorY), factorX, factorY)
  const white = type === 'uint8' ? 255 : 65535
  const bytesOfColor = type === 'uint8' || type === 'uint16'
  // A reader that does not say how the file is stored may decode a large part for every tile.
  const { maxWorkingBytes } = session.inspection.limits
  const pieceBytes = Math.min(64 * mib, Math.floor(maxWorkingBytes / 4 / count))
  const budget = new Budget(pieceBytes)
  const alone = queue()

  /** One plane. A tile of it is read when the engine asks for it. */
  async function planeStep(fixedIndices: Plane['fixedIndices']) {
    const stored = await storage?.plane({ displayAxes, fixedIndices, resolutionLevel })
    const plane = { ...request, fixedIndices, x: 0, y: 0, width, height }
    let pieces: ReturnType<typeof pieceReader> | undefined
    function reader() {
      if (stored) return dataset
      if (!pieces) {
        // Give back the pieces of the plane before this one.
        budget.release()
        pieces = pieceReader(dataset, plane, session.meter, budget, pieceBytes)
      }
      return { descriptor, readPlane: pieces }
    }
    const read = async (area: Area, signal?: AbortSignal) => {
      const { x, y, width, height } = area
      const bytes = new Uint8Array(width * height * components.length * rasterSampleBytes(type))
      const part = { ...plane, x, y, width, height, ...(signal ? { signal } : {}) }
      await copyNativePlane(reader(), part, bytes, width)
      return nativeTile(area, components.length, type, bytes)
    }
    const source = sourceStep(
      {
        key: keyOf(JSON.stringify([selection.dataset, displayAxes, fixedIndices, resolutionLevel])),
        width,
        height,
        type,
        components,
        place,
        inside,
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
        ...stored,
        compute: (area, _inputs, _values, signal) =>
          stored && !stored.forward ? read(area, signal) : alone(() => read(area, signal)),
      },
      kind,
    )
    const step: Step = {
      ...source,
      ...(map ? { map } : {}),
      ...(southFirst ? { southFirst } : {}),
    }
    return { step, known: stored !== undefined }
  }

  // A copy that is also smaller along another axis holds other planes.
  const levels = descriptor.levels
    .map(({ level }) => level)
    .filter((level) =>
      request.fixedIndices.every(
        ({ axisId }) => axis(axisId, level).length === axis(axisId).length,
      ),
    )
  const levelFor = (side: number) => {
    let best = resolutionLevel
    let size = Math.max(width, height)
    for (const level of levels) {
      const longer = Math.max(axis(horizontal, level).length, axis(vertical, level).length)
      if (longer >= size || longer < side) continue
      best = level
      size = longer
    }
    return best
  }

  let { step, known } = await planeStep(request.fixedIndices)
  const keys = request.fixedIndices.map(({ axisId }, i) => selection.fixed[i]?.axis ?? axisId)
  for (const key of all)
    if (!keys.includes(key))
      throw invalidInput(
        `There is no axis "${key}" to read completely. Axes: ${keys.join(', ') || 'none besides the two of the image'}.`,
      )
  const others = request.fixedIndices.map(({ axisId, index }, i): OtherAxis => {
    const key = keys[i] ?? axisId
    const whole = axis(axisId)
    if (all.includes(key)) return { key, axis: whole }
    const open = whole.length > 1 && selection.defaults.includes(key)
    return {
      key,
      axis: cutAxis(whole, index, 1),
      ...(open ? { unchosen: whole.length } : {}),
    }
  })
  if (others.length) step = { ...step, others }
  const open = others.filter(({ unchosen }) => unchosen)
  if (open.length) step = { ...step, advice: [planeAdvice(open)] }
  if (all.length) {
    const inFile = (id: string) => descriptor.axes.findIndex((item) => item.id === id)
    const axes = others
      .map(({ key, axis }, i) => ({ key, axis, i }))
      .filter(({ key }) => all.includes(key))
      .sort(
        (a, b) => planeOrder(a.axis) - planeOrder(b.axis) || inFile(a.axis.id) - inFile(b.axis.id),
      )
    let positions = [request.fixedIndices]
    for (const { axis, i } of axes)
      positions = positions.flatMap((fixed) =>
        Array.from({ length: axis.length }, (_, index) =>
          fixed.map((item, at) => (at === i ? { ...item, index } : item)),
        ),
      )
    const steps: Step[] = []
    for (const fixed of positions) {
      const made = await planeStep(fixed)
      steps.push({ ...made.step, others })
      known &&= made.known
    }
    step = { ...step, planes: { axes: axes.map(({ key }) => key), steps } }
  }
  return {
    step: () => step,
    levelFor,
    turned: false,
    readerBytes: known ? 0 : pieceBytes,
    ...(known && storage ? { counts: storage.counts } : {}),
    async close() {},
  }
}

/** Planes follow each other as in most files: time changes last, and depth first. */
const planeOrder = ({ kind }: ScientificAxisDescriptor) =>
  kind === 'time' ? 0 : kind === 'channel' || kind === 'spectral' ? 2 : kind === 'space' ? 3 : 1

/** Said when a file holds more images than the one that is used, and nobody chose it. */
const planeAdvice = (axes: readonly OtherAxis[]) => ({
  kind: 'plane' as const,
  text: `The file has ${axes.map(({ key, unchosen }) => `${unchosen} positions along ${key}`).join(' and ')}, and none was chosen. This is position 0. Choose one with "at", such as { "${axes[0]?.key}": 1 }.`,
})

const photoComponents = (channels: number): Component[] =>
  (channels === 1 ? (['intensity'] as const) : (['red', 'green', 'blue', 'alpha'] as const))
    .slice(0, channels)
    .map((kind) => ({ id: kind, kind, missing: [] }))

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
  select: PlaneSelection,
  { platform, file, keyOf, inside }: SourceSettings,
  { smaller: scale, level, jumps }: PhotoDecode,
): Promise<Source> {
  const { codec, source, metadata } = photo
  const loaded = await platform()
  const { region: _region, kind, ...choice } = select
  const { signal: lifetime } = select
  if (!codec.createDecoder) throw unsupportedOperation('This codec has no pixel decoder.')
  const plane = await photoPlane(session, photo, choice)
  const { codecLimits } = plane
  const options = { ...plane.decoder, ...(level === undefined ? {} : { resolutionLevel: level }) }
  const full = await codec.createDecoder(source, codecLimits, options)
  const decoder = scale ? smallerDecoder(full, scale) : full
  const { orientation } = plane.geometry
  const geometry =
    scale || level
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
  const { tile = [decoder.width, photoRows], forward = true, ahead = 0 } = decoder.storage ?? {}
  const counter = { tiles: 0, starts: 0 }
  function decode(area: Area, signal: AbortSignal | undefined) {
    const { width, height } = area
    const part = height < decoder.height || width < decoder.width ? area : {}
    const pixels = decoder.decode({
      ...part,
      counter,
      runtime: loaded.runtime,
      ...(signal ? { signal } : {}),
    })
    const converted = convert ? normalizePixelBlocks(pixels, decoder.pixelFormat, options) : pixels
    return orderedPixelBlocks(converted, width, height, format, signal)
  }
  const whole = { x: 0, y: 0, width: decoder.width, height: decoder.height }
  const rows = new RowReader(
    rowBytes,
    (y) => decode({ ...whole, y, height: decoder.height - y }, lifetime),
    jumps && decoder.capabilities.regionDecode,
  )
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
  const active = [rows]
  /** The photo pipeline makes a part of the upright photo smaller while it decodes. */
  function smaller({ width, resize }: SmallerSize, area: Area): SmallerPhoto | undefined {
    const format = smallerFormat(codec, decoder.pixelFormat, resize)
    if (!format) return
    const { channels, bytesPerSample } = pixelStorage(format)
    const type = bytesPerSample === 1 ? 'uint8' : 'uint16'
    const input = { codec, source, limits: codecLimits, options, geometry, platform: loaded }
    // The next step of rows that nobody has asked for yet.
    let next = 0
    const rows = new RowReader(width * channels * bytesPerSample, () => {
      next = 0
      counter.starts++
      return (async function* () {
        const { smallerRows } = await import('./smaller-photo.ts')
        yield* smallerRows(input, area, resize, format)
      })()
    })
    active.push(rows)
    return {
      type,
      kind: channels > 1 ? 'color' : 'values',
      tile: [width, photoRows],
      forward: true,
      components: photoComponents(channels),
      ranges: Array.from(
        { length: channels },
        (): Range => [0, bytesPerSample === 1 ? 255 : 65535],
      ),
      compute: (area, _inputs, _values, signal) =>
        alone(async () => {
          const data = await rows.read(area.y, area.height, signal)
          const done = Math.ceil((area.y + area.height) / photoRows)
          counter.tiles += done - next
          next = done
          return nativeTile(area, channels, type, data)
        }),
    }
  }

  const axis = (id: string, length: number): ScientificAxisDescriptor => ({
    id,
    length,
    kind: 'space',
    coordinates: { type: 'index' },
  })
  const upright = { scaleX: 1, scaleY: 1, factorX: 1, factorY: 1, x: 0, y: 0 }
  const place = pixelPlace(file, width, height)
  const read = sourceStep(
    {
      key: keyOf(JSON.stringify(['photo', select.frame ?? 0])),
      inside,
      width: decoder.width,
      height: decoder.height,
      type,
      place,
      components: photoComponents(channels),
      layout: { ...upright, axes: [axis('x', decoder.width), axis('y', decoder.height)] },
      ranges: photoRanges(decoder, storage),
    },
    {
      tile,
      forward,
      ahead,
      compute: (area, _inputs, _values, signal) =>
        forward
          ? alone(async () =>
              nativeTile(area, channels, type, await rows.read(area.y, area.height, signal)),
            )
          : readPart(area, signal),
    },
    kind,
  )
  const { frames = 1 } = photo.metadata
  const first: Step =
    frames > 1 && select.frame === undefined
      ? {
          ...read,
          advice: [
            {
              kind: 'plane',
              text: `The file has ${frames} frames, and none was chosen. This is frame 0. Choose one with "frame".`,
            },
          ],
        }
      : read
  // A mask or numbered objects are no picture, so the pipeline must not blend them.
  const stored = kind === 'mask' || kind === 'labels' ? first : { ...first, smaller }
  const turned = forward && (swap || flipY)
  return {
    turned,
    stored,
    regions: decoder.capabilities.regionDecode,
    readerBytes: 0,
    ...(decoder.storage ? { counts: counter } : {}),
    async close() {
      for (const rows of active) await rows.stop()
    },
    step(band) {
      if (!swap && !flipX && !flipY) return stored
      const { image } = stored
      const { forward: _forward, ahead: _ahead, tile: _tile, ...shape } = image
      return {
        ...stored,
        layout: { ...upright, axes: [axis('x', width), axis('y', height)] },
        image: sourceImage(
          {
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
          },
          inside,
        ),
      }
    },
  }
}
