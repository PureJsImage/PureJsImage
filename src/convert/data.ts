import type { AbortOptions } from '../abort.ts'
import type { Chain } from '../blocks/chain.ts'
import type { ImageCodec } from '../codec.ts'
import { unsupportedOperation } from '../errors.ts'
import type { Session } from '../inspect/inspect.ts'
import type { Change } from '../programs/types.ts'
import type { ImageSink } from '../sink.ts'
import type { ConvertPlatform } from './encode.ts'
import type { ConvertRecipe } from './recipe.ts'
import type { ConvertFacts, ConvertPlan } from './types.ts'

/** Work for the engine: measured values, large slides, chains and formats that keep values. */
export interface DataRequest extends AbortOptions {
  /** An open file, closed again after the call, or a chain that opens its own. */
  readonly from: { readonly session: Session } | { readonly chain: Chain }
  /** Checked, with every choice made: `dataset`, `axes`, `at`, `channel`, `frame`, `component`. */
  readonly recipe: ConvertRecipe
  /** `stored` for colors, palettes and gray up to 8 bits. `range` for everything else. */
  readonly show: 'stored' | 'range'
  /** What the choice of an image leaves out. Put these before the changes of the engine. */
  readonly changes: readonly Change[]
  readonly platform: ConvertPlatform
  readonly codecs: readonly ImageCodec[]
  /** Write the file here and return no bytes. */
  readonly sink?: ImageSink
}

const notBuilt = ({ recipe }: DataRequest) =>
  unsupportedOperation(
    'format' in recipe && recipe.format && ['npy', 'tiff', 'cog'].includes(recipe.format)
      ? `Not built yet: convert cannot write "${recipe.format}" files.`
      : 'Not built yet: convert cannot show measured values or chains. Photos work. Use preview from purejsimage/inspect for now.',
  )

/** Replaced when the engine is connected. */
export async function runData(
  request: DataRequest,
): Promise<ConvertFacts & { readonly bytes?: Uint8Array }> {
  throw notBuilt(request)
}

/** Replaced when the engine is connected. */
export async function explainData(request: DataRequest): Promise<ConvertPlan> {
  throw notBuilt(request)
}
