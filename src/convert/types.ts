import type { Chain } from '../blocks/chain.ts'
import type { ImageCodec } from '../codec.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { DrawnPage, PictureInput } from '../picture.ts'
import type { FileFacts, Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import type { ConvertRecipe } from './recipe.ts'

/** A file, or a chain of blocks. With a chain, the recipe takes the size, show and write fields. */
export type ConvertInput<Source = ImageInput> =
  | PictureInput<DrawnPage | Source | URL, ConvertRecipe>
  | Chain

/** What is not part of the recipe, because it cannot be saved as JSON. */
export interface ConvertOptions extends Omit<InspectionOptions, 'dataset' | 'page'> {
  /** Refuse a single conversion unless its managed buffers fit this many bytes. */
  readonly maxManagedBytes?: number
  /** Codecs to use before the built-in ones, such as the experimental HEIC codec. */
  readonly codecs?: readonly ImageCodec[]
}

export interface ExplainConvertOptions extends ConvertOptions {
  /** Plan a collected result by default. No sink is opened. */
  readonly destination?: 'collect' | 'sink'
}

export interface ManagedMemory {
  readonly status: 'fits' | 'over' | 'unknown'
  readonly destination: 'collect' | 'sink'
  readonly maxBytes: number
  /** Upper bound for fits and over. */
  readonly requiredBytes?: number
  /** Partial count for unknown paths. */
  readonly countedBytes?: number
  readonly buffers: readonly WorkingMemoryBuffer[]
  readonly reason: string
}

export interface ConvertFacts extends Omit<FileFacts, 'program'> {
  /** Repeats the pixels and frames. When absent, use the recipe instead. */
  readonly program?: Program
  /** `values` when measurements were shown as colors or kept as numbers. */
  readonly kind: 'color' | 'values'
  /** The input came back byte for byte. */
  readonly unchanged: boolean
  /** Run on the same input to repeat the pixels and frames. */
  readonly recipe: ConvertRecipe
}

export interface ConvertResult extends ConvertFacts {
  readonly bytes: Uint8Array
}

/** What `convert` would do, from the headers alone. */
export interface ConvertPlan extends Omit<ConvertFacts, 'size' | 'mimeType'> {
  readonly managedMemory?: ManagedMemory
  /** Missing when `accept` leaves the choice of format to the pixels. */
  readonly mimeType?: string
  readonly reads: {
    /** Bytes of the file. */
    readonly fileBytes: number
    /** The part of the stored picture that is decoded. */
    readonly region: {
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }
    /** 2, 4 or 8 when a JPEG is decoded at a smaller size. */
    readonly scaleDenominator: number
  }
  readonly memory: {
    /** Working memory of the decoder, when it can tell. */
    readonly decoderBytes: number | null
    readonly outputPixelBytes: number
    /** A step holds the whole picture, for example to turn it. */
    readonly wholePicture: boolean
  }
}
