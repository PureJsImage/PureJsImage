import { browserFormats } from '../inspect/browser-formats.ts'
import { changesOf, checkOptions, inputOf, isList, type Listed } from './input.ts'
import type { ChangeOptions, ChangeReport } from './types.ts'

export type * from './types.ts'

async function inputs(files: Listed | Iterable<Listed>) {
  if (!isList(files)) return [await inputOf(files)]
  return Promise.all([...files].map(inputOf))
}

/** Say what changed between two lists of files, two PDF files or two pictures. */
export async function findChanges(
  old: Listed | Iterable<Listed>,
  next: Listed | Iterable<Listed>,
  options: ChangeOptions = {},
): Promise<ChangeReport> {
  checkOptions(options)
  const pair = !isList(old) && !isList(next)
  const versions = { old: await inputs(old), next: await inputs(next), pair }
  return changesOf(versions, browserFormats, options)
}
