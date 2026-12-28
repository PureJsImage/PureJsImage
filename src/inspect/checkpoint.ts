import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { throwIfAborted } from '../abort.ts'
import { readBounded } from '../analysis/measurements/directory.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { savedDecoder } from '../host-globals.ts'
import { recordValue } from '../scientific/input-values.ts'
import { checkedEntry } from './cache-entry.ts'
import {
  type InventoryEntry,
  maximumInventoryBytes,
  type ScanHooks,
  type ScanOptions,
} from './collection.ts'
import { fileInfo, namedPath } from './node-input.ts'
import { replaceManaged, writeNewFiles } from './output.ts'
import { relativeName } from './source.ts'

export function digest(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex')
}

// A local archive and the public package may carry the same version.
// Identify the code actually running, including dynamically loaded readers.
async function fingerprint() {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const suffix = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  const files = await readdir(root, { recursive: true, withFileTypes: true })
  const hash = createHash('sha256')
  const paths = files
    .filter((file) => file.isFile() && file.name.endsWith(suffix))
    .map((file) => relative(root, join(file.parentPath, file.name)))
    .sort()
  for (const path of paths) {
    hash
      .update(path.split(sep).join('/'))
      .update('\0')
      .update(await readFile(join(root, path)))
      .update('\0')
  }
  return hash.digest('hex')
}

let build: Promise<string> | undefined
const text = savedDecoder('utf-8', { fatal: true })
async function read(path: string, max: number, options: ScanOptions) {
  const file = await fileInfo(path)
  if (!file) return
  if (!file.isFile() || file.nlink !== 1n)
    throw invalidInput('A scan file is a link or special file')
  return readBounded(path, max, options)
}

async function fields(path: string, max: number, options: ScanOptions) {
  const buffer = await read(path, max, options)
  if (!buffer) return
  try {
    return recordValue(JSON.parse(text.decode(buffer)), 'Scan checkpoint')
  } catch (error) {
    if (error instanceof ImageError && error.details?.missing) throw error
    throw invalidInput('Invalid scan checkpoint. Choose a fresh output.')
  }
}

export interface ReportOptions extends ScanOptions {
  readonly output: string
  readonly resume?: boolean
  readonly contactSheet?: string
  readonly thumbnails?: boolean
  readonly width?: number
}

export async function checkpoint(folder: string, names: readonly string[], options: ReportOptions) {
  const root = await namedPath(folder, 'folder')
  const directory = await namedPath(dirname(resolve(options.output)), 'folder')
  const name = relativeName(basename(options.output))
  const output = join(directory, name)
  const rel = relative(root, directory)
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
    throw invalidInput('Place scan outputs outside the input directory')
  if (!/\.json$/iu.test(name) || name.length > 128)
    throw invalidInput('Choose a short inventory .json file name')
  const sheet =
    options.contactSheet === undefined
      ? undefined
      : join(
          await namedPath(dirname(resolve(options.contactSheet)), 'folder'),
          basename(options.contactSheet),
        )
  if (
    sheet &&
    (dirname(sheet) !== directory ||
      !/\.png$/iu.test(sheet) ||
      relativeName(basename(sheet)).length > 160)
  )
    throw invalidInput('Choose a contact sheet .png next to the inventory')
  const state = join(directory, `.${name}.scan`)
  const thumbs = join(directory, `${name}.thumbs`)
  for (const created of [state, thumbs]) {
    const source = relative(created, root)
    if (!isAbsolute(source) && source !== '..' && !source.startsWith(`..${sep}`))
      throw invalidInput('Scan outputs must be separate from the input folder')
  }
  const binding = join(state, 'owner')
  const rootInfo = await fileInfo(root)
  if (!rootInfo?.isDirectory()) throw invalidInput('Input directory is unavailable')
  const owner = digest(
    JSON.stringify([1, root, String(rootInfo.dev), String(rootInfo.ino), output]),
  )
  async function initialize(marker: string) {
    throwIfAborted(options.signal)
    // Finish the small ownership marker once mkdir succeeds. A cancellation
    // between the two must not leave an unidentifiable directory on resume.
    await mkdir(dirname(marker), { mode: 0o700 })
    await writeNewFiles([{ path: marker, data: owner }])
    throwIfAborted(options.signal)
  }
  const existing = await fileInfo(state)
  if (existing) {
    if (!options.resume || !existing.isDirectory())
      throw invalidInput('Choose a fresh inventory or use "resume" with the original scan')
    if (text.decode(await read(binding, 128, options)) !== owner)
      throw invalidInput('The checkpoint belongs to a different directory or inventory')
  } else {
    if (
      (await fileInfo(output)) ||
      (sheet && (await fileInfo(sheet))) ||
      (options.thumbnails && (await fileInfo(thumbs)))
    )
      throw invalidInput('Scan output already exists. Choose new names.')
    await initialize(binding)
  }

  // Paths always come from the current options and fixed filenames. Never
  // interpret paths or commands from a report, receipt or metadata cache.
  async function target(path: string, key: string, max: number) {
    const receipt = join(state, `${key}.json`)
    const before = await fields(receipt, 2048, options)
    const bytes = await read(path, max, options)
    if (
      bytes &&
      (!before ||
        before.name !== basename(path) ||
        ![before.hash, before.previous].includes(digest(bytes)))
    )
      throw invalidInput(
        'Scan output was edited or belongs to another operation. Choose a fresh output.',
      )
    return {
      before,
      bytes,
      async publish(data: string | Uint8Array, job: string) {
        throwIfAborted(options.signal)
        if (
          typeof data === 'string' ? new TextEncoder().encode(data).length > max : data.length > max
        )
          throw limitExceeded('Scan output is too large. Choose fewer files or smaller thumbnails.')
        const hash = digest(data)
        const previous = bytes && digest(bytes)
        const now = await read(path, max, options)
        if ((now && digest(now)) !== previous)
          throw invalidInput('Scan output changed during the operation')
        await replaceManaged(
          receipt,
          JSON.stringify({ name: basename(path), previous, hash, job }),
          options.signal,
        )
        if (bytes) await replaceManaged(path, data, options.signal)
        else await writeNewFiles([{ path, data }], options.signal)
      },
    }
  }
  const report = await target(output, 'inventory', maximumInventoryBytes)
  const overview = sheet
    ? await target(sheet, `overview-${digest(sheet)}`, 8 * 1024 * 1024)
    : undefined
  if (options.thumbnails) {
    const previous = await fileInfo(thumbs)
    const stamp = join(thumbs, '.owner')
    if (previous) {
      if (!previous.isDirectory() || text.decode(await read(stamp, 128, options)) !== owner)
        throw invalidInput('The thumbnail directory belongs to a different scan')
    } else {
      await initialize(stamp)
    }
  }
  build ??= fingerprint()
  const implementation = await build
  const key = digest(JSON.stringify([1, implementation, [...names].sort(), options.limits ?? null]))
  const cachePath = (primary: string) => join(state, `entry-${digest(primary)}.json`)
  let reused = 0
  let reusedImages = 0
  const hooks: ScanHooks = {
    async cached(primary, sources) {
      if (!options.resume) return
      const item = await fields(cachePath(primary), maximumInventoryBytes, options)
      if (item?.key !== key || !checkedEntry(item.entry, primary, sources)) return
      if (item.hash !== digest(JSON.stringify(item.entry))) return
      reused++
      return item.entry
    },
    async save(entry) {
      if (entry.status !== 'open' || entry.members.some((member) => !member.sha256)) return
      const cache = { key, hash: digest(JSON.stringify(entry)), entry }
      await replaceManaged(cachePath(entry.primary), JSON.stringify(cache), options.signal)
    },
  }
  async function thumbnail(entry: InventoryEntry, settings: unknown) {
    const hash = digest(entry.primary)
    const path = join(thumbs, `${hash}.png`)
    const file = await target(path, `thumb-${hash}`, 2 * 1024 * 1024)
    const job = digest(
      JSON.stringify([1, implementation, entry.members, settings, options.limits ?? null]),
    )
    const valid =
      options.resume &&
      entry.members.every((member) => member.sha256) &&
      file.before?.job === job &&
      file.bytes &&
      file.before.hash === digest(file.bytes)
    if (valid) reusedImages++
    return {
      path: `${basename(thumbs)}/${hash}.png`,
      reused: valid ? file.bytes : undefined,
      // A cached PNG cannot tell us which rows the decoder had to replace.
      publish: (data: Uint8Array, damaged: boolean) =>
        file.publish(data, damaged ? 'damaged' : job),
    }
  }
  return {
    hooks,
    thumbnail,
    report,
    overview,
    implementation,
    reuse: () => ({ inspections: reused, thumbnails: reusedImages }),
  }
}
