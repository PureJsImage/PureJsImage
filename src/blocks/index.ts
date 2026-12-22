import { inspectionInput } from '../inspect/source.ts'
import type { ImageInput } from '../source.ts'
import {
  type Chain,
  createEntry,
  type OpenOptions,
  type Program,
  type RunOptions,
} from './chain.ts'

export * from './public.ts'

const entry = createEntry<ImageInput>(
  inspectionInput,
  async () => (await import('../browser-platform.ts')).browserPlatform,
  undefined,
  async () => (await import('../view/browser-disk.ts')).browserDisk(),
)

/** Choose one image in any file that `inspect` opens. Reads the headers, not the pixels. */
export function open(input: ImageInput | URL, options?: OpenOptions): Promise<Chain> {
  return entry.open(input, options)
}

/** Check a saved program, open its input and return the chain. */
export function run(
  input: ImageInput | URL,
  program: Program,
  options?: RunOptions,
): Promise<Chain> {
  return entry.run(input, program, options)
}
