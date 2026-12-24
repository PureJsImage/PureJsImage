import { throwIfAborted } from '../abort.ts'
import { limitExceeded } from '../errors.ts'
import { compareNames, maximumFiles } from '../inspect/collection.ts'
import { relativeName } from '../inspect/source.ts'
import { storeContentOf } from '../scientific/names.ts'
import type { ScientificCompanionResolver } from '../scientific/reader.ts'
import { MemorySource } from '../source.ts'
import type { CommandFiles } from './types.ts'

/**
 * Files next to the one that was opened, such as the data file of a header. A reader asks for exact
 * names. They cannot lead out of `folder`, which ends in a slash or is empty.
 */
export function companionsIn(
  folder: string,
  primary: string,
  files: CommandFiles,
): ScientificCompanionResolver {
  const list = async (path: string) => {
    const names = await files.list(path || '.')
    if (names.length > maximumFiles)
      throw limitExceeded(`The folder has more than ${maximumFiles} entries`)
    return names
  }
  return {
    async resolve(request, options) {
      const requested = request.kind === 'relative-name' ? request.name : request.relativeName
      if (!requested) return
      const name = relativeName(requested)
      if (name === primary) return
      throwIfAborted(options?.signal)
      const info = await files.stat(folder + name)
      if (!info || info.folder) return
      return {
        id: `member:${name}`,
        name,
        source: new MemorySource(await files.read(folder + name)),
      }
    },
    storeContent: async () => storeContentOf(await list(folder), 'metadata-only'),
    async folders(path, options) {
      const inside = path ? `${folder}${relativeName(path)}/` : folder
      const names: string[] = []
      for (const name of await list(inside)) {
        throwIfAborted(options?.signal)
        if ((await files.stat(inside + name))?.folder) names.push(name)
      }
      return names.sort(compareNames)
    },
  }
}
