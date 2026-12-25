import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { openImage } from 'purejsimage'

/** The samples of a file or typed array as a short text, to compare with another program. */
export const sha256 = ({ buffer, byteOffset, byteLength }: ArrayBufferView) =>
  createHash('sha256')
    .update(new Uint8Array(buffer, byteOffset, byteLength))
    .digest('hex')

export const pixelsOf = (input: Uint8Array | string) => openImage(input).pixels()

/** A failed `deepEqual` of long arrays can take all memory. */
export const same = (a: Uint8Array, b: Uint8Array) => assert(Buffer.compare(a, b) === 0)
