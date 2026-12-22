import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { EntrySink } from './entries.ts'
import { checkEntryName } from './entry-name.ts'

/**
 * The parts of a `FileSystemDirectoryHandle` that are used here. Projects for Node.js have no types
 * of a browser.
 */
export interface OutputDirectory {
  readonly name: string
  keys(): AsyncIterable<string>
  getDirectoryHandle(name: string, options: { create: boolean }): Promise<OutputDirectory>
  getFileHandle(name: string, options: { create: boolean }): Promise<OutputFile>
  removeEntry(name: string, options: { recursive: boolean }): Promise<void>
}

interface OutputFile {
  createWritable?(): Promise<{
    write(bytes: Uint8Array<ArrayBuffer>): Promise<void>
    close(): Promise<void>
    abort(reason?: unknown): Promise<void>
  }>
}

/**
 * An empty folder that a person chose in a browser, or one of the private storage of a site. After a
 * failure the folder is empty again.
 */
export function directoryEntries(root: OutputDirectory): EntrySink {
  let last: Promise<unknown> = Promise.resolve()
  let started = false
  let over = false
  /** The folder of the latest file. Files that follow each other mostly share it. */
  let known: { readonly path: string; readonly folder: OutputDirectory } | undefined

  async function store(name: string, bytes: Uint8Array) {
    if (!started) {
      for await (const _ of root.keys())
        throw invalidInput(`The folder ${JSON.stringify(root.name)} is not empty`)
      started = true
    }
    const parts = name.split('/')
    const file = parts.pop() ?? ''
    const path = parts.join('/')
    if (known?.path !== path) {
      let folder: OutputDirectory = root
      for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true })
      known = { path, folder }
    }
    const handle = await known.folder.getFileHandle(file, { create: true })
    if (!handle.createWritable)
      throw unsupportedOperation('This browser cannot write into a folder. Write a ZIP instead.')
    const output = await handle.createWritable()
    try {
      await output.write(Uint8Array.from(bytes))
      await output.close()
    } catch (error) {
      await output.abort(error).catch(() => {})
      throw error
    }
  }
  return {
    async put(name, bytes) {
      checkEntryName(name)
      if (over) throw invalidInput('This folder is finished')
      const work = store(name, bytes)
      last = work.catch(() => {})
      return work
    },
    async close() {
      over = true
    },
    async abort() {
      over = true
      await last
      if (!started) return
      const names: string[] = []
      for await (const name of root.keys()) names.push(name)
      for (const name of names) await root.removeEntry(name, { recursive: true })
    },
  }
}
