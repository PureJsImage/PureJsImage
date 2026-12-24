import { chmod, link, mkdtemp, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { checkDirectory, fileInfo, namedPath } from './node-input.ts'

interface NewFile {
  readonly path: string
  readonly data: Uint8Array | string
}

/** Stage complete files next to their destinations. Link cannot replace an existing file. */
export async function writeNewFiles(files: readonly NewFile[], signal?: AbortSignal) {
  const chosen = files.map((file) => resolve(file.path))
  const first = chosen[0]
  if (!first) throw invalidInput('Choose an output file')
  if (chosen.some((path) => dirname(path) !== dirname(first)))
    throw invalidInput('Choose output names in one folder')
  const directory = await namedPath(dirname(first), 'folder')
  const targets = chosen.map((path) => join(directory, basename(path)))
  for (const [index, path] of targets.entries())
    if (await fileInfo(path))
      throw invalidInput(`"${files[index]?.path}" exists already. Choose a new name.`)
  throwIfAborted(signal)
  const staging = await mkdtemp(join(directory, '.purejsimage-'))
  const parts: string[] = []
  const linked = new Map<string, string>()
  try {
    for (const file of files) {
      throwIfAborted(signal)
      const path = join(staging, String(parts.length))
      parts.push(path)
      await writeFile(path, file.data, { flag: 'wx', ...(signal ? { signal } : {}) })
    }
    for (const [index, path] of parts.entries()) {
      throwIfAborted(signal)
      const target = targets[index]
      if (!target) throw invalidInput('Missing output')
      await link(path, target)
      linked.set(target, path)
    }
    throwIfAborted(signal)
  } catch (error) {
    for (const [target, part] of linked) {
      const info = await fileInfo(target)
      const original = await fileInfo(part)
      if (info && original && info.dev === original.dev && info.ino === original.ino)
        await unlink(target)
    }
    throw error
  } finally {
    for (const path of parts) if (await fileInfo(path)) await unlink(path)
    await rmdir(staging)
  }
}

/** Let `write` fill a file next to `path`, and give it that name when it is complete. */
export async function writeNewFile<T>(
  path: string,
  write: (path: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const chosen = resolve(path)
  const directory = await namedPath(dirname(chosen), 'folder')
  const staging = await mkdtemp(join(directory, '.purejsimage-'))
  try {
    const part = join(staging, 'part')
    const result = await write(part)
    throwIfAborted(signal)
    // Link cannot replace an existing file.
    await link(part, join(directory, basename(chosen)))
    return result
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Replacement is reserved for validated files created by a previous scan. */
export async function replaceManaged(
  path: string,
  data: Uint8Array | string,
  signal?: AbortSignal,
) {
  const before = await fileInfo(path)
  if (!before) return writeNewFiles([{ path, data }], signal)
  if (!before.isFile() || before.nlink !== 1n)
    throw invalidInput('Refusing to replace a link or special file')
  await checkDirectory(dirname(path))
  const dir = await mkdtemp(join(dirname(path), '.purejsimage-'))
  const temp = join(dir, 'next')
  try {
    // The new file keeps the access rights of the old one.
    const mode = Number(before.mode) & 0o777
    await writeFile(temp, data, { flag: 'wx', mode, ...(signal ? { signal } : {}) })
    // A creation mode alone loses permissions masked by the process umask.
    await chmod(temp, mode)
    const current = await fileInfo(path)
    if (
      current?.nlink !== 1n ||
      before.dev !== current.dev ||
      before.ino !== current.ino ||
      before.mtimeNs !== current.mtimeNs
    )
      throw invalidInput('Destination changed during scan')
    throwIfAborted(signal)
    await rename(temp, path)
  } finally {
    if (await fileInfo(temp)) await unlink(temp)
    await rmdir(dir)
  }
}
