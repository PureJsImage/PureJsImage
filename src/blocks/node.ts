import { localInput } from '../inspect/node-input.ts'
import type { ImageInput } from '../node-source.ts'
import {
  type Chain,
  createEntry,
  type OpenOptions,
  type Program,
  type RunOptions,
} from './chain.ts'

export * from './public.ts'

const entry = createEntry<ImageInput>(
  localInput,
  async () => (await import('../node-platform.ts')).nodePlatform,
  undefined,
  async (bytes) => (await import('../view/node-disk.ts')).nodeDisk(bytes),
)

/** Choose one image in a local file, Zarr root, URL or bytes. Reads the headers, not the pixels. */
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
