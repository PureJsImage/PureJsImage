import type { ImageInput } from '../source.ts'
import { browserInput } from '../view/browser-input.ts'
import { answersOf } from './file.ts'
import { checkedJob } from './job.ts'
import type { CollectOptions, FileAnswers, Job } from './types.ts'

export { csvOf } from './table.ts'
export type * from './types.ts'

/** A file with a name of its own, for bytes and URLs. */
export interface NamedFile {
  readonly name: string
  readonly input: ImageInput | URL
}

const nameOf = (file: File) => file.webkitRelativePath || file.name

/**
 * Ask the questions of a job about each file. The answers of a file come as soon as it is read, so
 * that only one file is in memory.
 */
export async function* collect(
  files: Iterable<File | NamedFile> | AsyncIterable<File | NamedFile>,
  job: Job,
  options: CollectOptions = {},
): AsyncGenerator<FileAnswers, void, undefined> {
  const checked = await checkedJob(job)
  for await (const file of files) {
    const { name, input } = 'input' in file ? file : { name: nameOf(file), input: file }
    yield await answersOf({ name, host: browserInput(input) }, checked, options)
  }
}
