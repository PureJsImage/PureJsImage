import type { SelectionOptions } from '../inspect/selection.ts'
import type { Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { OutputDirectory } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import type { Chain, Opening } from './chain.ts'
import { createEntry, type OpenOptions, type RunOptions } from './entry.ts'
import type { ManyInput, ManyOptions } from './many/run.ts'
import type { ManyTable } from './many/table.ts'

export * from './public.ts'

const resolve = async (input: ImageInput | URL, options: SelectionOptions) =>
  (await import('../inspect/source.ts')).inspectionInput(input, options)
const platform = async () => {
  // Every file needs both, so they load together.
  const formats = import('../inspect/browser-formats.ts')
  await import('../inspect/discover.ts')
  return (await formats).browserFormats
}

const entry = createEntry<ImageInput>(resolve, platform, undefined, async () =>
  (await import('../view/browser-disk.ts')).browserDisk(),
)

/**
 * Choose one image in any file that `inspect` opens. Nothing is read until a result is asked for.
 * Await it to find a bad file early.
 */
export const openImage: (input: ImageInput | URL, options?: OpenOptions) => Opening =
  entry.openImage

/** Check a saved program and return its chain. Ask it for `results()`, or go on with more steps. */
export const run: (
  input: ImageInput | URL,
  program: Program,
  options?: RunOptions<ImageInput | URL>,
) => Opening = entry.run

/** An empty folder that a person chose, for an `ome-zarr` output. Pass it as `sink`. */
export function folderSink(folder: OutputDirectory): EntrySink {
  let made: Promise<EntrySink> | undefined
  // The first page of an app does not need this code.
  const load = () => {
    made ??= import('../writers/directory.ts').then((module) => module.directoryEntries(folder))
    return made
  }
  return {
    put: async (name, bytes) => (await load()).put(name, bytes),
    close: async () => (await load()).close(),
    abort: async (reason) => (await load()).abort(reason),
  }
}

/**
 * Run one program, or the steps of a chain, over many files. The tables of all files become one,
 * with the name of the file first. With `each`, it runs at every position of an axis. A file that
 * cannot be read or measured is listed in `failed`, and the others go on.
 */
export const runMany = async (
  input: ManyInput<ImageInput> | Iterable<ManyInput<ImageInput>>,
  program: Program | Chain,
  options?: ManyOptions<ImageInput | URL>,
): Promise<ManyTable> =>
  (await import('./many/run.ts')).runMany<ImageInput>(
    {
      ...{ run, resolve, platform },
    },
    input,
    program,
    options,
  )
