import { invalidInput } from '../errors.ts'
import { isFile } from '../host-globals.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import type { ImageInput, ImageSource } from '../source.ts'
import type { Input, Versions } from './folders.ts'
import type { ChangeOptions, ChangeReport } from './types.ts'

export type Listed = ImageInput | NamedInput

export function checkOptions(options: ChangeOptions) {
  if (typeof options !== 'object' || options === null)
    throw invalidInput('Pass an options object to findChanges.')
  for (const name of ['sheet', 'pictures'] as const)
    if (options[name] !== undefined && typeof options[name] !== 'boolean')
      throw invalidInput(`Set "${name}" to true or false.`)
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw invalidInput('Pass an AbortSignal in "signal".')
  if (options.onProgress !== undefined && typeof options.onProgress !== 'function')
    throw invalidInput('Pass a function in "onProgress".')
  if (options.words !== undefined && typeof options.words !== 'function')
    throw invalidInput('Pass a function in "words". It gets the picture of a page.')
  if (options.hiddenWords !== undefined && (options.hiddenWords !== 'replace' || !options.words))
    throw invalidInput('Use "replace" for "hiddenWords", together with a function in "words".')
}

/** Whether a version is a list of files and not one file. */
export const isList = <T>(files: Listed | Iterable<T>): files is Iterable<T> =>
  typeof files === 'object' &&
  files !== null &&
  Symbol.iterator in files &&
  !ArrayBuffer.isView(files)

/** A file that the caller has opened or can read. A chosen folder is no part of its names. */
export async function inputOf(item: Listed, i = 0): Promise<Input> {
  if (!item || typeof item !== 'object')
    throw invalidInput('Pass a File, a Blob, bytes or a named input for each picture.')
  if (!isFile(item) && !('input' in item))
    return { file: `picture-${i + 1}`, source: await sourceFor(item) }
  const { name, input } = namedInput(item)
  const chosen = isFile(item) && item.webkitRelativePath
  return { file: chosen ? name.slice(name.indexOf('/') + 1) : name, source: await sourceFor(input) }
}

export async function isPdf(source: ImageSource) {
  const head = await source.read(0, Math.min(1024, source.size))
  return String.fromCharCode(...head).includes('%PDF-')
}

/** Compares two PDF files, or the pictures of two versions. */
export async function changesOf(
  { old, next, ...rest }: Versions,
  platform: FormatPlatform,
  options: ChangeOptions,
): Promise<ChangeReport> {
  const [one, two] = [old[0], next[0]]
  if (old.length === 1 && next.length === 1 && one && two) {
    const pages = [await isPdf(one.source), await isPdf(two.source)]
    if (pages[0] !== pages[1])
      throw invalidInput('One of the files is a PDF. Compare a PDF file with another PDF file.')
    if (pages[0])
      return (await import('./documents.ts')).compareDocuments(
        one.source,
        two.source,
        platform,
        options,
      )
  }
  const { compareFiles } = await import('./folders.ts')
  return compareFiles({ old, next, ...rest }, platform, options)
}
