import { enableCompression } from '../compression/portable.ts'
import type { SinkOptions } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import { browserHost } from './browser-host.ts'
import { createConvert } from './convert.ts'
import type { ConvertRecipe } from './recipe.ts'
import type {
  ConvertFacts,
  ConvertInput,
  ConvertOptions,
  ConvertPlan,
  ConvertResult,
  ExplainConvertOptions,
} from './types.ts'

export * from './public.ts'

enableCompression()

const entry = createConvert<ImageInput>({
  ...browserHost,
  platform: async () => (await import('./browser-formats.ts')).browserFormats,
})

/**
 * Convert a photo or a scientific file. The recipe is one flat object, and the result says what the
 * output no longer carries.
 */
export function convert(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options: ConvertOptions & SinkOptions,
): Promise<ConvertFacts>
export function convert(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ConvertOptions,
): Promise<ConvertResult>
export function convert(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ConvertOptions,
): Promise<ConvertFacts> {
  return entry.convert(input, recipe, options)
}

/** Make several files from one input. Photos are decoded once where possible. */
export function convertMany<K extends string>(
  input: ConvertInput<ImageInput>,
  recipes: Readonly<Record<K, ConvertRecipe>>,
  options?: ConvertOptions,
): Promise<Readonly<Record<K, ConvertResult>>> {
  return entry.convertMany(input, recipes, options)
}

/** Plan the named passes and peak memory of one conversion. */
export const explainConvertMany = entry.explainConvertMany

/** Tell what `convert` would do, without decoding pixels. */
export function explainConvert(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ExplainConvertOptions,
): Promise<ConvertPlan> {
  return entry.explainConvert(input, recipe, options)
}

export { folderSink } from '../writers/folder-sink.ts'
