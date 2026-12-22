import type { Area, EngineImage, ImageKind, Place, SampleType, Tile } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { halfFloat } from '../float16.ts'
import type { Session } from '../inspect/inspect.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { RasterSampleType } from '../raster.ts'
import { rasterSampleBytes } from '../raster.ts'
import { swapSampleBytes } from '../sample-bytes.ts'
import { mainDatasetIndex } from '../scientific/names.ts'
import { nativeView } from '../scientific/native-view.ts'
import type { Inside } from './definitions.ts'
import {
  type Component,
  type Context,
  eachPlane,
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

export interface SourceOptions extends Omit<SelectionOptions, 'at'> {
  /** What the samples mean, when the file does not say it: a mask, or numbered objects. */
  readonly kind?: ImageKind
  /** Keep one value of each pixel, as the `component` block does. */
  readonly component?: number
  /** Use the numbers that the file stores, not the values that they stand for. */
  readonly stored?: boolean
  /** One index for each axis. `all` opens every plane of one axis, for `project`. */
  readonly at?: Readonly<Record<string, number | 'all'>>
}

export type PlaneSelection = SelectionOptions & Pick<SourceOptions, 'kind' | 'stored'>

/** One plane to read, and the axis whose planes are all read. */
export function planeChoice({ at, ...select }: SourceOptions): {
  readonly select: PlaneSelection
  readonly all?: string
} {
  if (!at) return { select }
  const one: Record<string, number> = {}
  const all: string[] = []
  for (const [axis, index] of Object.entries(at)) {
    if (index === 'all') all.push(axis)
    one[axis] = index === 'all' ? 0 : index
  }
  if (all.length > 1) throw invalidInput(`Set only one of ${all.join(' and ')} to "all".`)
  const [axis] = all
  return { select: { ...select, at: one }, ...(axis === undefined ? {} : { all: axis }) }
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
export const sourceImage = (image: Omit<EngineImage, 'name'>, inside?: Inside): EngineImage => ({
  ...ownImage(openContext(inside), image),
  name: 'source',
})
const _mib = 2 ** 20

/** Only one read at a time, in the order of the calls. */
export function queue() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }
}

export const engineType = (type: RasterSampleType): SampleType =>
  type === 'float16' ? 'float32' : type

/** Big-endian samples without gaps, as a tile in the byte order of this machine. */
export function nativeTile(
  area: Area,
  channels: number,
  type: RasterSampleType,
  bytes: Uint8Array,
): Tile {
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
export function sourceStep(
  { key, width, height, type, place, components, layout, ranges, inside }: Shape,
  stored: Pick<EngineImage, 'compute' | 'tile' | 'forward' | 'ahead' | 'missing' | 'scratch'>,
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

/** Ordinary pictures of a TIFF or JP2 also open as stored samples when a plane is requested. */
export function usesCodec({ opened }: Session, { at, axes, channel, level }: SelectionOptions) {
  if (opened.kind !== 'image') return
  const plane = at || axes || channel !== undefined || level !== undefined
  if (!plane) return opened
  if (opened.native) return
  throw invalidInput('Use a frame and an optional crop for an ordinary image')
}

export async function openSource(
  session: Session,
  options: SourceOptions,
  settings: SourceSettings,
  decode: PhotoDecode = {},
): Promise<Source> {
  const { select, all } = planeChoice(options)
  const photo = usesCodec(session, select)
  if (photo) {
    const { photoSource } = await import('./photo-source.ts')
    return photoSource(session, photo, select, settings, decode)
  }
  const { nativeSource } = await import('./native-source.ts')
  const source = await nativeSource(session, select, settings, all)
  const [first] = await storedComponents(session, select)
  if (!first?.whiteIsZero) return source
  return { ...source, step: (band) => eachPlane(source.step(band), whiteIsZero) }
}

/** What a reader says about the samples. A codec that reads its own file says it another way. */
async function storedComponents(session: Session, select: SelectionOptions) {
  const { opened } = session
  if (opened.kind === 'image' && opened.codec.format !== 'tiff') return []
  const document = opened.kind === 'native' ? opened.document : await opened.native?.open()
  const { datasets = [] } = document ?? {}
  const descriptor = datasets[select.dataset ?? mainDatasetIndex(datasets) ?? 0]?.descriptor
  if (!descriptor) return []
  if ('components' in descriptor) return descriptor.components
  // The summary of a geo file describes its grid only.
  const { selectedDataset } = await import('../inspect/selection.ts')
  return (await selectedDataset(session, select)).descriptor.components
}

/** The numbers stay as they are. Pictures of them show small values bright. */
export function whiteIsZero(step: Step): Step {
  const { components, image, notes } = step
  if (image.kind === 'mask' || image.kind === 'labels') return step
  return {
    ...step,
    components: components.map((item, i) => (i ? item : { ...item, whiteIsZero: true })),
    notes: [...notes, '0 is white in this file. Larger numbers are darker.'],
  }
}

/** Said when a file holds more images than the one that is used, and nobody chose it. */
export const planeAdvice = (
  axes: readonly { readonly key: string; readonly length: number }[],
) => ({
  kind: 'plane' as const,
  text: `The file has ${axes.map(({ key, length }) => `${length} positions along ${key}`).join(' and ')}, and none was chosen. This is position 0. Choose one with "at", such as { "${axes[0]?.key}": 1 }.`,
})
