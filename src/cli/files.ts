import { dirname } from 'node:path'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { writeNewFiles } from '../inspect/output.ts'
import type { OutputFormat } from '../programs/types.ts'

/**
 * Formats that the end of a file name stands for, the first one when no format is given. Longer
 * names come before the shorter ones that they end in.
 */
export const endings: Readonly<Record<string, readonly OutputFormat[]>> = {
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.webp': ['webp'],
  '.avif': ['avif'],
  '.gif': ['gif'],
  '.npy': ['npy'],
  '.ome.tif': ['ome-tiff'],
  '.ome.tiff': ['ome-tiff'],
  '.tif': ['tiff', 'cog', 'ome-tiff'],
  '.tiff': ['tiff', 'cog', 'ome-tiff'],
  '.zarr.zip': ['ome-zarr'],
  '.ozx': ['ome-zarr'],
  '.zarr': ['ome-zarr'],
}
export const endingOf = (path: string) =>
  Object.keys(endings).find((ending) => path.toLowerCase().endsWith(ending))
export const formatsOf = (path: string) => endings[endingOf(path) ?? '']
/** OME-Zarr is a folder of files, unless the name asks for one ZIP file. */
export const isZarrFolder = (path: string) => endingOf(path) === '.zarr'

/** Refuse a name that cannot be written before the work starts. */
export async function checkNewFile(path: string) {
  if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
  if (await fileInfo(path)) throw invalidInput(`"${path}" exists already. Choose a new name.`)
}

/** The same for a picture that a command always writes as PNG. */
export async function checkNewPicture(flag: string, path: string) {
  if (!path.toLowerCase().endsWith('.png'))
    throw invalidInput(`Choose a new .png name for ${flag}.`)
  await checkNewFile(path)
}

/** Write new files, all files of one folder together. */
export async function writeFiles(
  files: readonly { readonly path: string; readonly data: Uint8Array | string }[],
  signal: AbortSignal,
) {
  const folders = Map.groupBy(files, ({ path }) => dirname(path))
  for (const group of folders.values()) await writeNewFiles(group, signal)
}
