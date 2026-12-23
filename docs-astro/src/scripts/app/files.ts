// Files from the person: chosen, dropped or in a folder. They never leave the device.
import type { LocalFile } from './protocol.ts'

const mostFiles = 8192
const longestName = 1024

function checked(files: readonly LocalFile[]) {
  if (files.length > mostFiles) throw new Error(`Choose at most ${mostFiles} files.`)
  if (files.some(({ name }) => name.length > longestName))
    throw new Error('A file name is too long.')
  const names = new Set(files.map(({ name }) => name))
  if (names.size !== files.length)
    throw new Error('Two of the files have the same name. Open their folder instead.')
  return files
}

export const chosen = (files: Iterable<File>): readonly LocalFile[] =>
  checked(Array.from(files, (input) => ({ name: input.webkitRelativePath || input.name, input })))

/** All files under one entry. A browser gives a folder in portions. */
async function under(
  entry: FileSystemEntry,
  found: LocalFile[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  if (found.length > mostFiles) return
  if (entry instanceof FileSystemFileEntry) {
    const input = await new Promise<File>((resolve, reject) => entry.file(resolve, reject))
    found.push({ name: entry.fullPath.replace(/^\//u, ''), input })
  } else if (entry instanceof FileSystemDirectoryEntry) {
    const reader = entry.createReader()
    for (;;) {
      const portion = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      )
      if (!portion.length) return
      for (const item of portion) await under(item, found, signal)
    }
  }
}

/** Dropped files and folders. Call it inside the event, because the browser clears the list later. */
export async function dropped(
  { items, files }: DataTransfer,
  signal?: AbortSignal,
): Promise<readonly LocalFile[]> {
  const plain = [...files]
  const entries = Array.from(items, (item) => item.webkitGetAsEntry?.()).filter((entry) => !!entry)
  if (!entries.some((entry) => entry.isDirectory)) return chosen(plain)
  const found: LocalFile[] = []
  for (const entry of entries) await under(entry, found, signal)
  return checked(found)
}

/** Some folder pickers leave out the hidden files that describe a .zarr folder. */
export function lacksZarrFiles(files: readonly LocalFile[]) {
  const names = new Set(files.map(({ name }) => name))
  return files.some(({ name }) => {
    const end = name.toLowerCase().indexOf('.zarr/')
    if (end < 0) return false
    const root = name.slice(0, end + '.zarr/'.length)
    return !['.zgroup', '.zarray', 'zarr.json'].some((file) => names.has(root + file))
  })
}
