import type { SinkOptions } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import { directoryEntries, type OutputDirectory } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import { browserHost } from './browser-host.ts'
import { createConvert } from './convert.ts'
import type { ConvertRecipe } from './recipe.ts'
import type {
  ConvertFacts,
  ConvertInput,
  ConvertOptions,
  ConvertPlan,
  ConvertResult,
} from './types.ts'

export * from './public.ts'

const entry = createConvert<ImageInput>({
  ...browserHost,
  platform: async () => (await import('../inspect/browser-formats.ts')).browserFormats,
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

/** Tell what `convert` would do, without decoding pixels. */
export function explainConvert(
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ConvertOptions,
): Promise<ConvertPlan> {
  return entry.explainConvert(input, recipe, options)
}

/** An empty folder that a person chose, for an `ome-zarr` output. Pass it as `sink`. */
export const folderSink = (folder: OutputDirectory): EntrySink => directoryEntries(folder)
