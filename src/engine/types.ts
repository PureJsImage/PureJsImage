/** The two parts of the engine. See docs/architecture/image-programs.md, "One engine". */

export interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type Samples =
  | Uint8Array
  | Uint16Array
  | Uint32Array
  | Int8Array
  | Int16Array
  | Int32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array

export type SampleType =
  | 'uint8'
  | 'uint16'
  | 'uint32'
  | 'int8'
  | 'int16'
  | 'int32'
  | 'float32'
  | 'float64'
  | 'int64'
  | 'uint64'

/** The kind decides which blocks accept an image, how it is drawn and how it is made smaller. */
export type ImageKind = 'color' | 'values' | 'mask' | 'labels'

export interface Tile extends Area {
  readonly channels: number
  /** Elements from one row to the next. `data[0]` is the first sample of the area. */
  readonly stride: number
  readonly data: Samples
}

/** Where an image lies. Two images fit when space and step agree. */
export interface Place {
  /** A coordinate system, a physical unit, or `pixels` when the file has neither. */
  readonly space: string
  /** Outer corner of the first pixel. */
  readonly x: number
  readonly y: number
  readonly stepX: number
  readonly stepY: number
}

export interface ImageShape {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly type: SampleType
  readonly kind: ImageKind
  readonly place: Place
  /** Markers of missing samples. NaN is always missing. */
  readonly missing?: readonly number[]
}

/** Answers any rectangle. */
export interface EngineImage extends ImageShape {
  /** Source, selection and every step so far. Equal keys mean equal samples. */
  readonly key: string
  readonly name: string
  /** Store tiles. True only when computing costs more than copying. */
  readonly keep: boolean
  /** The shape in which the file stores its pixels. A source without it is not known. */
  readonly tile?: readonly [width: number, height: number]
  /** Tiles can only be decoded from top to bottom. Going back means decoding again. */
  readonly forward?: boolean
  /** Tiles that such a decoder also decodes below the last one it gives. */
  readonly ahead?: number
  /** Bytes that `compute` allocates for each input pixel, besides its result. A source has none, so its own pixels count. */
  readonly scratch?: number
  readonly inputs: readonly EngineImage[]
  /** Must be finished before the first tile. */
  readonly values: readonly EngineValue[]
  /** An empty area skips this input and supplies an empty tile. */
  needs(area: Area, input: number, values?: readonly unknown[]): Area
  compute(
    area: Area,
    inputs: readonly Tile[],
    values: readonly unknown[],
    signal?: AbortSignal,
  ): Tile | Promise<Tile>
}

/** Receives the tiles of one image in rows, from top to bottom. */
export interface Scan<T> {
  add?(tile: Tile): void | Promise<void>
  finish(): T | Promise<T>
  /** Called instead of `finish` when the result is no longer wanted. */
  stop?(): void
}

/** Needs one pass over a whole image: a level, a table or an output file. */
export interface EngineValue<T = unknown> {
  readonly key: string
  readonly name: string
  readonly needs: readonly EngineValue[]
  readonly image?: EngineImage
  /** Tile size of the pass. The result never depends on the size of other tiles. */
  readonly block: number
  /** Expected memory. `grow` reports what is needed beyond it. */
  readonly bytes: number
  /**
   * Numbers about the whole image and not about places in it, such as how often each value occurs.
   * A smaller copy gives nearly the same ones, so a viewer finds them once for all zoom levels.
   */
  readonly summary?: boolean
  begin(needs: readonly unknown[], grow: (bytes: number) => void): Scan<T>
  /** Called when nobody needs the finished value any more, also after a failure. */
  drop?(made: T): void
}
