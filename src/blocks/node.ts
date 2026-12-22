import type { ImageInput } from '../node-source.ts'
import type { Program } from '../programs/types.ts'
import { directoryEntries } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import { folderEntries } from '../writers/folder.ts'
import type { Opening } from './chain.ts'
import { createEntry, type OpenOptions, type RunOptions } from './entry.ts'

export * from './public.ts'

const entry = createEntry<ImageInput>(
  async (input, options) => (await import('../inspect/node-input.ts')).localInput(input, options),
  async () => (await import('../node-platform.ts')).nodePlatform,
  undefined,
  async (bytes) => (await import('../view/node-disk.ts')).nodeDisk(bytes),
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
export const folderSink = (folder: string | FileSystemDirectoryHandle): EntrySink =>
  typeof folder === 'string' ? folderEntries(folder) : directoryEntries(folder)
