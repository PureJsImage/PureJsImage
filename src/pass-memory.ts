import { ImageError, invalidInput, limitExceeded } from './errors.ts'
import type { WorkingMemoryBuffer } from './working-memory.ts'

export function passBytes(buffers: readonly WorkingMemoryBuffer[]) {
  let bytes = 0
  for (const buffer of buffers) {
    bytes += buffer.bytes
    if (buffer.bytes < 0 || !Number.isSafeInteger(bytes))
      throw limitExceeded('Working memory bound exceeds safe integer range')
  }
  return bytes
}

/** Check the whole job before opening its first sink. */
export function requireMemory(required: number, allowed: number) {
  if (!Number.isSafeInteger(allowed) || allowed < 1) throw invalidInput('Invalid maxManagedBytes')
  if (!Number.isSafeInteger(required) || required < 1 || required > allowed)
    throw new ImageError(
      'LIMIT_EXCEEDED',
      `The job needs ${required} bytes, above maxManagedBytes (${allowed}).`,
      {
        details: {
          stage: 'plan',
          limit: 'maxManagedBytes',
          unit: 'bytes',
          allowed,
          required,
          bytesWritten: 0,
        },
      },
    )
}
