import { opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { FileSource } from '../node-source.ts'
import {
  compareNames,
  maximumDepth,
  maximumFiles,
  type ScanOptions,
  type SkippedInput,
  scanInputs,
} from './collection.ts'
import { fileInfo, namedPath } from './node-input.ts'
import { relativeName } from './source.ts'
import type { NamedInput } from './types.ts'

/** One enumerator at a time. Close it before descending, then recheck
 * identities before publishing a report or using it as a checkpoint. */
export async function enumerate(
  root: string,
  options: ScanOptions,
  limit = maximumFiles,
  exclude?: string,
) {
  if (!root) throw invalidInput('Select a directory')
  const directory = await namedPath(root, 'folder')
  const files: NamedInput[] = []
  const skipped: SkippedInput[] = []
  const seen = new Set<string>()
  const checks = new Map<string, { dev: bigint; ino: bigint; mtimeNs: bigint; size: bigint }>()
  let visited = 0
  async function walk(path: string, prefix: string, depth: number) {
    throwIfAborted(options.signal)
    const before = await fileInfo(path)
    if (!before?.isDirectory())
      throw invalidInput(
        depth ? 'Input directory changed' : 'This path is a file. Choose the folder it is in.',
      )
    checks.set(path, before)
    const names: string[] = []
    try {
      for await (const entry of await opendir(path)) {
        throwIfAborted(options.signal)
        if (++visited > limit * 2)
          throw limitExceeded(`Directory exceeds the ${limit * 2} entry limit`)
        names.push(entry.name)
      }
    } catch (error) {
      throwIfAborted(options.signal)
      if (depth === 0 || visited > limit * 2) throw error
      skipped.push({ path: prefix.slice(0, -1), reason: 'unreadable' })
      return
    }
    for (const name of names.sort(compareNames)) {
      throwIfAborted(options.signal)
      let relative: string
      try {
        relative = relativeName(prefix + name)
      } catch {
        skipped.push({ path: `${prefix}[invalid name]`, reason: 'invalid-name' })
        continue
      }
      if (seen.has(relative))
        throw invalidInput('Two entries share the same normalized relative name')
      seen.add(relative)
      if (name.startsWith('.') && !['.zarray', '.zgroup', '.zattrs', '.zmetadata'].includes(name)) {
        skipped.push({ path: relative, reason: 'hidden' })
        continue
      }
      const physical = join(path, name)
      if (exclude && resolve(physical) === resolve(exclude)) continue
      const info = await fileInfo(physical).catch(() => undefined)
      if (!info) skipped.push({ path: relative, reason: 'unreadable' })
      else if (info.isSymbolicLink()) skipped.push({ path: relative, reason: 'symlink' })
      else if (info.isDirectory()) {
        if (depth >= maximumDepth) skipped.push({ path: relative, reason: 'depth' })
        else await walk(physical, `${relative}/`, depth + 1)
      } else if (!info.isFile()) skipped.push({ path: relative, reason: 'special' })
      else {
        if (files.length >= limit) throw limitExceeded(`Select at most ${limit} files`)
        checks.set(physical, info)
        const input = await FileSource.open(physical, options).catch(() => undefined)
        if (input) files.push({ name: relative, input })
        else skipped.push({ path: relative, reason: 'unreadable' })
      }
    }
  }
  await walk(directory, '', 0)
  async function verify() {
    for (const [path, before] of checks) {
      throwIfAborted(options.signal)
      const current = await fileInfo(path)
      if (
        !current ||
        current.dev !== before.dev ||
        current.ino !== before.ino ||
        current.size !== before.size ||
        current.mtimeNs !== before.mtimeNs
      )
        throw invalidInput('The input changed during the scan. Run again to refresh the inventory.')
    }
  }
  return { files, skipped, verify }
}

export async function scanDirectory(directory: string, options: ScanOptions = {}) {
  const input = await enumerate(directory, options)
  const { inventory } = await scanInputs(input.files, options, input.skipped)
  await input.verify()
  return inventory
}
