import { basename } from 'node:path'
import type { ImageInput } from '../node-source.ts'
import { nodeInput } from '../view/node.ts'
import { answersOf } from './file.ts'
import {
  type Checked,
  type CheckOptions,
  type Collected,
  checkFolder as checkIn,
  collectFolder as collectIn,
  type FolderOptions,
} from './folder.ts'
import { checkedJob } from './job.ts'
import type { CollectOptions, FileAnswers, Job } from './types.ts'

export type { Checked, CheckOptions, Collected, FolderOptions } from './folder.ts'
export { csvOf } from './table.ts'
export type * from './types.ts'

/** A file with a name of its own, for bytes and URLs. */
export interface NamedFile {
  readonly name: string
  readonly input: ImageInput | URL
}

/**
 * Ask the questions of a job about each file. The answers of a file come as soon as it is read, so
 * that only one file is in memory.
 */
export async function* collect(
  files: Iterable<string | File | NamedFile> | AsyncIterable<string | File | NamedFile>,
  job: Job,
  options: CollectOptions = {},
): AsyncGenerator<FileAnswers, void, undefined> {
  const checked = await checkedJob(job)
  for await (const file of files) {
    const { name, input } =
      typeof file === 'string'
        ? { name: basename(file), input: file }
        : 'input' in file
          ? file
          : { name: file.webkitRelativePath || file.name, input: file }
    yield await answersOf({ name, host: nodeInput(input) }, checked, options)
  }
}

/**
 * Ask the questions of a job about every file of some folders or paths. `output` gets a table, a
 * report, and a citation with a picture for each value. A stopped run goes on with the same call.
 */
export const collectFolder = async (
  input: string | readonly string[],
  output: string,
  job: Job,
  options: FolderOptions = {},
): Promise<Collected> => collectIn(input, output, await checkedJob(job), options)

/** Open every citation of a result again, and say which files are gone, new or other ones. */
export const checkFolder = (output: string, options: CheckOptions = {}): Promise<Checked> =>
  checkIn(output, options)
