import { sourcesOf } from '../collect/disk.ts'
import { namesIn, type TableNameOptions, type TableNames } from './folder-names.ts'
import type { Host } from './host.ts'

export async function inFolder(
  input: string | readonly string[],
  options: TableNameOptions,
  nodeInput: (path: string) => Host,
): Promise<TableNames> {
  const { files, skipped } = await sourcesOf(
    typeof input === 'string' ? [input] : input,
    '',
    options,
  )
  const pdfs = files.filter(({ name }) => /\.pdf$/iu.test(name))
  return namesIn(
    pdfs.map(({ name, path }) => ({ name, open: () => nodeInput(path) })),
    options,
    skipped.length + files.length - pdfs.length,
  )
}
