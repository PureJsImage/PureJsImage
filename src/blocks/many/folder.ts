import { join } from 'node:path'
import { collectionInput, scanInputs, storeRoots } from '../../inspect/collection.ts'
import { enumerate } from '../../inspect/directory.ts'
import { fileInfo, namedPath } from '../../inspect/node-input.ts'
import type { SelectionOptions } from '../../inspect/selection.ts'
import type { ManyFile } from './run.ts'

/** Whether a path is a folder of images. A folder that is an image itself, such as a Zarr store, is not. */
export async function isFolder(input: unknown): Promise<boolean> {
  if (typeof input !== 'string') return false
  const path = await namedPath(input)
  if (!(await fileInfo(path))?.isDirectory()) return false
  for (const root of [...storeRoots, 'attributes.json', 'info'])
    if ((await fileInfo(join(path, root)))?.isFile()) return false
  return true
}

/**
 * The images in a folder and in the folders below it, by name. Files that belong together, such as
 * a header and its data, are one image.
 */
export async function folderFiles(
  input: string,
  { signal, limits }: SelectionOptions,
): Promise<readonly ManyFile[] | undefined> {
  if (!(await isFolder(input))) return
  const path = await namedPath(input)
  const abort = signal ? { signal } : {}
  const { files, skipped } = await enumerate(path, abort)
  // The scan only finds which files belong together. Their contents need no checksum.
  const { inventory, sources } = await scanInputs(
    files,
    { ...abort, limits: { ...limits, maxIdentityBytes: 1 } },
    skipped,
  )
  return inventory.entries.map(({ primary }) => ({
    file: primary,
    async resolve(options) {
      const { input, name, companions } = collectionInput(primary, sources)
      return { input, options: { ...options, name, companions } }
    },
  }))
}
