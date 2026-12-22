import { dirname, extname } from 'node:path'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { writeNewFiles } from '../inspect/output.ts'
import type { OutputFormat } from '../programs/types.ts'

/** Formats that a file name stands for, the first one when no format is given. */
export const extensions: Readonly<Record<string, readonly OutputFormat[]>> = {
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.webp': ['webp'],
  '.avif': ['avif'],
  '.gif': ['gif'],
  '.npy': ['npy'],
  '.tif': ['tiff', 'cog'],
  '.tiff': ['tiff', 'cog'],
}
export const formatsOf = (path: string) => extensions[extname(path).toLowerCase()]

/** Refuse a name that cannot be written before the work starts. */
export async function checkNewFile(path: string) {
  if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
  if (await fileInfo(path)) throw invalidInput(`"${path}" exists already. Choose a new name.`)
}

/** Write new files, all files of one folder together. */
export async function writeFiles(
  files: readonly { readonly path: string; readonly data: Uint8Array | string }[],
  signal: AbortSignal,
) {
  const folders = Map.groupBy(files, ({ path }) => dirname(path))
  for (const group of folders.values()) await writeNewFiles(group, signal)
}
