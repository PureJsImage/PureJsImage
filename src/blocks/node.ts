import { directoryEntries, type OutputDirectory } from '../writers/directory.ts'
import type { EntrySink } from '../writers/entries.ts'
import { folderEntries } from '../writers/folder.ts'

export * from './open-node.ts'
export * from './public.ts'

/**
 * A new folder for an `ome-zarr` output: a path, or an empty folder that a person chose in a
 * browser. Pass it as `sink`.
 */
export const folderSink = (folder: string | OutputDirectory): EntrySink =>
  typeof folder === 'string' ? folderEntries(folder) : directoryEntries(folder)
