import type { SelectionOptions } from '../inspect/selection.ts'
import type { ImageInput } from '../node-source.ts'
import type { Program } from '../programs/types.ts'
import { directoryEntries, type OutputDirectory } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import { folderEntries } from '../writers/folder.ts'
import type { Chain, Opening } from './chain.ts'
import { createEntry, type OpenOptions, type RunOptions } from './entry.ts'
import type { ManyInput, ManyOptions } from './many/run.ts'
import type { ManyTable } from './many/table.ts'

export * from './public.ts'

const resolve = async (input: ImageInput | URL, options: SelectionOptions) =>
  (await import('../inspect/node-input.ts')).localInput(input, options)
const platform = async () => (await import('../inspect/node-formats.ts')).nodeFormats

const entry = createEntry<ImageInput>(resolve, platform, undefined, async (bytes) =>
  (await import('../view/node-disk.ts')).nodeDisk(bytes),
)

/**
 * Choose one image in a local file, Zarr root, URL or bytes. Nothing is read until a result is asked
 * for. Await it to find a bad file early.
 */
export const openImage: (input: ImageInput | URL, options?: OpenOptions) => Opening =
  entry.openImage

/** Check a saved program and return its chain. Ask it for `results()`, or go on with more steps. */
export const run: (
  input: ImageInput | URL,
  program: Program,
  options?: RunOptions<ImageInput | URL>,
) => Opening = entry.run

/**
 * A new folder for an `ome-zarr` output: a path, or an empty folder that a person chose in a
 * browser. Pass it as `sink`.
 */
export const folderSink = (folder: string | OutputDirectory): EntrySink =>
  typeof folder === 'string' ? folderEntries(folder) : directoryEntries(folder)

/**
 * Run one program, or the steps of a chain, over many files or over a folder. The tables of all
 * files become one, with the name of the file first. With `each`, it runs at every position of an
 * axis. A file that cannot be read or measured is listed in `failed`, and the others go on.
 */
export const runMany = async (
  input: ManyInput<ImageInput> | Iterable<ManyInput<ImageInput>>,
  program: Program | Chain,
  options?: ManyOptions<ImageInput | URL>,
): Promise<ManyTable> =>
  (await import('./many/run.ts')).runMany<ImageInput>(
    {
      ...{ run, resolve, platform },
      folder: async (input, options) =>
        typeof input === 'string'
          ? (await import('./many/folder.ts')).folderFiles(input, options)
          : undefined,
    },
    input,
    program,
    options,
  )
