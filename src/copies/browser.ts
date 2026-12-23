import { browserPlatform } from '../browser-platform.ts'
import { invalidInput } from '../errors.ts'
import type { NamedInput } from '../inspect/types.ts'
import { save } from './cache.ts'
import { browserInput, checkOptions, run } from './run.ts'
import type { CopyOptions } from './types.ts'

export async function findCopies(
  files: Iterable<File | NamedInput>,
  options: CopyOptions & { index?: Uint8Array } = {},
) {
  checkOptions(options)
  if (typeof files === 'string')
    throw invalidInput('Select files in the browser and pass the File objects.')
  if (options.index !== undefined && !(options.index instanceof Uint8Array))
    throw invalidInput('Pass the saved index as a Uint8Array.')
  const inputs = []
  for (const item of files) inputs.push(await browserInput(item))
  const { report, cache, changed } = await run(inputs, options.index, options, browserPlatform)
  return { ...report, index: changed || !options.index ? save(cache) : options.index }
}
