import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createImageSource, FileSource, type ImageInput } from '../node-source.ts'
import type { SinkOptions } from '../programs/types.ts'
import { directoryEntries, type OutputDirectory } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import { folderEntries } from '../writers/folder.ts'
import { anySize, createConvert } from './convert.ts'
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

const isFile = async (path: string) => {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

const entry = createConvert<ImageInput>({
  platform: async () => (await import('../inspect/node-formats.ts')).nodeFormats,
  async file(input, options) {
    if (typeof input !== 'string') {
      const name =
        typeof Blob === 'function' && input instanceof Blob && 'name' in input
          ? input.name
          : undefined
      const source = await createImageSource(input, anySize, options)
      return { source, name: typeof name === 'string' ? name : undefined }
    }
    // `resolve` explains a wrong path, and opens a folder.
    if (!(await isFile(input))) return
    return {
      // The library adds the buffer. Two buffers would copy every block.
      source: await FileSource.open(input, options),
      name: basename(input),
      async beside(names) {
        for (const name of names) if (await isFile(join(dirname(input), name))) return true
        return false
      },
    }
  },
  async resolve(input, options) {
    return (await import('../inspect/node-input.ts')).localInput(input, options)
  },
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

/**
 * A new folder for an `ome-zarr` output: a path, or an empty folder that a person chose in a
 * browser. Pass it as `sink`.
 */
export const folderSink = (folder: string | OutputDirectory): EntrySink =>
  typeof folder === 'string' ? folderEntries(folder) : directoryEntries(folder)
