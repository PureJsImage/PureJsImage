import { formatName } from '../convert/report.ts'
import { invalidInput } from '../errors.ts'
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

export function checkName(output: string, format: string) {
  const named = formatsOf(output)
  if (named && !named.some((known) => known === format))
    throw invalidInput(
      `The output is ${formatName(format)}, but its name ends in ${endingOf(output)}. Choose a name that fits.`,
    )
}
