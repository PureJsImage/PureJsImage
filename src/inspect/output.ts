import { link, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { checkDirectory, fileInfo } from './node-input.ts'

interface NewFile {
  readonly path: string
  readonly data: Uint8Array | string
}

/** Stage complete files next to their destinations. Link cannot replace an existing file. */
export async function writeNewFiles(files: readonly NewFile[], signal?: AbortSignal) {
  const first = files[0]
  if (!first) throw invalidInput('Choose an output file')
  const directory = dirname(resolve(first.path))
  await checkDirectory(directory)
  for (const file of files) {
    if (dirname(resolve(file.path)) !== directory || (await fileInfo(file.path)))
      throw invalidInput('Choose new output names in one existing directory')
  }
  throwIfAborted(signal)
  const staging = await mkdtemp(join(directory, '.purejsimage-'))
  const parts: string[] = []
  const linked = new Map<string, string>()
  try {
    for (const file of files) {
      throwIfAborted(signal)
      const path = join(staging, String(parts.length))
      parts.push(path)
      await writeFile(path, file.data, { mode: 0o600, flag: 'wx', ...(signal ? { signal } : {}) })
    }
    for (const [index, path] of parts.entries()) {
      throwIfAborted(signal)
      const file = files[index]
      if (!file) throw invalidInput('Missing output')
      await link(path, file.path)
      linked.set(file.path, path)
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
