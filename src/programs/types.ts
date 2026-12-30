import type { OpenSelection, Step } from '../blocks/options.ts'
import type { ImageKind } from '../engine/types.ts'
import type { ImageSink } from '../sink.ts'
import type { EntrySink } from '../writers/entries.ts'

/** The public words shared by `convert`, Blocks, views and the command line. */
export type { ImageKind }

export type PictureFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif'
export type OutputFormat = PictureFormat | 'tiff' | 'cog' | 'npy' | 'ome-tiff' | 'ome-zarr'

/** How values become a picture, and how the file is written. */
export interface OutputOptions {
  /**
   * Values that become black and white, in the unit of the samples. `auto` is the 1st to 99th
   * percentile. In a file where 0 is white, the first value becomes white and the second one black.
   */
  readonly range?: 'auto' | readonly [black: number, white: number]
  readonly palette?: 'grayscale' | 'viridis' | 'magma' | 'plasma' | 'inferno'
  /** `#rrggbb` fills transparent pixels in every picture format and colors missing samples. */
  readonly background?: string
  readonly format?: OutputFormat
  /** Formats that the receiver takes. A file that already fits comes back unchanged. */
  readonly accept?: readonly PictureFormat[]
  readonly quality?: number
  readonly lossless?: boolean
  readonly maxBytes?: number
  readonly maxBase64Bytes?: number
}

/** `from` is the name of a step. Without it, the last step is used. */
export type Output = PictureOutput | TableOutput
export interface PictureOutput extends OutputOptions {
  readonly from?: string
}
export interface TableOutput {
  readonly from?: string
  readonly format: 'csv' | 'json'
}
export type Outputs = Readonly<Record<string, Output>>

/** Steps on an image as JSON. */
export interface Program {
  readonly version: 1
  /** The library version that saved this program. */
  readonly library?: string
  readonly open?: OpenSelection
  readonly steps: readonly Step[]
  readonly outputs?: Outputs
}

export type ChangeCode =
  | 'RESIZED'
  | 'LOSSY_ENCODING'
  | 'COLOR_CONVERTED'
  | 'HDR_TO_SDR'
  | 'MOTION_DROPPED'
  | 'AUDIO_DROPPED'
  | 'TIMING_ROUNDED'
  | 'LAYERS_MERGED'
  | 'TYPE_MISMATCH'
  | 'VALUES_TO_COLORS'
  | 'PRECISION_REDUCED'
  | 'ALPHA_FLATTENED'
  | 'FRAMES_DROPPED'
  | 'PLANES_DROPPED'
  | 'DATASETS_DROPPED'
  | 'PICTURES_DROPPED'
  | 'PARTS_NOT_DRAWN'
  | 'UNITS_DROPPED'
  | 'POSITION_DROPPED'
  | 'METADATA_DROPPED'
  | 'METADATA_NOT_CHECKED'
  | 'LEVEL_USED'
  | 'QUALITY_CHOSEN'
  | 'TURNED'
  | 'BLANK_OUTPUT'
  | 'VALUES_SCALED'
  | 'VALUES_CLIPPED'
  | 'MISSING_SAMPLES'
  | 'SOURCE_SHORTENED'

export type ChangeValue = string | number | Readonly<Record<string, string | number | boolean>>

/** Something that the output no longer carries, or that was decided for the caller. */
export interface Change {
  readonly code: ChangeCode
  readonly loss?: 'none' | 'size' | 'pixels' | 'color' | 'alpha' | 'time' | 'pictures' | 'metadata'
  readonly from?: ChangeValue
  readonly to?: ChangeValue
  readonly because?: string
  readonly possible?: true
  /** One plain sentence with the numbers in it. */
  readonly message: string
}

export interface ResultFacts {
  /** With every automatic value replaced by the value that was used. */
  readonly program: Program
  /** False when a smaller level or a resized image was measured, or when the file lost data. */
  readonly exact: boolean
  /** Plain text for a person or an agent. */
  readonly report: string
  readonly changes: readonly Change[]
}

export interface FileFacts extends ResultFacts {
  readonly mimeType: string
  readonly size: number
  readonly width: number
  readonly height: number
}

export interface FileResult extends FileFacts {
  readonly bytes: Uint8Array
}

export interface ResultOptions {
  readonly signal?: AbortSignal
}

/** Write to a sink and get the facts only. */
export interface SinkOptions extends ResultOptions {
  /** A sink for one file, or a folder from `folderSink` for `ome-zarr`. */
  readonly sink: ImageSink | EntrySink
}
