// The root entry takes these two from here. purejsimage/blocks has more, which would load with them.

import type { Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { Opening } from './chain.ts'
import { createEntry, type OpenOptions, type RunOptions } from './entry.ts'

const entry = createEntry<ImageInput>(
  async (input, options) => (await import('../inspect/source.ts')).inspectionInput(input, options),
  async () => (await import('../browser-platform.ts')).browserPlatform,
  undefined,
  async () => (await import('../view/browser-disk.ts')).browserDisk(),
)

/**
 * Choose one image in any file that `inspect` opens. Nothing is read until a result is asked for.
 * Await it to find a bad file early.
 */
export const openImage: (input: ImageInput | URL, options?: OpenOptions) => Opening =
  entry.openImage

/** Check a saved program and return its chain. Ask it for `results()`, or go on with more steps. */
export const run: (
  input: ImageInput | URL,
  program: Program,
  options?: RunOptions<ImageInput | URL>,
) => Opening = entry.run
