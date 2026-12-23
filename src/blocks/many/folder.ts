import { join } from 'node:path'
import { storeRoots } from '../../inspect/collection.ts'
import { enumerate } from '../../inspect/directory.ts'
import { fileInfo, namedPath } from '../../inspect/node-input.ts'
import type { SelectionOptions } from '../../inspect/selection.ts'
import { type Folder, grouped } from './group.ts'

/** Whether a path is a folder of images. A folder that is an image itself, such as a Zarr store, is not. */
export async function isFolder(input: unknown): Promise<boolean> {
  if (typeof input !== 'string') return false
  const path = await namedPath(input)
  if (!(await fileInfo(path))?.isDirectory()) return false
  for (const root of [...storeRoots, 'attributes.json', 'info'])
    if ((await fileInfo(join(path, root)))?.isFile()) return false
  return true
}

/** The images in a folder and in the folders below it. */
export async function folderFiles(
  input: string,
  options: SelectionOptions,
): Promise<Folder | undefined> {
  if (!(await isFolder(input))) return
  const { signal } = options
  const { files, skipped } = await enumerate(await namedPath(input), signal ? { signal } : {})
  return grouped(files, options, skipped)
}
