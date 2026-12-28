import { regionArea } from '../blocks/region/kernel.ts'
import { orient } from '../blocks/shared/orient.ts'
import { planeChoice, type Source, usesCodec } from '../blocks/source.ts'
import type { Opening } from '../blocks/sources.ts'
import {
  type Context,
  cut,
  eachPlane,
  given,
  ownImage,
  ownValue,
  type Step,
  windowOf,
  withoutObjects,
} from '../blocks/step.ts'
import { sourceFacts } from '../codec.ts'
import { arrays, blankTile, copyTile, part } from '../engine/tile.ts'
import type { Area, EngineImage, Tile } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { arrayAxes } from '../inspect/describe-dataset.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import { selectedDataset, selectPlane } from '../inspect/selection.ts'
import { Copies, fileStore, memoryStore, type Shape, stripRows } from './copies.ts'
import { halfOf, halved, widerLayout } from './halve.ts'
import type { OpenFile } from './open-file.ts'

/** The opened image at one size. */
export interface SourceLevel {
  readonly step: Step
  readonly origin: 'stored' | 'reduced'
}
export interface LevelOptions {
  /** How many levels are needed. Each is half of the one before it. */
  readonly count: number
  /** The largest level that will be read. Copies above it are not kept. */
  readonly largest?: number
  readonly store?: 'memory' | 'disk'
  /** The part of the image that is read, in full-resolution pixels. */
  readonly region?: Area | undefined
}
export interface Levels {
  readonly levels: readonly SourceLevel[]
  /** Wait for the rows of smaller copies that an area of an image needs. */
  ready(image: EngineImage, area: Area, signal?: AbortSignal): Promise<void>
  /** Images whose rows are read in strips to make copies, for the memory check. */
  readonly strips: readonly EngineImage[]
  /** What the copies take in memory. */
  memoryBytes(): number
  /** True while copies are being made. */
  busy(): boolean
  close(): Promise<void>
}

const context: Context = { step: 0, block: 'open', images: new Map() }
const mib = 2 ** 20

/** Pixels of a JPEG above which its first small picture is decoded apart. */
const largePhoto = 4_000_000
/** 1 / 8 is three halvings. */
const eighth = 3

interface Stored {
  readonly step: Step
  readonly source: Source
}

const sizeAt = ({ width, height }: Pick<Shape, 'width' | 'height'>, level: number) => {
  for (let i = 0; i < level; i++) [width, height] = [halfOf(width), halfOf(height)]
  return { width, height }
}

const renamed = (image: EngineImage, name: string) => ({ ...image, key: `${image.key} ${name}` })

/**
 * The image of a pass. Nothing is stored when every strip has its own rows of the file. Such a
 * strip is also read in one go, instead of in many small parts side by side.
 */
function passImage(image: EngineImage, level: number): EngineImage {
  const { forward, keep, tile } = image
  const own = forward || (tile && stripRows % tile[1] === 0)
  return { ...renamed(image, `level ${level}`), keep: keep && !own }
}

/** Give a level the exact grid of its place in the row of halves, and a key of its own. */
function placed(step: Step, base: Step, level: number): Step {
  if (!level) return step
  const { width, height } = step.image
  const { place } = base.image
  const factor = 2 ** level
  return {
    ...step,
    layout: widerLayout(base.layout, { width, height }, factor),
    image: {
      ...renamed(step.image, `level ${level}`),
      place: { ...place, stepX: place.stepX * factor, stepY: place.stepY * factor },
    },
  }
}

/** A copy of a photo as it is shown. Copies are made from the rows of the file, before turning. */
function turned(step: Step, orientation: number): Step {
  const { image } = step
  const geometry = photoGeometry({ width: image.width, height: image.height, orientation })
  if (!geometry.swap && !geometry.flipX && !geometry.flipY) return step
  const { width, height, stored } = geometry
  const { tile: _tile, forward: _forward, ...shape } = image
  return {
    ...step,
    image: ownImage(context, {
      ...shape,
      key: `${image.key} turned`,
      width,
      height,
      keep: false,
      inputs: [image],
      values: [],
      needs: stored,
      compute(area, [tile]) {
        if (!tile) throw invalidInput('A turned photo needs its stored pixels')
        const output = blankTile(image, area)
        orient(tile, area, geometry, new Uint8Array(output.data.buffer))
        return output
      },
    }),
  }
}

/** Stored levels that are exact halves, by their place in the row. */
async function storedLevels({ sources }: OpenFile, opening: Opening, base: Step, count: number) {
  const { select: whole } = opening
  const { select } = planeChoice(whole)
  const session = await sources.session(opening)
  const found = new Map<number, Stored>()
  const { width, height } = base.image
  /** The place of a size in the row, when it is an exact one. */
  const levelOf = (size: { width: number; height: number }) => {
    for (let level = 1; level < count; level++) {
      const wanted = sizeAt({ width, height }, level)
      if (wanted.width === size.width && wanted.height === size.height) return level
    }
    return
  }
  const photo = usesCodec(session, select)
  if (photo) {
    // A wavelet level in metadata need not be selectable as a separate picture.
    if (!photo.codec.selection?.resolutionLevels) return found
    const { resolutionLevels = 1 } = photo.metadata
    for (let stored = 1; stored < resolutionLevels; stored++) {
      const source = await sources.another(opening, { level: stored })
      const step = source.step(1)
      const level = levelOf(step.image)
      const fits = level !== undefined && !found.has(level) && step.image.type === base.image.type
      if (level !== undefined && fits && step.image.channels === base.image.channels)
        found.set(level, { step, source })
      else await source.close()
    }
    return found
  }
  const { region: _region, level: first = 0, kind: _kind, ...choice } = select
  const dataset = await selectedDataset(session, choice)
  const { descriptor } = dataset
  const axes = choice.axes ?? (await arrayAxes(descriptor, choice))
  const { request } = selectPlane(session, dataset, { ...choice, ...(axes ? { axes } : {}) })
  const [across, down] = request.displayAxes
  const lengths = (level: number) => {
    const sizes = descriptor.levels.find((item) => item.level === level)?.axisLengths ?? []
    return new Map(sizes.map(({ axisId, length }) => [axisId, length]))
  }
  const full = lengths(first)
  for (const { level: stored } of descriptor.levels) {
    if (stored <= first) continue
    const sizes = lengths(stored)
    const level = levelOf({ width: sizes.get(across) ?? 0, height: sizes.get(down) ?? 0 })
    // A copy that is also smaller along z holds other planes.
    const same = request.fixedIndices.every(({ axisId }) => sizes.get(axisId) === full.get(axisId))
    if (level === undefined || !same || found.has(level)) continue
    const source = await sources.another({ ...opening, select: { ...whole, level: stored } })
    const step = source.step(1)
    const { place } = step.image
    const from = base.image.place
    const near = (a: number, b: number, step: number) => Math.abs(a - b) <= Math.abs(step) / 2
    const here =
      place.space === from.space &&
      near(place.x, from.x, place.stepX) &&
      near(place.y, from.y, place.stepY)
    if (here) found.set(level, { step, source })
    else await source.close()
  }
  return found
}

/** A smaller photo of more bytes is decoded again when a view goes back up. */
const mostKept = 64 * mib

class Whole {
  readonly tile: Tile
  constructor(tile: Tile) {
    this.tile = tile
  }
}

/**
 * `resize` as the first step makes a photo smaller as every other result does. Its rows come from
 * top to bottom, and a view asks for tiles in any order. So the smaller photo is read once and kept.
 */
function withKeptSmaller(step: Step, { image, smaller, onceRead }: Step = step): Step {
  if (!smaller) return step
  const kept: Step['smaller'] = (size, area) => {
    const photo = smaller(size, area)
    if (!photo) return
    const { tile: _tile, forward: _forward, ...shape } = photo
    const { width, height } = size
    const channels = photo.components.length
    const stride = width * channels
    const bytes = stride * height * arrays[photo.type].BYTES_PER_ELEMENT
    if (bytes > mostKept) return photo
    const key = `${image.key}/smaller ${JSON.stringify([size, area])}`
    const all = ownValue(context, {
      key: `${key}:all`,
      needs: [],
      image: ownImage(context, {
        ...photo,
        key,
        width,
        height,
        channels,
        place: image.place,
        keep: true,
        inputs: [],
        values: [],
        needs: (area) => area,
      }),
      block: 256,
      bytes,
      begin() {
        const whole = blankTile({ type: photo.type, channels }, { x: 0, y: 0, width, height })
        return {
          add: (tile) => copyTile(tile, whole),
          finish: () => new Whole(whole),
        }
      },
    })
    return {
      ...shape,
      values: [all],
      compute: (area, _inputs, [found]) => part(given(found, Whole).tile, area),
    }
  }
  return {
    ...step,
    smaller: kept,
    ...(onceRead && { onceRead: [...(step.onceRead ?? []), ...onceRead] }),
  }
}

/** A smaller copy never equals a result, so nothing is decoded again for it. */
const withoutSmaller = ({ smaller: _smaller, ...step }: Step): Step => step

interface Rows {
  /** The image as the decoder gives it. A photo is turned after its copies are made. */
  readonly rows: Step
  readonly orientation: number
  readonly source: Source
  readonly origin: SourceLevel['origin']
}

/** What a view reads from: its file, and the copies that it makes. */
class LevelMaker {
  readonly levels: Step[] = []
  readonly strips: EngineImage[] = []
  memoryBytes = 0
  readonly #file: OpenFile
  readonly #store: 'memory' | 'disk'
  readonly #copies = new Map<EngineImage, readonly [copies: Copies, copy: number]>()
  readonly #closing: (() => Promise<void>)[] = []

  constructor(file: OpenFile, store: 'memory' | 'disk') {
    this.#file = file
    this.#store = store
  }

  onClose(work: () => Promise<void>) {
    this.#closing.push(work)
  }
  async close() {
    for (const work of this.#closing.splice(0).reverse()) await work()
  }

  /** Memory is taken before anything is decoded, so a view is refused at once or it works. */
  #inMemory(shapes: readonly (Shape | undefined)[], bytes: number) {
    const { memory } = this.#file.engine
    try {
      memory.reserve(bytes)
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      // The engine keeps an eighth of its limit free.
      throw tooLarge(((memory.busy + bytes) * 8) / 7, memory.limit, this.#store)
    }
    this.memoryBytes += bytes
    this.onClose(async () => memory.release(bytes))
    return memoryStore(shapes)
  }

  /** One pass over an image gives its smaller copies, up to the one that is `last` halvings below. */
  async copy(
    { rows, orientation }: Pick<Rows, 'rows' | 'orientation'>,
    base: Step,
    {
      level,
      first,
      last,
    }: { readonly level: number; readonly first: number; readonly last: number },
    { jump, made }: { readonly jump?: Source | undefined; readonly made?: () => void } = {},
  ) {
    const file = this.#file
    const { engine } = file
    const { image, components } = rows
    const store = this.#store
    const reader = engine.view(image)
    const second = jump?.stored && engine.view(passImage(renamed(jump.stored.image, 'below'), 0))
    const copies = new Copies({
      image,
      markers: components.map(({ missing }) => missing),
      count: last,
      first,
      read: (area, signal) => {
        file.beginRead()
        return reader.read(area, signal)
      },
      ...(second ? { jump: (area, signal) => second.read(area, signal) } : {}),
      ...(made ? { made } : {}),
      open: async (shapes, bytes) => {
        const opened = store === 'disk' ? await file.input.disk?.(bytes) : undefined
        return opened
          ? fileStore(shapes, opened, () => this.#inMemory(shapes, bytes))
          : this.#inMemory(shapes, bytes)
      },
    })
    this.onClose(async () => {
      await copies.close(file.closed)
      reader.close()
      second?.close()
      await jump?.close()
    })
    this.strips.push(image)
    await copies.open()
    const {
      associated: _associated,
      place: _place,
      tile: _tile,
      forward: _forward,
      ...shape
    } = image
    // Keep the source description, including map direction, units and sample meaning.
    // Results and references to earlier images belong to their original grid.
    const { earlier: _earlier, planes: _planes, ...source } = withoutObjects(rows)
    for (let i = first; i <= last; i++) {
      const size = copies.shapes[i]
      if (!size) throw invalidInput('A copy is missing')
      const copy = ownImage(context, {
        ...shape,
        ...size,
        ...(image.kind === 'mask' && i ? { missing: [Number.NaN] } : {}),
        key: `${image.key}/copy ${i}`,
        place: base.image.place,
        // Copies in memory are read where they are. A tile from a file is kept.
        keep: store === 'disk',
        inputs: [],
        values: [],
        needs: (area) => area,
        compute: (area, _inputs, _values, signal) => copies.read(i, area, signal),
      })
      this.#copies.set(copy, [copies, i])
      const step: Step = {
        ...source,
        ...(jump?.stored?.onceRead && {
          onceRead: [...(rows.onceRead ?? []), ...jump.stored.onceRead],
        }),
        ...windowOf(rows),
        image: copy,
        layout: base.layout,
        ...(image.kind === 'mask' && i
          ? { ranges: [[0, 1]], components: components.map((c) => ({ ...c, missing: [] })) }
          : {}),
      }
      this.levels[level + i] = placed(turned(step, orientation), base, level + i)
    }
    return copies
  }

  busy() {
    for (const [copies] of this.#copies.values()) if (copies.busy) return true
    return false
  }

  async ready(image: EngineImage, area: Area, signal?: AbortSignal) {
    const waits: Promise<void>[] = []
    const visit = (item: EngineImage, needed: Area) => {
      if (!needed.width || !needed.height) return
      const [copies, at] = this.#copies.get(item) ?? []
      if (copies && at !== undefined) waits.push(copies.ready(at, needed, signal))
      else for (const [i, input] of item.inputs.entries()) visit(input, item.needs(needed, i))
    }
    visit(image, area)
    await Promise.all(waits)
  }
}

/**
 * The opened image at each size. A stored level is used where it fits. Between two stored levels,
 * a tile is made from the finer one when it is needed. Below the last one, and for a file that can
 * only be read from top to bottom, one pass makes and keeps all copies.
 */
export async function openLevels(
  file: OpenFile,
  opening: Opening,
  { count, largest = 0, store = 'memory', region: part }: LevelOptions,
): Promise<Levels> {
  const { sources, engine } = file
  const main = sources.source(opening)
  const full = main.step(1)
  const photo = usesCodec(await sources.session(opening), planeChoice(opening.select).select)
  const orientation = photo?.metadata.orientation ?? 1
  const maker = new LevelMaker(file, store)
  const { levels } = maker
  try {
    const stored = await storedLevels(file, opening, full, count)
    for (const { source } of stored.values()) maker.onClose(() => source.close())
    const readerBytes = [...stored.values()].reduce((sum, item) => sum + item.source.readerBytes, 0)
    if (readerBytes) {
      engine.memory.reserve(readerBytes)
      maker.onClose(async () => engine.memory.release(readerBytes))
    }
    const finished = (alone: boolean): Levels => ({
      levels: levels.map((step, level) => {
        let made: Step
        if (level) made = eachPlane(step, withoutSmaller)
        else if (step.planes) made = eachPlane(step, (plane) => withKeptSmaller(plane))
        // The copy that is read here does not know how the file makes it smaller.
        else made = withKeptSmaller(step, alone ? cutTo(full, part) : full)
        return {
          step: alone ? made : cutTo(made, part),
          origin: level && !stored.has(level) ? 'reduced' : 'stored',
        }
      }),
      strips: maker.strips,
      memoryBytes: () => maker.memoryBytes,
      busy: () => maker.busy(),
      ready: (image, area, signal) => maker.ready(image, area, signal),
      close: () => maker.close(),
    })
    if (full.planes) {
      // Every plane is halved when it is needed. Copies of all of them could be very large.
      levels.push(full)
      for (let level = 1; level < count; level++) {
        const upper = levels[level - 1] ?? full
        const step = stored.get(level)?.step ?? eachPlane(upper, halved)
        levels.push(eachPlane(step, (plane) => placed(plane, full, level)))
      }
      return finished(false)
    }
    // A region of a file without levels is read as if it were the whole image.
    const alone = !stored.size && part !== undefined
    const base = alone ? cutTo(full, part) : full
    const reduced = photo?.codec[sourceFacts]?.decodesEighth
    // A decoder that only goes down cannot serve two readers. This one belongs to the view.
    const source =
      full.image.forward || main.stored?.image.forward
        ? await sources.another(opening, { jumps: alone })
        : main
    if (source !== main) maker.onClose(() => source.close())
    const rowsOf = ({ source, step }: Stored): Rows => ({
      rows: source.stored ?? step,
      orientation: source.stored ? orientation : 1,
      source,
      origin: 'stored',
    })
    const own = new Map<number, Rows>()
    for (const [level, item] of stored) own.set(level, rowsOf(item))
    const first = rowsOf({ source, step: source.step(1) })
    own.set(0, alone ? { ...first, rows: cutRows(first, full, part) } : first)

    const { width, height } = base.image
    // Halves of a turned photo start at its first stored pixel. That can be the last one shown.
    const even = orientation === 1 || !(width % 8 || height % 8)
    if (reduced && !alone && even && width * height > largePhoto && count > eighth) {
      const smaller = await sources.another(opening, { smaller: 8 })
      maker.onClose(() => smaller.close())
      own.set(eighth, { ...rowsOf({ source: smaller, step: smaller.step(1) }), origin: 'reduced' })
    }

    let whenSmall = () => {}
    for (let level = 0; level < count; level = levels.length) {
      const item = own.get(level)
      const next = Math.min(count, ...[...own.keys()].filter((other) => other > level))
      const upper = levels[level - 1]
      if (item && !item.rows.image.forward) {
        const step = level ? stored.get(level)?.step : alone ? cutTo(source.step(1), part) : base
        if (step) levels.push(placed(step, base, level))
      } else if (upper && (next < count || level < largest) && !item) {
        levels.push(placed(halved(upper), base, level))
      } else if (item && next <= largest) {
        // Nobody reads these levels, so they are only described.
        levels.push(level && upper ? placed(halved(upper), base, level) : base)
      } else {
        // A decoder that cannot go back is read once, and what it gives is kept.
        const start = item ? level : level - 1
        const rows = item ?? (upper && { rows: upper, orientation: 1 })
        if (!rows) throw invalidInput('There is no larger level')
        for (let skipped = level; skipped < largest; skipped++) levels.push(base)
        const range = {
          level: start,
          first: Math.max(level, largest) - start,
          last: next - 1 - start,
        }
        const jump =
          item && !level && reduced && !alone && source.regions
            ? await sources.another(opening, { jumps: true })
            : undefined
        const copies = await maker.copy(
          { ...rows, rows: { ...rows.rows, image: passImage(rows.rows.image, start) } },
          base,
          range,
          { jump, ...(level ? { made: () => whenSmall() } : {}) },
        )
        // Give the caller the preview before starting the full-resolution pass
        if (!level && own.has(eighth) && reduced) whenSmall = () => copies.start(true)
      }
    }
    return finished(alone)
  } catch (error) {
    await maker.close()
    throw error
  }
}

/** A rectangle in full-resolution pixels of the source, in an image of any size. */
export function cutTo(step: Step, area: Area | undefined): Step {
  if (!area) return step
  const { x, y, width, height } = area
  const text = [x, y, width, height].join()
  return eachPlane(step, (one) =>
    cut(context, one, `${one.image.key}/region ${text}`, regionArea(one, area)),
  )
}

/** The region in the rows of a photo that is turned when it is shown. */
function cutRows({ rows, orientation, source }: Rows, shown: Step, part: Area): Step {
  if (!source.stored) return cutTo(rows, part)
  const { width, height } = rows.image
  const area = photoGeometry({ width, height, orientation }).stored(regionArea(shown, part))
  return cut(context, rows, `${rows.image.key}/region ${Object.values(area).join()}`, area)
}

/** Why a view must not start, and what helps. */
export function tooLarge(bytes: number, limit: number, store: 'memory' | 'disk') {
  const help =
    store === 'disk'
      ? 'Temporary storage is not available here. A browser offers it to workers only.'
      : 'Set "store" to "disk" to keep smaller copies of the image in a temporary file.'
  return limitExceeded(
    `This view needs at least ${Math.ceil(bytes / mib)} MiB of memory, and ${Math.floor(limit / mib)} MiB are allowed. ${help} You can also open a region, or raise maxWorkingBytes in "limits".`,
  )
}
