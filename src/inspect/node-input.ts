import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { FileSource, type ImageInput } from '../node-source.ts'
import { storeContentOf } from '../scientific/names.ts'
import type { ScientificStoreContent } from '../scientific/reader.ts'
import { compareNames, maximumFiles, storeRoots } from './collection.ts'
import { inspectionInput, type LocalCompanions, mainFileHint, relativeName } from './source.ts'
import type { InspectionOptions } from './types.ts'

export function missing(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export async function fileInfo(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (missing(error)) return
    throw error
  }
}

/**
 * The caller chose this path, so links in it are followed. On macOS, /tmp is a link. Files that a
 * reader or a scan finds later must not be links.
 */
export async function namedPath(input: string, kind: 'file' | 'folder' = 'file') {
  try {
    return await realpath(resolve(input))
  } catch (error) {
    if (missing(error)) throw invalidInput(`There is no ${kind} at "${input}"`)
    throw error
  }
}

export async function checkDirectory(path: string) {
  const full = resolve(path)
  const parents: string[] = []
  for (let p = full; dirname(p) !== p; p = dirname(p)) parents.push(p)
  for (const parent of parents.reverse()) {
    const info = await fileInfo(parent)
    if (!info?.isDirectory()) throw invalidInput('Select a real directory with no symbolic links')
  }
}

async function isEnviHeader(path: string) {
  if (!(await fileInfo(path))?.isFile()) return false
  const file = await open(path)
  try {
    const { buffer, bytesRead } = await file.read(new Uint8Array(4), 0, 4, 0)
    return bytesRead === 4 && String.fromCharCode(...buffer) === 'ENVI'
  } finally {
    await file.close()
  }
}

// Try only names that the corresponding reader uses. A failed hint must keep the original error.
async function mainFile(directory: string, primary: string, missingData: boolean) {
  const safe = (name: string) => name.length <= 160 && !/[\p{C}\p{Zl}\p{Zp}"\\]/u.test(name)
  if (!safe(primary)) return
  if (missingData) {
    if (!/^.+\.hdr$/iu.test(primary)) return
    const base = primary.slice(0, -4)
    return `This ENVI header needs its data file. Put "${base}", "${base}.bin", "${base}.raw", "${base}.img", "${base}.dat", "${base}.bsq", "${base}.bil" or "${base}.bip" beside it.`
  }
  const names = new Set<string>()
  if (/^(?:Data\d{4}|Index)\.dat$/u.test(primary)) {
    const slide = basename(directory)
    if (!slide || !safe(slide)) return
    names.add(`../${slide}.mrxs`)
    names.add(`../${slide}.MRXS`)
  } else if (primary === 'MTD_TL.xml') {
    names.add('../../MTD_MSIL1C.xml')
    names.add('../../MTD_MSIL2A.xml')
  } else if (/^s1[a-d]-.+\.xml$/u.test(primary)) {
    names.add('../manifest.safe')
  } else if (/^.+\.hdr$/iu.test(primary)) {
    // An ENVI header is the main file itself.
    if (await isEnviHeader(join(directory, primary))) return
    for (const kind of ['bil', 'bip', 'bsq', 'flt', 'mib']) {
      names.add(`${primary.slice(0, -3)}${kind}`)
      names.add(`${primary.slice(0, -3)}${kind.toUpperCase()}`)
    }
  } else {
    for (const header of new Set([`${primary}.hdr`, primary.replace(/(?<=.)\.[^.]*$/u, '.hdr')]))
      if (await isEnviHeader(join(directory, header))) names.add(header)
    const suffix = primary.match(
      /(?:\.BRIK(?:\.gz)?|\.brik(?:\.gz)?|\.REC|\.rec|\.IMG|\.img|\.CUB|\.cub)$/u,
    )?.[0]
    if (suffix && suffix.length < primary.length) {
      const base = primary.slice(0, -suffix.length)
      const kind = suffix.toLowerCase()
      const label = kind.startsWith('.brik') ? 'head' : kind === '.rec' ? 'par' : 'lbl'
      names.add(`${base}.${label}`)
      names.add(`${base}.${label.toUpperCase()}`)
      // PDS labels can name an uppercase data file from a lowercase label.
      if (kind === '.img') {
        names.add(`${base.toLowerCase()}.lbl`)
        names.add(`${base.toUpperCase()}.LBL`)
      }
    }
  }
  let found: string | undefined
  for (const name of names) {
    const path = join(directory, name)
    if (!(await fileInfo(path))?.isFile()) continue
    // A case-insensitive filesystem finds one file by two spellings. Use the name it has on disk.
    const actual = name.slice(0, -basename(name).length) + basename(await realpath(path))
    if (found && found !== actual) return
    found = actual
  }
  return found && `Open "${found}" instead.`
}

// Only a reader's exact, normalized relative requests reach the filesystem.
// Never enumerate a directory to locate a companion. storeContent only learns whether the folder
// holds anything besides metadata, and folders only names what is inside one folder of a store.
export function pathResolver(
  directory: string,
  primary: string,
  onRead?: (id: string) => void,
): LocalCompanions {
  let content: ScientificStoreContent | undefined
  return {
    [mainFileHint]: (missingData) =>
      mainFile(directory, primary, missingData).catch(() => undefined),
    async storeContent() {
      if (content) return content
      for await (const { name } of await opendir(directory)) {
        content = storeContentOf([name], 'metadata-only')
        if (content === 'data') break
      }
      return content ?? 'metadata-only'
    },
    async folders(path, options) {
      const names: string[] = []
      let seen = 0
      for await (const entry of await opendir(
        path ? join(directory, relativeName(path)) : directory,
      )) {
        throwIfAborted(options?.signal)
        if (++seen > maximumFiles) throw limitExceeded('The folder has more than 8192 entries')
        if (entry.isDirectory()) names.push(entry.name)
      }
      return names.sort(compareNames)
    },
    async resolve(request, options) {
      const requested = request.kind === 'relative-name' ? request.name : request.relativeName
      if (!requested) return
      const name = relativeName(requested)
      if (name === primary) return
      const segments = name.split('/')
      let path = directory
      let id = name
      for (const [index, part] of segments.entries()) {
        throwIfAborted(options?.signal)
        path = join(path, part)
        const info = await fileInfo(path)
        if (!info) return
        if (info.isSymbolicLink())
          throw invalidInput('Symbolic links cannot supply companion files')
        // A case-insensitive filesystem can resolve two spellings to one file.
        if (index === segments.length - 1) id = `${info.dev}:${info.ino}`
        if (index < segments.length - 1 ? !info.isDirectory() : !info.isFile()) return
      }
      onRead?.(id)
      return { id: `member:${id}`, name, source: await FileSource.open(path, options) }
    },
  }
}

export function isPathInput(file: unknown) {
  return (
    typeof file === 'string' ||
    (!!file && typeof file === 'object' && 'input' in file && typeof file.input === 'string')
  )
}

export async function localInput<T extends InspectionOptions>(
  input: ImageInput | URL,
  options: T,
  onRead?: (id: string) => void,
) {
  if (
    Array.isArray(input) ||
    (input && typeof input === 'object' && 'input' in input && !('read' in input))
  )
    throw invalidInput('Pass one path, URL or image at a time. For a folder use scanDirectory.')
  if (Array.isArray(options.companions) && options.companions.some(isPathInput))
    throw invalidInput(
      'Use File objects or named bytes for companions. For a path, leave out companions to use nearby files.',
    )
  if (typeof input !== 'string') return inspectionInput(input, options)
  throwIfAborted(options.signal)
  if (/^https?:\/\//iu.test(input))
    throw invalidInput('Strings are file paths. Pass new URL(...) to inspect an HTTP or HTTPS URL.')
  if (!input) throw invalidInput('Select an input file')
  let path = await namedPath(input)
  const info = await fileInfo(path)
  if (info?.isDirectory()) {
    const matches: string[] = []
    for (const root of [...storeRoots, 'attributes.json', 'info']) {
      const candidate = join(path, root)
      if ((await fileInfo(candidate))?.isFile()) matches.push(candidate)
    }
    if (matches.length > 1)
      throw invalidInput(
        `"${input}" holds the metadata of more than one store. Select one of its metadata files.`,
      )
    if (!matches[0])
      throw invalidInput(
        `"${input}" is a folder, but not a Zarr, N5 or Neuroglancer store. Select one file, or use scan.`,
      )
    path = matches[0]
    if (onRead) {
      const root = await fileInfo(path)
      if (root) onRead(`${root.dev}:${root.ino}`)
    }
  } else if (!info?.isFile()) throw invalidInput(`"${input}" is not a file`)
  const primary = basename(path)
  // Content stores keep files under a hash. The link then has the name that says the format.
  const name =
    info?.isDirectory() || extname(primary) || !extname(input) ? primary : basename(input)
  return {
    input: await FileSource.open(path, options),
    options: {
      ...options,
      name: options.name ?? name,
      companions: options.companions ?? pathResolver(dirname(path), primary, onRead),
    },
  }
}
