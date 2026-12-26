import { basename, dirname, relative, sep } from 'node:path'
import { invalidInput } from '../errors.ts'
import { enumerate } from '../inspect/directory.ts'
import { nodeFormats } from '../inspect/node-formats.ts'
import { fileInfo, namedPath } from '../inspect/node-input.ts'
import { FileSource } from '../node-source.ts'
import type { Input } from './folders.ts'
import { changesOf, checkOptions, inputOf, isList, type Listed } from './input.ts'
import type { Failure } from './report.ts'
import type { ChangeOptions, ChangeReport } from './types.ts'

export type * from './types.ts'

interface Version {
  readonly folder: boolean
  readonly inputs: readonly Input[]
  readonly failed: readonly Failure[]
  verify?(): Promise<void>
}

const skippedFor: Readonly<Record<string, string>> = {
  unreadable: 'Check the file permissions.',
  depth: 'This folder is too deep. Compare it separately.',
  symlink: 'This is a link. Put the file itself into the folder.',
}

async function folderOf(path: string, side: string, options: ChangeOptions): Promise<Version> {
  const { files, skipped, verify } = await enumerate(
    path,
    options.signal ? { signal: options.signal } : {},
  )
  const inputs = files.flatMap(({ name, input }): Input[] =>
    input instanceof FileSource ? [{ file: name, source: input }] : [],
  )
  const failed = skipped
    .filter(({ reason }) => reason !== 'hidden')
    .map(({ path, reason }) => ({
      file: `${side}/${path}`,
      message: skippedFor[reason] ?? 'Choose a short, portable name for this file or folder.',
    }))
  return { folder: true, inputs, failed, verify }
}

/** The folder that all paths have in common. */
function commonFolder(paths: readonly string[]) {
  let folder = dirname(paths[0] ?? '')
  for (const path of paths)
    while (
      dirname(folder) !== folder &&
      !path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
    )
      folder = dirname(folder)
  return folder
}

async function opened(path: string) {
  if (/^https?:\/\//iu.test(path))
    throw invalidInput('Download the files first. findChanges reads local files and bytes.')
  return FileSource.open(await namedPath(path))
}

async function versionOf(
  files: string | Listed | Iterable<string | Listed>,
  side: string,
  options: ChangeOptions,
): Promise<Version> {
  if (typeof files === 'string') {
    if (!files) throw invalidInput(`Choose the folder or file of the ${side} version.`)
    if ((await fileInfo(files))?.isDirectory()) return folderOf(files, side, options)
    const input = { file: basename(files), source: await opened(files) }
    return { folder: false, inputs: [input], failed: [] }
  }
  if (!isList(files)) return { folder: false, inputs: [await inputOf(files)], failed: [] }
  const list = [...files]
  const paths = list.filter((item) => typeof item === 'string')
  const folder = commonFolder(paths)
  const inputs: Input[] = []
  for (const [i, item] of list.entries())
    inputs.push(
      typeof item === 'string'
        ? { file: relative(folder, item).split(sep).join('/'), source: await opened(item) }
        : await inputOf(item, i),
    )
  return { folder: true, inputs, failed: [] }
}

/** Say what changed between two folders of pictures, two PDF files or two pictures. */
export async function findChanges(
  old: string | Listed | Iterable<string | Listed>,
  next: string | Listed | Iterable<string | Listed>,
  options: ChangeOptions = {},
): Promise<ChangeReport> {
  checkOptions(options)
  const [before, after] = [
    await versionOf(old, 'old', options),
    await versionOf(next, 'new', options),
  ]
  if (before.folder !== after.folder)
    throw invalidInput('Pass two folders, two lists of files, two PDF files or two pictures.')
  const report = await changesOf(
    {
      old: before.inputs,
      next: after.inputs,
      pair: !before.folder,
      failed: [...before.failed, ...after.failed],
    },
    nodeFormats,
    options,
  )
  await before.verify?.()
  await after.verify?.()
  return report
}
