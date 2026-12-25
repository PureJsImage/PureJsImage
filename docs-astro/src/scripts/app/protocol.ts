// The messages between the page and its workers.
import type { BlockDescription } from 'purejsimage/blocks'
import type { Choice } from 'purejsimage/convert'
import type { Inspection, Inventory, PointResult } from 'purejsimage/inspect'
import type { CiteCalls } from '../cite/work.ts'
import type { PaperCalls } from '../pdf/paper.ts'
import type { PictureCalls } from '../pictures/work.ts'
import type { Pixel, toJson, Values } from './program.ts'

/** A program as plain JSON. The worker checks its blocks and values. */
export type Saved = ReturnType<typeof toJson>

export interface LocalFile {
  readonly name: string
  readonly input: File
}

/** The files of the person, or one address. `primary` names the file to open among several. */
export interface Place {
  readonly files: readonly LocalFile[]
  readonly primary: string
  readonly address?: string
  /** Other files that the program names. */
  readonly inputs: readonly LocalFile[]
}

/** How values are shown. It never changes the values. */
export interface Show {
  readonly palette?: 'grayscale' | 'viridis' | 'magma' | 'plasma' | 'inferno'
  readonly range?: readonly [number, number]
}

export interface Column {
  readonly name: string
  readonly unit?: string
  readonly values: Float64Array | Uint32Array
}
export interface TableData {
  readonly rowCount: number
  readonly columns: readonly Column[]
}

export interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Where a picture lies in the file. */
export interface Placed {
  /** What the picture covers, in pixels of the file. */
  readonly area: Area
  /** The picture runs against the file. A map is stored from south to north, for example. */
  readonly flipX?: true
  readonly flipY?: true
  /** A row of the picture is a column of the file. */
  readonly swapped?: true
}

export interface Picture extends Placed {
  readonly bitmap: ImageBitmap
  /** Pixels of the file under one pixel of the picture. */
  readonly scale: number
  readonly exact: boolean
  readonly kind: 'color' | 'values' | 'mask' | 'labels'
  readonly range?: readonly [number, number]
}

export interface Bars {
  readonly low: number
  readonly step: number
  readonly counts: readonly number[]
}

/** What one step made of a small copy. */
export interface StepResult {
  readonly step: number
  readonly block: string
  readonly used: Values
  readonly found: readonly string[]
  readonly notes: readonly string[]
  readonly picture?: Picture
  readonly small?: ImageBitmap
  readonly kind?: Picture['kind']
  readonly exact?: boolean
  readonly histogram?: Bars
  readonly error?: string
}

export interface Exact {
  /** With every number that was found. */
  readonly program: Saved
  readonly exact: boolean
  readonly report: string
  readonly changes: readonly { readonly code: string; readonly message: string }[]
  readonly picture?: Picture
  readonly table?: TableData
}

export interface Level {
  readonly width: number
  readonly height: number
  readonly columns: number
  readonly rows: number
  readonly scale: number
  readonly exact: boolean
}
export interface Tiles {
  readonly tileSize: number
  readonly levels: readonly Level[]
}

export interface Converted {
  readonly blob: Blob
  readonly width: number
  readonly height: number
  readonly unchanged: boolean
  readonly recipe: Values
  readonly report: string
  readonly changes: Exact['changes']
}

/** A file, opened and described. */
export interface Opened {
  readonly name: string
  readonly inspection: Inspection
  readonly choices?: readonly Extract<Choice, { dataset: number }>[]
  readonly dataset?: number
  /** A first choice of plane, for files that hold several. */
  readonly open: Values
  /** Bytes of all files that belong together. */
  readonly size: number
  readonly companions: readonly string[]
}

export type Request = { readonly signal?: AbortSignal }

/** Every call: what the page asks, the parts that arrive before the end, and the answer. */
export interface Calls extends PictureCalls, PaperCalls, CiteCalls {
  describe: { ask: object; part: never; give: { blocks: readonly BlockDescription[] } }
  scan: { ask: Place; part: never; give: Inventory }
  thumbnail: {
    ask: Place & { readonly dataset?: number }
    part: never
    give: { readonly bitmap?: ImageBitmap; readonly text: string }
  }
  open: { ask: Place & { readonly dataset?: number }; part: never; give: Opened }
  inputs: { ask: { readonly inputs: readonly LocalFile[] }; part: never; give: object }
  trace: {
    ask: {
      readonly program: Saved
      readonly size: number
      /** The step whose picture is wanted. */
      readonly shown: number
      /** Also send a small picture of each step. */
      readonly small: boolean
      readonly show: Show
    }
    part: StepResult
    give: { readonly milliseconds: number }
  }
  exact: {
    ask: {
      readonly program: Saved
      readonly shown: number
      /** What the picture of the shown step is and where it lies, as the trace told. */
      readonly placed?: Placed & Pick<Picture, 'kind'>
      readonly table: boolean
      readonly show: Show
    }
    part: never
    give: Exact
  }
  tiles: { ask: { readonly program: Saved; readonly show: Show }; part: never; give: Tiles }
  tile: {
    ask: { readonly level: number; readonly x: number; readonly y: number }
    part: never
    give: { readonly bitmap: ImageBitmap }
  }
  value: {
    /** The place in the picture, from 0 to 1. */
    ask: Pixel
    part: never
    give: { readonly values: readonly number[]; readonly unit?: string }
  }
  points: {
    ask: { readonly open: Values; readonly points: readonly Pixel[] }
    part: never
    give: { readonly points: readonly PointResult[] }
  }
  convert: {
    ask: { readonly program: Saved; readonly recipe: Values }
    part: never
    give: Converted | { readonly choice: string; readonly suggested?: Values }
  }
  results: {
    ask: { readonly program: Saved }
    part: never
    give: { readonly files: readonly { readonly name: string; readonly blob: Blob }[] }
  }
  look: { ask: { readonly program: Saved }; part: never; give: { readonly blob: Blob } }
}
export type Name = keyof Calls

/**
 * What the worker sends: pixels or a file for every bitmap. WebKit can crash or mix up bitmaps that
 * a worker sends, so the page makes them.
 */
export type Sent<T> = {
  [K in keyof T]: K extends 'bitmap' | 'small'
    ? ImageData | Blob
    : K extends 'picture'
      ? Sent<T[K]>
      : T[K]
}

export type Message =
  | { [K in Name]: { readonly id: number; readonly name: K; readonly ask: Calls[K]['ask'] } }[Name]
  | { readonly id: number; readonly stop: true }

export interface Reply {
  readonly id: number
  readonly part?: unknown
  readonly give?: unknown
  readonly error?: string
}
