// The short functions of the root entry in Node.js. Each loads its code on first use.
// They stay in a file of their own so that bundlers drop the ones an app does not call.

import type { ConvertInput, ConvertOptions, ConvertRecipe } from './convert/node.ts'
import type { ImageInput } from './node-source.ts'

type Convert = typeof import('./convert/node.ts')

/** Say what is in an image file of any supported format, from its headers. */
export const inspect: typeof import('./inspect/node.ts').inspect = async (input, options) =>
  (await import('./inspect/node.ts')).inspect(input, options)

/** Open an image for a model that looks at pictures: an overview, sharp parts, and positions. */
export const openView: typeof import('./view/node.ts').openView = async (input, options) =>
  (await import('./view/node.ts')).openView(input, options)

/** Convert an image to the format, size and byte limit in the recipe. */
export const convert: Convert['convert'] = async (
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ConvertOptions,
) => (await import('./convert/node.ts')).convert(input, recipe, options)

/** Make several files from one input. Photos are decoded once where possible. */
export const convertMany: Convert['convertMany'] = async (input, recipes, options) =>
  (await import('./convert/node.ts')).convertMany(input, recipes, options)

/** Tell what `convert` would do, without decoding pixels. */
export const explainConvert: Convert['explainConvert'] = async (input, recipe, options) =>
  (await import('./convert/node.ts')).explainConvert(input, recipe, options)

export async function locate(
  part: import('./locate/input.ts').LocateInput<ImageInput | URL>,
  options: import('./locate/input.ts').LocateOptions<ImageInput | URL>,
): Promise<import('./locate/match.ts').Result> {
  const { locateWith } = await import('./locate/input.ts')
  const { localInput } = await import('./inspect/node-input.ts')
  const { nodeFormats } = await import('./inspect/node-formats.ts')
  return locateWith(part, options, localInput, nodeFormats)
}

/** Find copies and report shared regions separately. */
export const findCopies: typeof import('./copies/node.ts').findCopies = async (files, options) =>
  (await import('./copies/node.ts')).findCopies(files, options)
