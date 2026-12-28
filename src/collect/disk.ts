import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path, { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { madeBy } from '../cite/page.ts'
import { invalidInput } from '../errors.ts'
import { compareNames, type SkippedInput } from '../inspect/collection.ts'
import { enumerate } from '../inspect/directory.ts'
import { fileInfo, namedPath } from '../inspect/node-input.ts'
import { relativeName } from '../inspect/source.ts'
import { isRecord } from '../json-value.ts'
import { FileSource } from '../node-source.ts'
import type { CheckedJob } from './job.ts'
import type { Saved } from './table.ts'
import type { Line, State } from './types.ts'

/** A file to read, by its name in the result. */
export interface Source {
  readonly name: string
  readonly path: string
}
export interface Sources {
  /** The folder that the names start from. */
  readonly base: string
  /** Whether every file of this folder is one of them. */
  readonly whole: boolean
  readonly files: readonly Source[]
  readonly skipped: readonly SkippedInput[]
}

/** Files that a system puts into folders. */
const isSystem = (name: string) => /^(?:thumbs\.db|desktop\.ini)$/iu.test(basename(name))

/** The name of a path in a folder, with slashes on every system. */
function relativeOrNone(base: string, path: string) {
  const name = relative(base, path).split(sep).join('/')
  return name && relativeName(name)
}

/** The folder that holds all of these folders. Two drives of Windows have none. */
export function commonFolder(folders: readonly string[], system: typeof path = path) {
  let [base = ''] = folders
  const [first] = folders
  for (const folder of folders)
    while (
      folder !== base &&
      !folder.startsWith(base.endsWith(system.sep) ? base : base + system.sep)
    ) {
      const parent = system.dirname(base)
      if (parent === base)
        throw invalidInput(
          `"${first}" and "${folder}" are on different drives. Read each drive on its own.`,
        )
      base = parent
    }
  return base
}

/** The files of some folders and paths in one order, with names from the folder that holds them all. */
export async function sourcesOf(
  inputs: readonly string[],
  output: string,
  options: AbortOptions,
): Promise<Sources> {
  const paths = await Promise.all(inputs.map((input) => namedPath(input)))
  const isFolder = await Promise.all(paths.map(async (path) => (await stat(path)).isDirectory()))
  const base = commonFolder(paths.map((path, i) => (isFolder[i] ? path : dirname(path))))
  const files = new Map<string, Source>()
  const skipped: SkippedInput[] = []
  for (const [i, path] of paths.entries()) {
    const start = relativeOrNone(base, path)
    if (!isFolder[i]) {
      files.set(start, { name: start, path })
      continue
    }
    const prefix = start && `${start}/`
    const found = await enumerate(path, options, undefined, output)
    for (const { name, input } of found.files)
      if (!isSystem(name) && input instanceof FileSource)
        files.set(prefix + name, { name: prefix + name, path: input.path })
    skipped.push(...found.skipped.map((one) => ({ ...one, path: prefix + one.path })))
  }
  // The directory reader hides nonportable names behind the same text.
  const used = new Set([...files.keys(), ...skipped.map((one) => one.path)])
  let next = 0
  const distinct = skipped.map((one) => {
    if (one.reason !== 'invalid-name') return one
    let path: string
    do path = `[invalid name ${++next}]`
    while (used.has(path))
    return { ...one, path }
  })
  return {
    base,
    whole: paths.length === 1 && isFolder[0] === true,
    files: [...files.values()].sort((a, b) => compareNames(a.name, b.name)),
    skipped: distinct,
  }
}

/** A line with the names of its files in the folder of the result. */
export interface SavedLine extends Line {
  readonly saved?: Saved & { readonly width?: number; readonly height?: number }
}
/** What is kept of a finished file. */
export interface Done {
  readonly job: string
  readonly file: string
  readonly bytes?: number
  readonly sha256?: string
  readonly companions?: readonly { readonly name: string; readonly sha256: string }[]
  readonly skipped?: SkippedInput['reason']
  readonly lines: readonly SavedLine[]
}
/**
 * Where a file of a result is now, or why it was not read. This looks at nothing else in its folder,
 * which can have too many files.
 */
export async function placeOf(
  base: string,
  { file, skipped }: Done,
): Promise<{ readonly path?: string; readonly reason?: SkippedInput['reason'] }> {
  // The result has another text in the place of such a name.
  if (skipped === 'invalid-name') return { reason: skipped }
  const path = join(base, ...relativeName(file).split('/'))
  const info = await fileInfo(path).catch(() => undefined)
  if (!info) return {}
  if (skipped === 'hidden' || skipped === 'depth') return { reason: skipped }
  if (info.isSymbolicLink()) return { reason: 'symlink' }
  if (!info.isFile()) return { reason: skipped ?? 'special' }
  const isClosed = skipped === 'unreadable' && !(await FileSource.open(path).catch(() => undefined))
  return isClosed ? { reason: skipped } : { path }
}
/** `job.json` of a result. */
export interface Head {
  readonly collected: 2
  readonly madeBy: string
  /** Where the files are, from the folder of the result. Left out when they are far away. */
  readonly files?: string
  /** False when single files were named, so that others beside them are not missed. */
  readonly whole: boolean
  readonly job: CheckedJob['job']
}

export const hashOf = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')
/** Another version can read a file in another way, so its name is a part of the key. */
export const keyOf = (job: CheckedJob['job'], version: string) =>
  hashOf(JSON.stringify([version, job, 'companions']))

const states: readonly State[] = ['yes', 'look', 'unclear', 'no', 'failed']
const isLine = (value: unknown): value is SavedLine =>
  isRecord(value) &&
  states.some((state) => state === value.state) &&
  typeof value.file === 'string' &&
  Array.isArray(value.notes) &&
  value.notes.every((note) => typeof note === 'string') &&
  (value.saved === undefined
    ? value.state !== 'yes' && value.state !== 'look'
    : isRecord(value.saved) &&
      isInside(value.saved.citation) &&
      value.saved.citation.startsWith('citations/') &&
      typeof value.saved.citationSha256 === 'string' &&
      (value.saved.spectra === undefined
        ? value.saved.spectraSha256 === undefined
        : isInside(value.saved.spectra) &&
          value.saved.spectra.startsWith('pictures/') &&
          typeof value.saved.spectraSha256 === 'string') &&
      (value.saved.picture === undefined
        ? value.saved.pictureSha256 === undefined
        : isInside(value.saved.picture) &&
          value.saved.picture.startsWith('pictures/') &&
          typeof value.saved.pictureSha256 === 'string'))
/** Whether a name stays inside a folder. The files of a result can come from anyone. */
export function isInside(name: unknown): name is string {
  try {
    return typeof name === 'string' && relativeName(name) === name
  } catch {
    return false
  }
}
const isDone = (value: unknown): value is Done =>
  isRecord(value) &&
  typeof value.job === 'string' &&
  isInside(value.file) &&
  (value.companions === undefined ||
    (Array.isArray(value.companions) &&
      value.companions.length <= 8192 &&
      value.companions.every(
        (one: unknown) => isRecord(one) && isInside(one.name) && typeof one.sha256 === 'string',
      ))) &&
  Array.isArray(value.lines) &&
  value.lines.length > 0 &&
  value.lines.every((line) => isLine(line) && line.file === value.file)
const isHead = (value: unknown): value is Head =>
  isRecord(value) &&
  value.collected === 2 &&
  typeof value.madeBy === 'string' &&
  typeof value.whole === 'boolean' &&
  (value.files === undefined || typeof value.files === 'string') &&
  isRecord(value.job) &&
  isRecord(value.job.values)

/** A relative path that says nothing about the rest of this computer. */
function pathFrom(output: string, base: string) {
  const path = relative(output, base).split(sep).join('/')
  return /^(?:\.\.\/?)?(?!\.\.\/)[^/]*$/u.test(path) || !path.startsWith('..')
    ? path || '.'
    : undefined
}

/** The first file of a result while it is written. A run that was stopped there can leave one. */
const firstPart = /^\.purejsimage-[\da-f-]{36}\.part$/u

/** The folder of a result. Every file in it is written whole, so a stop leaves no half ones. */
export class Folder {
  readonly path: string
  constructor(path: string) {
    this.path = path
  }

  at = (...names: readonly string[]) => join(this.path, ...names)

  /** Open a folder that is new, empty or a result. Another folder can hold work of someone. */
  static async open(path: string) {
    const folder = new Folder(resolve(path))
    const info = await fileInfo(folder.path)
    if (info && !info.isDirectory())
      throw invalidInput(`"${path}" is not a folder. Choose another name for the result.`)
    const head = await folder.head()
    if (info && !head && (await readdir(folder.path)).some((name) => !firstPart.test(name)))
      throw invalidInput(`"${path}" holds other files. Choose a new folder for the result.`)
    // A link could lead the next files to another place.
    if (head) await folder.#check('')
    return { folder, head }
  }

  async #check(name: string): Promise<void> {
    for (const entry of await readdir(this.at(name), { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        throw invalidInput(`"${join(name, entry.name)}" in the result is a link. Remove it first.`)
      if (entry.isDirectory()) await this.#check(join(name, entry.name))
    }
  }

  async json(name: string, expected?: string): Promise<unknown> {
    const data = await readFile(this.at(name)).catch(() => undefined)
    if (!data || (expected !== undefined && hashOf(data) !== expected)) return
    const text = data.toString('utf8')
    try {
      return JSON.parse(text)
    } catch {
      return
    }
  }

  async head(): Promise<Head | undefined> {
    const value = await this.json('job.json')
    if (isRecord(value) && value.collected === 1)
      throw invalidInput('This result has no hashes for its evidence. Run the job in a new folder.')
    return isHead(value) ? value : undefined
  }

  /** Keep the job. The results of another one are of no use, so they go first. */
  async start(before: Head | undefined, job: CheckedJob['job'], { base, whole }: Sources) {
    const isSame = before !== undefined && keyOf(before.job, before.madeBy) === keyOf(job, madeBy)
    if (before && !isSame)
      for (const name of ['table.csv', 'report.html', 'done', 'citations', 'pictures'])
        await rm(this.at(name), { recursive: true, force: true })
    const files = pathFrom(this.path, base)
    const head: Head = { collected: 2, madeBy, ...(files ? { files } : {}), whole, job }
    const data = `${JSON.stringify(head, null, 2)}\n`
    if (before) await this.save('job.json', data)
    else {
      // The name is new each time, so a run never touches the file of another one.
      await mkdir(this.path, { recursive: true })
      const part = this.at(`.purejsimage-${randomUUID()}.part`)
      try {
        await writeFile(part, data, { flag: 'wx' })
        await rename(part, this.at('job.json'))
      } catch (error) {
        await rm(part, { force: true }).catch(() => {})
        throw error
      }
    }
    return isSame
  }

  /** Write a file at once. Its folder is made when it is not there. */
  async save(name: string, data: string | Uint8Array) {
    const path = this.at(name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.part`, data)
    await rename(`${path}.part`, path)
  }

  /** Write a file in pieces. It gets its name when it is complete. */
  async write(name: string, work: (write: (text: string) => Promise<unknown>) => Promise<void>) {
    const path = this.at(name)
    const file = await open(`${path}.part`, 'w')
    try {
      await work((text) => file.writeFile(text))
    } finally {
      await file.close()
    }
    await rename(`${path}.part`, path)
  }

  /** The names of files can be long or end like another one, so a record has a name of its own. */
  #record = (name: string) => `done/${hashOf(name).slice(0, 32)}.json`

  /** Remove everything about one file. */
  async forget(name: string) {
    for (const path of [this.#record(name), `citations/${name}`, `pictures/${name}`])
      await rm(this.at(path), { recursive: true, force: true })
  }

  finish = (done: Done) => this.save(this.#record(done.file), JSON.stringify(done))

  async done(name: string): Promise<Done | undefined> {
    const value = await this.json(this.#record(name))
    return isDone(value) && value.file === name ? value : undefined
  }

  /** The names of all finished files in the order of the table. */
  async finished(signal?: AbortSignal): Promise<readonly string[]> {
    const names: string[] = []
    for (const entry of await readdir(this.at('done')).catch(() => [])) {
      throwIfAborted(signal)
      const value = entry.endsWith('.json') ? await this.json(`done/${entry}`) : undefined
      if (isDone(value)) names.push(value.file)
    }
    return names.sort(compareNames)
  }
}
