import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { invalidInput } from '../errors.ts'
import type { EntrySink } from './entries.ts'
import { checkEntryName } from './entry-name.ts'

/** A new folder on disk. Node.js only. */
export function folderEntries(path: string): EntrySink {
  const root = resolve(path)
  const folders = new Set<string>()
  let last: Promise<unknown> = Promise.resolve()
  let created = false
  let over = false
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
  async function store(name: string, bytes: Uint8Array) {
    if (!created) await create()
    const file = join(root, name)
    const folder = dirname(file)
    if (!folders.has(folder)) await mkdir(folder, { recursive: true })
    folders.add(folder)
    await writeFile(file, bytes, { flag: 'wx' })
  }
  return {
    async put(name, bytes) {
      checkEntryName(name)
      if (over) throw invalidInput(`${path} is finished`)
      const work = store(name, bytes)
      last = work.catch(() => {})
      return work
    },
    async close() {
      over = true
    },
    async abort() {
      over = true
      // A file that is being written would bring the folder back.
      await last
      if (created) await rm(root, { recursive: true, force: true })
    },
  }
}
