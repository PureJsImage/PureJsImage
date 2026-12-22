import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { invalidInput } from '../errors.ts'
import { checkEntryName, type EntrySink } from './entries.ts'

/** A new folder on disk. Node.js only. */
export function folderEntries(path: string): EntrySink {
  const root = resolve(path)
  const folders = new Set<string>()
  let created = false
  async function create() {
    await mkdir(dirname(root), { recursive: true })
    try {
      await mkdir(root)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
        throw invalidInput(`${path} already exists`)
      throw error
    }
    created = true
  }
  return {
    async put(name, bytes) {
      checkEntryName(name)
      if (!created) await create()
      const file = join(root, name)
      const folder = dirname(file)
      if (!folders.has(folder)) await mkdir(folder, { recursive: true })
      folders.add(folder)
      await writeFile(file, bytes, { flag: 'wx' })
    },
    async close() {},
    async abort() {
      if (created) await rm(root, { recursive: true, force: true })
    },
  }
}
