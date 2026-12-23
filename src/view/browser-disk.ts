import type { TemporaryStore } from '../runtime.ts'

/** The part of FileSystemSyncAccessHandle that is used. Its type is missing outside of workers. */
interface SyncFile {
  read(target: Uint8Array, options: { readonly at: number }): number
  write(data: Uint8Array, options: { readonly at: number }): number
  truncate(size: number): void
  close(): void
}
interface SyncHandle extends FileSystemFileHandle {
  createSyncAccessHandle(): Promise<SyncFile>
}
const isSync = (handle: FileSystemFileHandle): handle is SyncHandle =>
  'createSyncAccessHandle' in handle

/** All of `data`, although one call may move only a part of it. */
function complete(data: Uint8Array, move: (part: Uint8Array, done: number) => number) {
  for (let done = 0; done < data.length; ) {
    const moved = move(data.subarray(done), done)
    if (!(moved > 0)) throw new Error('Temporary data is incomplete')
    done += moved
  }
}

/**
 * A file in the private storage of the browser, or nothing when there is none. Only workers can
 * read and write such a file at the same time. The file is removed when the store closes.
 */
export async function browserDisk(): Promise<TemporaryStore | undefined> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return
  const name = `purejsimage-view-${crypto.randomUUID()}`
  let directory: FileSystemDirectoryHandle | undefined
  let file: SyncFile | undefined
  const remove = async () => {
    file?.close()
    await directory?.removeEntry(name)
  }
  try {
    directory = await navigator.storage.getDirectory()
    const handle = await directory.getFileHandle(name, { create: true })
    if (!isSync(handle)) throw new Error('This storage needs a worker')
    file = await handle.createSyncAccessHandle()
    const probe = Uint8Array.of(165)
    const answer = new Uint8Array(1)
    file.write(probe, { at: 0 })
    file.read(answer, { at: 0 })
    if (answer[0] !== probe[0]) throw new Error('Temporary storage did not keep its data')
    file.truncate(0)
  } catch {
    await remove().catch(() => {})
    return
  }
  const open = file
  let closed: Promise<void> | undefined
  return {
    async read(position, target) {
      complete(target, (part, done) => open.read(part, { at: position + done }))
    },
    async write(position, data) {
      complete(data, (part, done) => open.write(part, { at: position + done }))
    },
    close() {
      closed ??= remove()
      return closed
    },
  }
}
