import { dirname, resolve } from 'node:path'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { writeNewFiles } from '../inspect/output.ts'

export * from './endings.ts'

/** Refuse a name that cannot be written before the work starts. */
export async function checkNewFile(path: string) {
  if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
  if (await fileInfo(resolve(path)))
    throw invalidInput(`"${path}" exists already. Choose a new name.`)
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
