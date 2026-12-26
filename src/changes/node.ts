import { invalidInput } from '../errors.ts'
import { enumerate } from '../inspect/directory.ts'
import { nodeFormats } from '../inspect/node-formats.ts'
import { FileSource } from '../node-source.ts'
import { Folders, type Input } from './folders.ts'
import { reportOf } from './report.ts'
import type { ChangeOptions, ChangeReport } from './types.ts'

async function filesOf(folder: string, side: string, options: ChangeOptions) {
  const { files, skipped, verify } = await enumerate(
    folder,
    options.signal ? { signal: options.signal } : {},
  )
  const inputs = files.flatMap(({ name, input }): Input[] =>
    input instanceof FileSource ? [{ file: name, source: input }] : [],
  )
  const failed = skipped
    .filter(({ reason }) => reason !== 'hidden')
    .map(({ path, reason }) => ({
      file: `${side}/${path}`,
      message:
        reason === 'unreadable'
          ? 'Check the file permissions.'
          : reason === 'depth'
            ? 'This folder is too deep. Compare it separately.'
            : reason === 'symlink'
              ? 'This is a link. Put the file itself into the folder.'
              : 'Choose a short, portable name for this file or folder.',
    }))
  return { inputs, failed, verify }
}

export async function compareFolders(
  old: string,
  next: string,
  options: ChangeOptions = {},
): Promise<ChangeReport> {
  if (!old || !next) throw invalidInput('Choose the folder of each version.')
  const [before, after] = [await filesOf(old, 'old', options), await filesOf(next, 'new', options)]
  const folders = new Folders(nodeFormats, options)
  const pictures = await folders.run(before.inputs, after.inputs)
  await before.verify()
  await after.verify()
  return reportOf(pictures, [...before.failed, ...after.failed, ...folders.failed], folders.notes)
}
