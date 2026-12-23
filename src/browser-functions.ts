// The short functions of the root entry in browsers. Each loads its code on first use.
// They stay in a file of their own so that bundlers drop the ones an app does not call.

import type { ConvertInput, ConvertOptions, ConvertRecipe } from './convert/index.ts'
import type { ImageInput } from './source.ts'

type Convert = typeof import('./convert/index.ts')

/** Say what is in an image file of any supported format, from its headers. */
export const inspect: typeof import('./inspect/index.ts').inspect = async (input, options) =>
  (await import('./inspect/index.ts')).inspect(input, options)

/** Open an image for a model that looks at pictures: an overview, sharp parts, and positions. */
export const openView: typeof import('./view/browser.ts').openView = async (input, options) =>
  (await import('./view/browser.ts')).openView(input, options)

/** Convert an image to the format, size and byte limit in the recipe. */
export const convert: Convert['convert'] = async (
  input: ConvertInput<ImageInput>,
  recipe: ConvertRecipe,
  options?: ConvertOptions,
) => (await import('./convert/index.ts')).convert(input, recipe, options)

/** Make several files from one input. Photos are decoded once where possible. */
export const convertMany: Convert['convertMany'] = async (input, recipes, options) =>
  (await import('./convert/index.ts')).convertMany(input, recipes, options)

/** Tell what `convert` would do, without decoding pixels. */
export const explainConvert: Convert['explainConvert'] = async (input, recipe, options) =>
  (await import('./convert/index.ts')).explainConvert(input, recipe, options)

export async function locate(
  part: import('./source.ts').ImageInput | URL,
  options: import('./locate/input.ts').LocateOptions<import('./source.ts').ImageInput | URL>,
) {
  const { locateWith } = await import('./locate/input.ts')
  const { inspectionInput } = await import('./inspect/source.ts')
  const { browserPlatform } = await import('./browser-platform.ts')
  return locateWith(part, options, inspectionInput, browserPlatform)
}
