// The short functions of the root entry in browsers. Each loads its code on first use.
// They stay in a file of their own so that bundlers drop the ones an app does not call.

import type { ConvertInput, ConvertOptions, ConvertRecipe } from './convert/index.ts'
import type { Options as CopyOptions, Index } from './copies/browser.ts'
import type { CopyReport } from './copies/types.ts'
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
  part: import('./locate/input.ts').LocateInput<ImageInput | URL>,
  options: import('./locate/input.ts').LocateOptions<ImageInput | URL>,
): Promise<import('./locate/match.ts').Result> {
  const { locateWith } = await import('./locate/input.ts')
  const { inspectionInput } = await import('./inspect/source.ts')
  const { browserFormats } = await import('./inspect/browser-formats.ts')
  return locateWith(part, options, inspectionInput, browserFormats)
}

type Files = Parameters<typeof import('./copies/browser.ts').findCopies>[0]

/** Find copies and report shared regions separately. Pass the returned index to the next call. */
export function findCopies(
  files: Files,
  options?: CopyOptions & { index?: Uint8Array },
): Promise<CopyReport<ImageInput> & { index: Uint8Array }>
export function findCopies(
  files: Files,
  options: CopyOptions & { index: File },
): Promise<CopyReport<ImageInput> & { index: File }>
export function findCopies(
  files: Files,
  options: CopyOptions & { index: FileSystemFileHandle },
): Promise<CopyReport<ImageInput> & { index: FileSystemFileHandle }>
export function findCopies(
  files: Files,
  options: CopyOptions,
): Promise<CopyReport<ImageInput> & { index: Index }>
export async function findCopies(files: Files, options?: CopyOptions) {
  return (await import('./copies/browser.ts')).findCopies(files, options)
}
