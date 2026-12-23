import type { Chain } from '../blocks/chain.ts'
import type { ImageCodec } from '../codec.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { DrawnPage, PictureInput } from '../picture.ts'
import type { FileFacts, Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { ConvertRecipe } from './recipe.ts'

/** A file, or a chain of blocks. With a chain, the recipe takes the size, show and write fields. */
export type ConvertInput<Source = ImageInput> =
  | PictureInput<DrawnPage | Source | URL, ConvertRecipe>
  | Chain

/** What is not part of the recipe, because it cannot be saved as JSON. */
export interface ConvertOptions extends Omit<InspectionOptions, 'dataset' | 'page'> {
  /** Codecs to use before the built-in ones, such as the experimental HEIC codec. */
  readonly codecs?: readonly ImageCodec[]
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
