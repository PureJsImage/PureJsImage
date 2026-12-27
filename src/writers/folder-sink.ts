import type { OutputDirectory } from './directory.ts'
import type { EntrySink } from './entries.ts'

/** An empty folder that a person chose, for an `ome-zarr` output. Pass it as `sink`. */
export function folderSink(folder: OutputDirectory): EntrySink {
  let made: Promise<EntrySink> | undefined
  // The first page of an app does not need this code.
  const load = () => {
    made ??= import('./directory.ts').then((module) => module.directoryEntries(folder))
    return made
  }
  return {
    put: async (name, bytes) => (await load()).put(name, bytes),
    close: async () => (await load()).close(),
    abort: async (reason) => (await load()).abort(reason),
  }
}
