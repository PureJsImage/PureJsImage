import type { Markers } from '../blocks/shared/window.ts'
import { arrays, blankTile, copyTile, part, pixelBytes } from '../engine/tile.ts'
import { nextTurn } from '../engine/turn.ts'
import type { Area, EngineImage, Tile } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { transfer } from '../geometry-storage.ts'
import type { TemporaryStore } from '../runtime.ts'
import { halfOf, halfType, halve } from './halve.ts'

/** Rows of the first image that are read at once. Also the side of a block in a temporary file. */
export const stripRows = 256
/** A strip gives whole rows of this many smaller copies. */
const wholeCopies = Math.log2(stripRows)

export type Shape = Pick<EngineImage, 'width' | 'height' | 'channels' | 'type' | 'kind'>

/** Each copy is half of the one before it. The first one is the image itself. */
export function copyShapes(
  { width, height, channels, kind, type }: Shape,
  count: number,
): readonly Shape[] {
  const shapes = [{ width, height, channels, kind, type }]
  for (let i = 1; i <= count; i++) {
    width = halfOf(width)
    height = halfOf(height)
    type = halfType({ kind, type })
    shapes.push({ width, height, channels, kind, type })
  }
  return shapes
}

const bytesOf = (shape: Shape) => shape.width * shape.height * pixelBytes(shape)

/** Finished copies. Parts are written in any order and read as soon as they are there. */
export interface CopyStore {
  write(copy: number, tile: Tile): void | Promise<void>
  read(copy: number, area: Area): Tile | Promise<Tile>
  close(): Promise<void>
}

export function memoryStore(shapes: readonly (Shape | undefined)[]): CopyStore {
  const copies = shapes.map((shape): Tile | undefined => {
    if (!shape) return undefined
    const { width, height, channels, type } = shape
    const data = new arrays[type](width * height * channels)
    return { x: 0, y: 0, width, height, channels, stride: width * channels, data }
  })
  const all = (copy: number) => {
    const tile = copies[copy]
    if (!tile) throw invalidInput('There is no such copy')
    return tile
  }
  return {
    write: (copy, tile) => copyTile(tile, all(copy)),
    read: (copy, area) => part(all(copy), area),
    async close() {
      copies.length = 0
    },
  }
}

/**
 * Blocks of 256 x 256 pixels, one after the other, so that a tile needs one read. When a write
 * fails, everything moves into the store that `recover` makes, or `recover` throws.
 */
export function fileStore(
  shapes: readonly (Shape | undefined)[],
  file: TemporaryStore,
  recover: () => CopyStore,
): CopyStore {
  const side = stripRows
  let end = 0
  const places = shapes.map((shape) => {
    const start = end
    if (shape) end += bytesOf(shape)
    return { shape, start }
  })
  const label = 'View'
  /** The pieces of an area in each block: whole rows of a block follow each other in the file. */
  function* pieces(copy: number, area: Area) {
    const { shape, start } = places[copy] ?? {}
    if (!shape || start === undefined) throw invalidInput('There is no such copy')
    const pixel = pixelBytes(shape)
    for (let top = Math.floor(area.y / side) * side; top < area.y + area.height; top += side) {
      const tall = Math.min(side, shape.height - top)
      const y = Math.max(top, area.y)
      const height = Math.min(top + tall, area.y + area.height) - y
      for (let x = Math.floor(area.x / side) * side; x < area.x + area.width; x += side) {
        const width = Math.min(side, shape.width - x)
        const position = start + (top * shape.width + x * tall + (y - top) * width) * pixel
        yield { shape, position, bytes: width * height * pixel, area: { x, y, width, height } }
      }
    }
  }
  const pack = ({ type, channels }: Shape, bytes: ArrayBuffer, area: Area): Tile => ({
    ...area,
    channels,
    stride: area.width * channels,
    data: new arrays[type](bytes),
  })
  const written: (readonly [copy: number, area: Area])[] = []
  let memory: CopyStore | undefined
  async function toMemory(error: unknown) {
    let store: CopyStore
    try {
      store = recover()
    } catch {
      throw error
    }
    for (const [copy, area] of written) await store.write(copy, await read(copy, area))
    memory = store
    return store
  }
  async function read(copy: number, area: Area) {
    const found: Tile[] = []
    let shape: Shape | undefined
    for (const piece of pieces(copy, area)) {
      const data = new ArrayBuffer(piece.bytes)
      await transfer(label, file, 'read', new Uint8Array(data), piece.position)
      shape = piece.shape
      found.push(pack(shape, data, piece.area))
    }
    const [first] = found
    if (!shape || !first) throw invalidInput('A tile needs pixels')
    if (found.length === 1 && first.width === area.width) return first
    const all = blankTile(shape, area)
    for (const tile of found) copyTile(tile, all)
    return all
  }
  return {
    async write(copy, tile) {
      if (memory) return memory.write(copy, tile)
      try {
        for (const { shape, position, bytes, area } of pieces(copy, tile)) {
          const data = new ArrayBuffer(bytes)
          copyTile(tile, pack(shape, data, area))
          await transfer(label, file, 'write', new Uint8Array(data), position)
        }
        const { x, y, width, height } = tile
        written.push([copy, { x, y, width, height }])
      } catch (error) {
        await (await toMemory(error)).write(copy, tile)
      }
    },
    read: (copy, area) => (memory ? memory.read(copy, area) : read(copy, area)),
    async close() {
      await memory?.close()
      await file.close()
    },
  }
}

type Read = (area: Area, signal: AbortSignal) => Promise<Tile>

export interface CopyOptions {
  readonly image: EngineImage
  readonly markers: readonly Markers[]
  /** Smaller copies to make. */
  readonly count: number
  /** The first copy to keep. 0 is the image itself, for a decoder that cannot go back. */
  readonly first: number
  readonly read: Read
  /** A second decoder of the same rows that can start far down. */
  readonly jump?: Read
  readonly open: (shapes: readonly (Shape | undefined)[], bytes: number) => Promise<CopyStore>
  /** Called when all copies are made. */
  readonly made?: () => void
}

interface Waiting {
  readonly first: number
  readonly last: number
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

/**
 * Smaller copies of an image, made in one pass. The pass starts when the first tile is wanted. A
 * tile waits only for its own rows, and rows that somebody waits for are read first.
 */
export class Copies {
  readonly shapes: readonly Shape[]
  /** What the copies take in memory or on disk. */
  readonly bytes: number
  readonly #options: CopyOptions
  readonly #kept: readonly (Shape | undefined)[]
  readonly #strips: number
  readonly #done: Uint8Array
  readonly #waiting: Waiting[] = []
  readonly #stop = new AbortController()
  #left: number
  /** The strip that each decoder gives next. */
  #next = 0
  #jumped = -1
  #store: CopyStore | undefined
  #running: Promise<void> | undefined
  #failure: { readonly error: unknown } | undefined

  constructor(options: CopyOptions) {
    const { image, count, first } = options
    this.#options = options
    this.shapes = copyShapes(image, count)
    this.#kept = this.shapes.map((shape, i) => (i < first ? undefined : shape))
    this.bytes = this.#kept.reduce((sum, shape) => sum + (shape ? bytesOf(shape) : 0), 0)
    this.#strips = Math.ceil(image.height / stripRows)
    this.#left = this.#strips
    this.#done = new Uint8Array(this.#strips)
  }

  /** True while the pass runs. */
  get busy() {
    return this.#running !== undefined && !this.#failure
  }

  /** Make room for the copies. Nothing is decoded before a tile is wanted. */
  async open() {
    this.#store = await this.#options.open(this.#kept, this.bytes)
  }

  /** Resolves when an area can be read. Leaving does not stop the pass. */
  async ready(copy: number, { y, height }: Area, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const small = copy > wholeCopies
    const first = small ? 0 : Math.floor((y * 2 ** copy) / stripRows)
    const last = small
      ? this.#strips - 1
      : Math.min(this.#strips - 1, Math.floor(((y + height) * 2 ** copy - 1) / stripRows))
    if (small ? !this.#left && !this.#running : this.#missing(first, last) < 0) return
    if (this.#failure) throw this.#failure.error
    this.start()
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        const at = this.#waiting.indexOf(waiting)
        if (at >= 0) this.#waiting.splice(at, 1)
        reject(signal?.reason)
      }
      const end = () => signal?.removeEventListener('abort', leave)
      const waiting: Waiting = {
        first,
        // Copies below the size of a strip are ready when everything is.
        last: small ? this.#strips : last,
        resolve() {
          end()
          resolve()
        },
        reject(error) {
          end()
          reject(error)
        },
      }
      signal?.addEventListener('abort', leave, { once: true })
      this.#waiting.push(waiting)
    })
  }

  async read(copy: number, area: Area, signal?: AbortSignal): Promise<Tile> {
    await this.ready(copy, area, signal)
    if (!this.#store) throw invalidInput('The copies are closed')
    return this.#store.read(copy, area)
  }

  start(defer = false) {
    this.#running ??= this.#run(defer)
      .catch((error: unknown) => {
        this.#failure = { error }
        for (const { reject } of this.#waiting.splice(0)) reject(error)
      })
      .finally(() => {
        this.#running = this.#failure ? Promise.resolve() : undefined
        if (!this.#failure) this.#wake(true)
      })
  }

  /** The first strip of a range that is not there yet. */
  #missing(first: number, last: number) {
    for (let strip = first; strip <= Math.min(last, this.#strips - 1); strip++)
      if (!this.#done[strip]) return strip
    return -1
  }

  /** Which strip is read next, and by which decoder. */
  #choose() {
    const { image, jump } = this.#options
    const newest = this.#waiting.at(-1)
    const wanted = newest ? this.#missing(newest.first, newest.last) : -1
    if (!image.forward)
      return { strip: wanted < 0 ? this.#missing(0, this.#strips) : wanted, jump: undefined }
    const strip = this.#missing(this.#next, this.#strips)
    // Rows above a jump are only unpacked, which takes about half as long as decoding them.
    const far = wanted > 2 * Math.max(1, this.#next) && wanted > this.#next + 1
    if (jump && wanted >= 0 && (far || wanted === this.#jumped)) return { strip: wanted, jump }
    return { strip, jump: undefined }
  }

  async #run(defer: boolean) {
    // A pending pass counts as busy so closing the view can cancel it
    if (defer) await nextTurn()
    const { image, read, markers, made } = this.#options
    const { signal } = this.#stop
    while (this.#left) {
      signal.throwIfAborted()
      const { strip, jump } = this.#choose()
      const y = strip * stripRows
      const height = Math.min(stripRows, image.height - y)
      const tile = await (jump ?? read)({ x: 0, y, width: image.width, height }, signal)
      if (jump) this.#jumped = strip + 1
      else this.#next = strip + 1
      await this.#write(tile, 0, Math.min(this.shapes.length - 1, wholeCopies), markers)
      this.#done[strip] = 1
      this.#left--
      this.#wake(false)
    }
    // Copies with less than one row for each strip are made from the last one that has them.
    const last = this.shapes[wholeCopies]
    if (last && this.#store && this.shapes.length > wholeCopies + 1) {
      const tile = await this.#store.read(wholeCopies, { x: 0, y: 0, ...last })
      await this.#write({ ...tile, y: 0 }, wholeCopies, this.shapes.length - 1, markers)
    }
    made?.()
  }

  /** Store a tile of one copy, and the smaller ones made from it. */
  async #write(tile: Tile, from: number, to: number, markers: readonly Markers[]) {
    let last = tile
    if (!from && this.#kept[0]) await this.#store?.write(0, last)
    for (let copy = from + 1; copy <= to; copy++) {
      const shape = this.shapes[copy - 1]
      if (!shape) return
      last = halve(shape, copy > 1 && shape.kind === 'mask' ? [] : markers, last)
      if (this.#kept[copy]) await this.#store?.write(copy, last)
    }
  }

  #wake(complete: boolean) {
    for (const waiting of [...this.#waiting]) {
      const { first, last, resolve } = waiting
      if (last >= this.#strips ? !complete : this.#missing(first, last) >= 0) continue
      this.#waiting.splice(this.#waiting.indexOf(waiting), 1)
      resolve()
    }
  }

  async close(reason: unknown) {
    this.#stop.abort(reason)
    await this.#running
    this.#failure ??= { error: reason }
    const store = this.#store
    this.#store = undefined
    await store?.close()
  }
}
