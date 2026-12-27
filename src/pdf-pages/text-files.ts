import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { invalidInput } from '../errors.ts'
import { enumerate } from '../inspect/directory.ts'
import { commandInput } from '../inspect/flags.ts'
import { inspectionInput } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { FileSource } from '../node-source.ts'
import { browserFiles, type TextFile, type TextOptions } from './read-many.ts'

export type TextInputs = string | Iterable<string | File | NamedInput>

export async function* textFiles(
  inputs: TextInputs,
  options: TextOptions,
  exclude?: string,
): AsyncGenerator<TextFile> {
  for (const path of typeof inputs === 'string' ? [inputs] : inputs) {
    if (typeof path !== 'string') {
      yield* browserFiles([path])
      continue
    }
    let input: string | URL
    try {
      input = commandInput(path)
    } catch (error) {
      yield {
        name: '[invalid URL]',
        open: async () => {
          throw error
        },
      }
      continue
    }
    if (typeof input !== 'string') {
      yield {
        name: input.pathname.split('/').at(-1) || input.hostname,
        open: async () => (await inspectionInput(input, options)).input,
      }
      continue
    }
    const info = await stat(path).catch(() => undefined)
    if (!info?.isDirectory()) {
      yield {
        name: path,
        open: async () => {
          if (!info?.isFile()) throw invalidInput('Choose a readable file or folder.')
          return FileSource.open(path, options)
        },
      }
      continue
    }
    try {
      const { files, skipped } = await enumerate(path, options, undefined, exclude)
      for (const { name, input } of files)
        yield { name: join(path, name), folder: true, open: async () => input }
      for (const { path: name, reason } of skipped)
        yield {
          name: join(path, name),
          open: async () => {
            throw invalidInput(`Skipped (${reason}). Choose a readable file.`)
          },
        }
      if (!files.length && !skipped.length)
        throw invalidInput('This folder is empty. Choose files to read.')
    } catch (error) {
      yield {
        name: path,
        open: async () => {
          throw error
        },
      }
    }
  }
}
