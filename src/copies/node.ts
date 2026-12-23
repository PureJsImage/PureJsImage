import { randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { recognizeInputFormat } from '../input-format.ts'
import { enumerate } from '../inspect/directory.ts'
import { inspect } from '../inspect/node.ts'
import { fileInfo } from '../inspect/node-input.ts'
import type { NamedInput } from '../inspect/types.ts'
import { nodePlatform } from '../node-platform.ts'
import { FileSource, localFiles } from '../node-source.ts'
import { maxIndex, save } from './cache.ts'
import { browserInput, checkOptions, type Input, run } from './run.ts'
import type { CopyOptions } from './types.ts'

function local(file: string, source: FileSource) {
  const info = localFiles.get(source)
  return {
    file,
    source,
    stamp: info ? [info.dev, info.ino, info.mtimeNs, source.size].join('/') : '',
  }
}

export type Files = string | Iterable<string | File | NamedInput>
export async function scan(files: Files, options: CopyOptions & { index?: string }) {
  checkOptions(options)
  const { index, signal } = options
  throwIfAborted(signal)
  if (index !== undefined && (!index || typeof index !== 'string'))
    throw invalidInput('Choose a path for the copies index.')
  const before = index ? await fileInfo(index) : undefined
  if (before && !before.isFile()) throw invalidInput('Choose a regular index file.')
  if (before && before.size > maxIndex)
    throw limitExceeded('Choose a new index path. This file exceeds the index limit.')
  const bytes = index && before ? await readFile(index, { signal }) : undefined
  const inputs: Input[] = []
  const failed = []
  const folder =
    typeof files === 'string' ? await enumerate(files, signal ? { signal } : {}) : undefined
  if (folder) {
    for (const item of folder.files) {
      if (
        item.input instanceof FileSource &&
        (!index || resolve(item.input.path) !== resolve(index))
      )
        inputs.push(local(item.name, item.input))
    }
    for (const s of folder.skipped)
      if (s.reason === 'unreadable')
        failed.push({ file: s.path, message: 'Check the file permissions.' })
  } else
    for (const item of files) {
      throwIfAborted(signal)
      if (typeof item !== 'string') inputs.push(await browserInput(item))
      else {
        if (index && resolve(item) === resolve(index))
          throw invalidInput('Choose an index path outside the input list.')
        try {
          inputs.push(local(item, await FileSource.open(item)))
        } catch {
          failed.push({
            file: item,
            message: 'Cannot open the file. Check the path and permissions.',
          })
        }
      }
    }
  const result = await run(inputs, bytes, options, nodePlatform)
  await folder?.verify()
  result.report.failed.push(...failed)
  if (index && result.changed) {
    if (
      bytes?.length &&
      result.report.notes.length &&
      !(bytes[0] === 67 && bytes[1] === 80 && bytes[2] === 89)
    ) {
      // A mistyped destination must never replace a picture, even in the input folder.
      const header = bytes.subarray(0, Math.min(65536, bytes.length))
      if (
        recognizeInputFormat(header) ||
        (await inspect(bytes, { name: 'index', ...(signal ? { signal } : {}) })).status === 'open'
      )
        throw invalidInput('The index path points to a picture. Choose a new file for the index.')
    }
    const temp = `${index}.${randomUUID()}`
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(save(result.cache), { ...(signal ? { signal } : {}) })
      } finally {
        await file.close()
      }
      const current = await fileInfo(index)
      if (before?.ino !== current?.ino || before?.mtimeNs !== current?.mtimeNs)
        throw invalidInput('The index changed. Run the search again.')
      throwIfAborted(signal)
      await rename(temp, index)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  return result
}
export async function findCopies(files: Files, options: CopyOptions & { index?: string } = {}) {
  return (await scan(files, options)).report
}
