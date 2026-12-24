// Only the Node.js entries import this file.
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LookFile, LookLibrary } from './look.ts'
import { LookProblem } from './look-request.ts'
import { clean } from './look-text.ts'

const inside = (folder: string, path: string) => {
  const way = relative(folder, path)
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way))
}

const missing = (error: unknown) =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')

/** Files of the same folder with a similar name, for a path that is a little wrong. */
async function similar(path: string) {
  const letters = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const wanted = letters(basename(path))
  const names = await readdir(dirname(path)).catch(() => [])
  return names
    .slice(0, 5000)
    .filter((name) => {
      const other = letters(name)
      return (
        other.length > 2 && wanted.length > 2 && (other.includes(wanted) || wanted.includes(other))
      )
    })
    .slice(0, 5)
}

/**
 * Turn the path that a model gave into a file below one of the folders. Links are followed first,
 * so a link cannot lead out of the folders.
 */
export async function fileBelow(
  path: string,
  folders: readonly string[],
): Promise<LookFile<string>> {
  const roots = await Promise.all(folders.map((folder) => realpath(resolve(folder))))
  const [first] = roots
  if (!first) throw new LookProblem('No folder is open to this tool.')
  let wanted = path.replace(/^@/u, '')
  if (wanted.startsWith('file:')) wanted = fileURLToPath(wanted)
  if (/^~[\\/]/u.test(wanted)) wanted = join(homedir(), wanted.slice(2))
  const outside = new LookProblem(
    `This tool only opens files below ${roots.map((root) => clean(root)).join(' and ')}. Use a path in there, or ask the person to open another folder to it.`,
  )
  const full = resolve(first, wanted)
  let real: string
  try {
    real = await realpath(full)
  } catch (error) {
    if (!missing(error))
      throw new LookProblem('This path cannot be opened. Check the access rights.')
    // Say nothing about files elsewhere, not even that they are missing.
    const parent = await realpath(dirname(full)).catch(() => undefined)
    if (!roots.some((root) => inside(root, parent ?? full))) throw outside
    const names = await similar(full)
    throw new LookProblem(
      `There is no file at this path.${names.length ? ` Did you mean ${names.map((name) => clean(name)).join(', ')}?` : ' List the folder to find its name.'}`,
    )
  }
  if (!roots.some((root) => inside(root, real))) throw outside
  const { size, mtimeMs, ino } = await stat(real)
  return { input: real, version: `${real}:${ino}:${size}:${mtimeMs}` }
}

export const nodeLibrary: LookLibrary<string> = {
  inspect: async (input, options) => (await import('purejsimage')).inspect(input, options),
  openView: async (input, options) => (await import('purejsimage')).openView(input, options),
  preview: async (input, options) => (await import('purejsimage/inspect')).preview(input, options),
  openPdfPages: async (input, options) =>
    // Pages without their own letters use the fonts of the computer. The notes name them.
    (await import('purejsimage/pdf-pages')).openPdfPages(input, { ...options, fonts: 'system' }),
}
