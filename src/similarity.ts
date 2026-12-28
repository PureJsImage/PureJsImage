import { type AbortOptions, throwIfAborted } from './abort.ts'
import { invalidInput } from './errors.ts'
import { fingerprint, side } from './fingerprint.ts'
import type { Image } from './image-core.ts'
import { readPixels } from './pipeline.ts'

/**
 * Hash the current still image or selected frame into 16 lowercase hex digits.
 * Call autoOrient() first to compare display orientations. The hash uses a
 * 32 × 32 grayscale preview over white and compares its first 8 × 8 DCT
 * coefficients to the median. Flat colors can have identical hashes.
 * Keep stored fingerprints separate from Jimp hashes and cryptographic digests.
 */
export async function perceptualHash<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: AbortOptions = {},
): Promise<string> {
  if (!image || typeof image.resize !== 'function') throw invalidInput('Expected an image')
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected perceptual hash options')
  const { signal } = options
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidInput('Expected an AbortSignal')
  throwIfAborted(signal)
  const { result: pixels } = await image
    .resize({ width: side, height: side, fit: 'fill', kernel: 'lanczos3' })
    [readPixels]({ format: 'rgba8', compare: true, ...(signal && { signal }) })
  throwIfAborted(signal)
  if (pixels?.format !== 'rgba8') throw invalidInput('Expected RGBA8 perceptual hash pixels')
  return fingerprint(pixels.data)
}

const validHash = (hash: string) => typeof hash === 'string' && /^[0-9a-f]{16}$/i.test(hash)

/** Count differing bits in two 16-digit hex hashes. Returns an integer from 0 to 64. */
export function hammingDistance(a: string, b: string): number {
  if (!validHash(a) || !validHash(b))
    throw invalidInput('Expected two hashes of 16 hexadecimal digits each')
  let count = 0
  for (let i = 0; i < 16; i += 8) {
    let bits = Number.parseInt(a.slice(i, i + 8), 16) ^ Number.parseInt(b.slice(i, i + 8), 16)
    while (bits !== 0) {
      bits &= bits - 1
      count++
    }
  }
  return count
}
