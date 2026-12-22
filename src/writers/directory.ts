import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { EntrySink } from './entries.ts'
import { checkEntryName } from './entry-name.ts'

/** A folder of a browser. Without the types of browsers, as in many Node projects, there is none. */
export type BrowserFolder = typeof globalThis extends {
  FileSystemDirectoryHandle: { prototype: infer Folder }
}
  ? Folder
  : never

/**
 * An empty folder that a person chose in a browser, or one of the private storage of a site. After a
 * failure the folder is empty again.
 */
export function directoryEntries(root: BrowserFolder): EntrySink {
  let last: Promise<unknown> = Promise.resolve()
  let started = false
  let over = false
  /** The folder of the latest file. Files that follow each other mostly share it. */
  let known: { readonly path: string; readonly folder: FileSystemDirectoryHandle } | undefined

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
      let folder = root
      for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true })
      known = { path, folder }
    }
    const handle = await known.folder.getFileHandle(file, { create: true })
    if (!('createWritable' in handle))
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
