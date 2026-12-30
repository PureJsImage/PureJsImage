import type { Chain } from '../blocks/chain.ts'
import type { ImageCodec } from '../codec.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { DrawnPage, PictureInput } from '../picture.ts'
import type { FileFacts, Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import type { MemoryBudget } from './budget.ts'
import type { ConvertRecipe } from './recipe.ts'

/** Borrowed for the duration of a conversion. Stride is in bytes. */
export interface ConvertPixels {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array | Uint8ClampedArray
  readonly format?: 'rgba8'
  readonly stride?: number
  readonly alpha?: 'straight' | 'premultiplied'
  readonly colorSpace?: 'srgb' | 'display-p3'
}

/** A file, RGBA pixels or a chain of blocks. With a chain, the recipe takes the size, show and write fields. */
export type ConvertInput<Source = ImageInput> =
  | PictureInput<DrawnPage | ConvertPixels | Source | URL, ConvertRecipe>
  | Chain
  | ReadableStream<Uint8Array>

/** What is not part of the recipe, because it cannot be saved as JSON. */
export interface ConvertOptions extends Omit<InspectionOptions, 'dataset' | 'page'> {
  readonly describe?: boolean
  readonly verify?: boolean
  /** Share one limit across calls. Jobs wait in order and release their space on failure too. */
  readonly memoryBudget?: MemoryBudget
  /** Exact length of a baseline JPEG or still WebP stream. WebP retains the compressed file. In Node use Readable.toWeb(stream).
   * A late error can leave a partial file. Discard the destination on abort. */
  readonly inputBytes?: number
  /** Refuse a conversion unless its managed buffers fit this many bytes. */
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

export interface SourceDescription {
  readonly format: string // 'jpeg'
  readonly mimeType?: string // from the bytes
  readonly bytes?: number
  readonly width: number
  readonly height: number // upright
  readonly stored?: { readonly width: number; readonly height: number }
  readonly orientation?: number // the turn that was applied, 1 to 8. Missing when unknown.
  readonly kind: 'still' | 'animation' | 'pages' | 'sizes' | 'layers'
  readonly frames: number // frames in time. 1 for pages.
  readonly pages?: number
  readonly hasAlpha: boolean // the file has an alpha channel. Not a statement about the pixels.
  readonly bitDepth?: number // bits for each sample
  readonly color?: {
    readonly model?: 'rgb' | 'gray' | 'cmyk' | 'indexed'
    readonly profile?: string
    readonly hdr?: 'pq' | 'hlg' | 'gain-map'
  }
  readonly pictures: readonly SourcePicture[] // the main one first, at most 64
  readonly morePictures?: number // how many more were not listed
  readonly parts?: readonly ('motion' | 'audio' | 'trailing-data')[]
  readonly metadata: readonly (
    | 'exif'
    | 'position'
    | 'iptc'
    | 'xmp'
    | 'icc'
    | 'comment'
    | 'thumbnail'
  )[] // what is there. Never the values.
  readonly unchecked?: readonly string[] // what this reader cannot tell
  readonly declared?: {
    readonly name?: string
    readonly mimeType?: string
    readonly nameMatches?: boolean
    readonly mimeTypeMatches?: boolean
  }
}
export interface SourcePicture {
  readonly role:
    | 'main'
    | 'gain-map'
    | 'depth'
    | 'alpha'
    | 'preview'
    | 'second-view'
    | 'layer'
    | 'other'
  readonly width?: number
  readonly height?: number
  readonly range?: readonly [start: number, end: number] // bytes in the file, when the picture is one piece
  readonly dataset?: number
  readonly frame?: number // the recipe field that selects it, when it can be selected
}

export interface ConversionCheck {
  readonly name:
    | 'format'
    | 'size'
    | 'bytes'
    | 'frames'
    | 'orientation'
    | 'alpha'
    | 'metadata'
    | 'color'
    | 'decodes'
  readonly ok: true
  readonly expected: unknown
  readonly actual: unknown
}

export interface ConvertStrategy {
  readonly passes: readonly {
    readonly outputs: readonly string[]
    readonly scaleDenominators: readonly number[]
    readonly retained: readonly WorkingMemoryBuffer[]
    readonly purpose: string
  }[]
  readonly repeat: 'none' | 'quality' | 'quality-and-size'
  readonly reason: string
}

export interface ConvertFacts extends Omit<FileFacts, 'program'> {
  readonly source?: SourceDescription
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
  readonly checks?: readonly ConversionCheck[]
  readonly bytes: Uint8Array
}

/** What `convert` would do, from the headers alone. */
export interface ConvertPlan extends Omit<ConvertFacts, 'size' | 'mimeType'> {
  readonly strategy?: ConvertStrategy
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

/** Per-output plans and the peak over all passes, including files already collected. */
export interface ConvertManyPlan {
  readonly outputs: Readonly<Record<string, ConvertPlan>>
  readonly managedMemory: ManagedMemory
  readonly strategy: ConvertStrategy
}
