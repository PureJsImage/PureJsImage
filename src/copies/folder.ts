import { createHash } from 'node:crypto'
import { type BigIntStats, lstatSync, opendirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { maximumDepth } from '../inspect/collection.ts'
import { relativeName } from '../inspect/source.ts'
import { FileSource, type ImageInput } from '../node-source.ts'
import type { Input } from './run.ts'
import type { Snapshot } from './snapshot.ts'

export const fileStamp = (info: BigIntStats) =>
  `${info.dev}/${info.ino}/${info.mtimeNs}/${info.ctimeNs}/${info.size}`

// Directory order is stable on an unchanged volume. A different order
// costs one inventory pass and never authorizes reuse of a changed file.
export function folderSnapshot(
  root: string,
  index: string,
  originals: Map<string, ImageInput>,
  checks: Map<string, string>,
  signal?: AbortSignal,
): Snapshot {
  const excluded = resolve(index)
  return async (wanted, expected) => {
    const sources = new Map<string, Input>()
    let count = 0
    const hash = createHash('sha256')
    async function walk(folder: string, prefix: string, depth: number) {
      const dir = opendirSync(folder, { bufferSize: 256 })
      try {
        for (let item = dir.readSync(); item; item = dir.readSync()) {
          throwIfAborted(signal)
          if (
            item.name.startsWith('.') &&
            !['.zarray', '.zgroup', '.zattrs', '.zmetadata'].includes(item.name)
          )
            continue
          const path = folder + sep + item.name
          if (path === excluded) continue
          const file = /^[a-zA-Z0-9_.-]{1,160}$/.test(item.name)
            ? prefix + item.name
            : relativeName(prefix + item.name)
          if (item.isDirectory()) {
            if (depth >= maximumDepth) throw invalidInput('Search this folder separately.')
            await walk(path, `${file}/`, depth + 1)
          }
          if (!item.isFile()) continue
          const info = lstatSync(path, { bigint: true })
          const stamp = fileStamp(info)
          if (!info.isFile() || (expected && expected.get(file)?.stamp !== stamp))
            throw invalidInput('The folder changed. Run the search again.')
          hash.update(`${file}\0${stamp}\0`)
          if (wanted.has(file)) {
            sources.set(file, { file, stamp, source: await FileSource.open(path) })
            originals.set(file, path)
            checks.set(path, stamp)
          }
          if (++count % 4096 === 0) await new Promise<void>((done) => setImmediate(done))
        }
      } finally {
        dir.closeSync()
      }
    }
    try {
      await walk(resolve(root), '', 0)
    } catch {
      throwIfAborted(signal)
      return { inventory: '', sources, count }
    }
    const inventory = expected && count !== expected.size ? '' : hash.digest('hex')
    return { inventory, count, sources }
  }
}
