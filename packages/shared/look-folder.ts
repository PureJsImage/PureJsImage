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
 * The file that a path leads to, behind all links, and a mark that changes with the file. The time of
 * the last change (`ctime`) also moves when a file is renamed, so one that was away and is back shows.
 */
async function standing(path: string) {
  const real = await realpath(path)
  const { dev, ino, size, mtimeMs, ctimeMs } = await stat(real)
  return { real, version: `${real}:${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}` }
}

/**
 * Turn the path that a model gave into a file below one of the folders. Links are followed first,
 * so a link cannot lead out of the folders. A relative path is tried in each folder.
 */
export async function fileBelow(
  path: string,
  folders: readonly string[],
): Promise<LookFile<string>> {
  const found = await Promise.all(
    folders.map((folder) => realpath(resolve(folder)).catch(() => undefined)),
  )
  const roots = found.filter((root) => root !== undefined)
  const gone = folders.filter((_, i) => found[i] === undefined).map((folder) => clean(folder))
  const note = gone.length ? ` This folder cannot be opened: ${gone.join(', ')}.` : ''
  if (!roots.length)
    throw new LookProblem(`No folder is open to this tool.${note} Tell the person.`)
  const isOpen = (file: string) => roots.some((root) => inside(root, file))
  const outside = new LookProblem(
    `This tool only opens files below ${roots.map((root) => clean(root)).join(' and ')}. Use a path in there, or ask the person to open another folder to it.${note}`,
  )
  const refused = new LookProblem('This path cannot be opened. Check the access rights.')
  let wanted = path.replace(/^@/u, '')
  try {
    if (wanted.startsWith('file:')) wanted = fileURLToPath(wanted)
  } catch {
    throw refused
  }
  if (/^~[\\/]/u.test(wanted)) wanted = join(homedir(), wanted.slice(2))
  let problem = outside
  const absent: string[] = []
  for (const full of new Set(roots.map((root) => resolve(root, wanted)))) {
    try {
      const { real, version } = await standing(full)
      if (!isOpen(real)) continue
      return {
        input: real,
        version,
        unchanged: async () => (await standing(full).catch(() => undefined))?.version === version,
      }
    } catch (error) {
      if (!missing(error)) problem = refused
      // Say nothing about files elsewhere, not even that they are missing.
      else if (isOpen(await realpath(dirname(full)).catch(() => full))) absent.push(full)
    }
  }
  if (!absent.length) throw problem
  const names = new Set((await Promise.all(absent.map(similar))).flat())
  throw new LookProblem(
    `There is no file at this path.${names.size ? ` Did you mean ${[...names].map((name) => clean(name)).join(', ')}?` : ' List the folder to find its name.'}${note}`,
  )
}

export const nodeLibrary: LookLibrary<string> = {
  inspect: async (input, options) => (await import('purejsimage')).inspect(input, options),
  openView: async (input, options) => (await import('purejsimage')).openView(input, options),
  preview: async (input, options) => (await import('purejsimage/inspect')).preview(input, options),
  openPdfPages: async (input, options) =>
    // Pages without their own letters use the fonts of the computer. The notes name them.
    (await import('purejsimage/pdf-pages')).openPdfPages(input, { ...options, fonts: 'system' }),
}
