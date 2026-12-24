import { randomUUID } from 'node:crypto'
import { mkdir, opendir, rmdir, stat, utimes } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import type { CopyOptions } from './types.ts'

// The process number of a killed container can belong to a new process there. So a writer
// also touches its marker, and a marker that nobody touched for two minutes is left over.
const beat = 5_000,
  silence = 120_000

function code(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

// Remove only the marker we saw. Another waiter can already own a new
// directory by the time a second process notices that the old writer died.
async function release(folder: string, marker: string) {
  await rmdir(join(folder, marker))
  await rmdir(folder)
}

async function busy(folder: string) {
  const info = await fileInfo(folder)
  if (!info) return false
  const conflict = () =>
    invalidInput(`Cannot identify the writer in ${folder}. Choose a different index path.`)
  if (!info.isDirectory()) throw conflict()
  const dir = await opendir(folder)
  let marker = ''
  for await (const item of dir) {
    if (marker || !item.isDirectory()) throw conflict()
    marker = item.name
  }
  // A writer may be creating or removing its marker.
  if (!marker) return undefined
  const match = /^([1-9]\d{0,9})-[0-9a-f-]{36}$/.exec(marker)
  const pid = Number(match?.[1])
  if (!match || pid > 0x7fffffff) throw conflict()
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (code(error) === 'ESRCH') {
      await release(folder, marker)
      return false
    }
    if (code(error) !== 'EPERM') throw error
  }
  if (Date.now() - (await stat(join(folder, marker))).mtimeMs > silence) {
    await release(folder, marker)
    return false
  }
  return true
}

/** Coordinate writers on the same computer. Never follow a link or remove a tree. */
export async function lock(index: string, { signal, onProgress }: CopyOptions) {
  const folder = join(dirname(index), `.${basename(index)}.lock`)
  const marker = `${process.pid}-${randomUUID()}`
  let empty = 0
  for (;;) {
    throwIfAborted(signal)
    try {
      await mkdir(folder, 0o700)
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      const active = await busy(folder).catch((error) => {
        if (code(error) === 'ENOENT') return false
        throw error
      })
      if (active === false) continue
      empty = active ? 0 : empty + 1
      if (empty >= 4)
        throw invalidInput(
          `The lock at ${folder} is empty. Check for another writer or choose a different index path.`,
        )
      onProgress?.({ phase: 'index', waiting: true, file: index, completed: 0, total: 0 })
      await wait(750, undefined, { signal })
      continue
    }
    try {
      await mkdir(join(folder, marker), 0o700)
    } catch (error) {
      await rmdir(folder)
      throw error
    }
    const timer = setInterval(() => {
      const now = new Date()
      // Nothing to do when the marker is gone. The search still has its result.
      utimes(join(folder, marker), now, now).catch(() => {})
    }, beat)
    timer.unref()
    return async () => {
      clearInterval(timer)
      await release(folder, marker).catch((error) => {
        if (code(error) !== 'ENOENT') throw error
      })
    }
  }
}
