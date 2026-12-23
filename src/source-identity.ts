import { throwIfAborted } from './abort.ts'
import { invalidInput } from './errors.ts'
import type { ImageSource } from './source.ts'
import type { ContentSourceIdentity } from './source-identity-contract.ts'

export type {
  ContentSourceIdentity,
  IdentifiedImageSource,
  LocalFileSourceIdentity,
  RemoteSourceIdentity,
  SessionSourceIdentity,
  SourceIdentity,
} from './source-identity-contract.ts'

import { normalizeSourceIdentity, validSize } from './source-identity-values.ts'

export { imageSourceIdentity } from './source-identity-contract.ts'
export {
  createSessionSourceIdentity,
  getImageSourceIdentity,
  normalizeSourceIdentity,
} from './source-identity-values.ts'

const initialHash = Uint32Array.of(
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
)

const roundConstants = Int32Array.of(
  0x428a2f98,
  0x71374491,
  0xb5c0fbcf,
  0xe9b5dba5,
  0x3956c25b,
  0x59f111f1,
  0x923f82a4,
  0xab1c5ed5,
  0xd807aa98,
  0x12835b01,
  0x243185be,
  0x550c7dc3,
  0x72be5d74,
  0x80deb1fe,
  0x9bdc06a7,
  0xc19bf174,
  0xe49b69c1,
  0xefbe4786,
  0x0fc19dc6,
  0x240ca1cc,
  0x2de92c6f,
  0x4a7484aa,
  0x5cb0a9dc,
  0x76f988da,
  0x983e5152,
  0xa831c66d,
  0xb00327c8,
  0xbf597fc7,
  0xc6e00bf3,
  0xd5a79147,
  0x06ca6351,
  0x14292967,
  0x27b70a85,
  0x2e1b2138,
  0x4d2c6dfc,
  0x53380d13,
  0x650a7354,
  0x766a0abb,
  0x81c2c92e,
  0x92722c85,
  0xa2bfe8a1,
  0xa81a664b,
  0xc24b8b70,
  0xc76c51a3,
  0xd192e819,
  0xd6990624,
  0xf40e3585,
  0x106aa070,
  0x19a4c116,
  0x1e376c08,
  0x2748774c,
  0x34b0bcb5,
  0x391c0cb3,
  0x4ed8aa4a,
  0x5b9cca4f,
  0x682e6ff3,
  0x748f82ee,
  0x78a5636f,
  0x84c87814,
  0x8cc70208,
  0x90befffa,
  0xa4506ceb,
  0xbef9a3f7,
  0xc67178f2,
)

/** Mix whole blocks of 64 bytes into the state. All sums keep their low 32 bits. */
function compress(state: Uint32Array, words: Int32Array, bytes: Uint8Array, blocks: number) {
  let s0 = Number(state[0]) | 0,
    s1 = Number(state[1]) | 0,
    s2 = Number(state[2]) | 0,
    s3 = Number(state[3]) | 0,
    s4 = Number(state[4]) | 0,
    s5 = Number(state[5]) | 0,
    s6 = Number(state[6]) | 0,
    s7 = Number(state[7]) | 0
  for (let block = 0, at = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++, at += 4)
      words[i] =
        (Number(bytes[at]) << 24) |
        (Number(bytes[at + 1]) << 16) |
        (Number(bytes[at + 2]) << 8) |
        Number(bytes[at + 3])
    for (let i = 16; i < 64; i++) {
      const x = Number(words[i - 15]),
        y = Number(words[i - 2])
      const low = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
      const high = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
      words[i] = (Number(words[i - 16]) + low + Number(words[i - 7]) + high) | 0
    }
    let a = s0,
      b = s1,
      c = s2,
      d = s3,
      e = s4,
      f = s5,
      g = s6,
      h = s7
    for (let i = 0; i < 64; i++) {
      const sum1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const choose = g ^ (e & (f ^ g))
      const one = (h + sum1 + choose + Number(roundConstants[i]) + Number(words[i])) | 0
      const sum0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const majority = (a & b) | (c & (a | b))
      h = g
      g = f
      f = e
      e = (d + one) | 0
      d = c
      c = b
      b = a
      a = (one + sum0 + majority) | 0
    }
    s0 = (s0 + a) | 0
    s1 = (s1 + b) | 0
    s2 = (s2 + c) | 0
    s3 = (s3 + d) | 0
    s4 = (s4 + e) | 0
    s5 = (s5 + f) | 0
    s6 = (s6 + g) | 0
    s7 = (s7 + h) | 0
  }
  state.set([s0, s1, s2, s3, s4, s5, s6, s7])
}

export interface Sha256 {
  update(data: Uint8Array): void
  /** The hash in hexadecimal digits. Call it once, after the last update. */
  digest(): string
}

export class IncrementalSha256 implements Sha256 {
  readonly #state = Uint32Array.from(initialHash)
  readonly #words = new Int32Array(64)
  readonly #tail = new Uint8Array(64)
  #tailBytes = 0
  #totalBytes = 0

  update(data: Uint8Array): void {
    this.#totalBytes += data.byteLength
    let offset = 0
    if (this.#tailBytes > 0) {
      const amount = Math.min(64 - this.#tailBytes, data.byteLength)
      this.#tail.set(data.subarray(0, amount), this.#tailBytes)
      this.#tailBytes += amount
      offset += amount
      if (this.#tailBytes === 64) {
        compress(this.#state, this.#words, this.#tail, 1)
        this.#tailBytes = 0
      }
    }
    const blocks = Math.floor((data.byteLength - offset) / 64)
    if (blocks > 0) {
      compress(this.#state, this.#words, data.subarray(offset), blocks)
      offset += 64 * blocks
    }
    if (offset < data.byteLength) {
      this.#tail.set(data.subarray(offset), 0)
      this.#tailBytes = data.byteLength - offset
    }
  }

  digest(): string {
    const final = new Uint8Array(128)
    final.set(this.#tail.subarray(0, this.#tailBytes))
    final[this.#tailBytes] = 0x80
    const finalBytes = this.#tailBytes < 56 ? 64 : 128
    const bitLength = BigInt(this.#totalBytes) * 8n
    const view = new DataView(final.buffer)
    view.setUint32(finalBytes - 8, Number((bitLength >> 32n) & 0xffff_ffffn), false)
    view.setUint32(finalBytes - 4, Number(bitLength & 0xffff_ffffn), false)
    compress(this.#state, this.#words, final, finalBytes / 64)
    let output = ''
    for (const word of this.#state) output += word.toString(16).padStart(8, '0')
    return output
  }
}

export interface SourceHashProgress {
  readonly bytesRead: number
  readonly totalBytes: number
}

export interface HashImageSourceOptions {
  readonly chunkBytes?: number
  readonly maxBytes?: number
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: Readonly<SourceHashProgress>) => void
}

export const hashImageSource = (
  source: ImageSource,
  options: Readonly<HashImageSourceOptions> = {},
): Promise<ContentSourceIdentity> => hashSourceWith(new IncrementalSha256(), source, options)

/** `hashImageSource` with the SHA-256 of a platform. */
export const hashSourceWith = async (
  hash: Sha256,
  source: ImageSource,
  options: Readonly<HashImageSourceOptions> = {},
): Promise<ContentSourceIdentity> => {
  if (!validSize(source.size))
    throw invalidInput('ImageSource size must be a non-negative safe integer')
  const chunkBytes = options.chunkBytes ?? 1_048_576
  const maxBytes = options.maxBytes ?? Number.MAX_SAFE_INTEGER
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 8 * 1_024 * 1_024) {
    throw invalidInput('chunkBytes must be a safe integer from 1 through 8388608')
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || source.size > maxBytes) {
    throw invalidInput('ImageSource exceeds the configured hash byte limit')
  }
  let bytesRead = 0
  options.onProgress?.(Object.freeze({ bytesRead, totalBytes: source.size }))
  while (bytesRead < source.size) {
    throwIfAborted(options.signal)
    const amount = Math.min(chunkBytes, source.size - bytesRead)
    const data = await source.read(
      bytesRead,
      amount,
      options.signal === undefined ? {} : { signal: options.signal },
    )
    throwIfAborted(options.signal)
    if (data.byteLength !== amount)
      throw invalidInput('ImageSource changed or returned a short read while hashing')
    hash.update(data)
    bytesRead += amount
    options.onProgress?.(Object.freeze({ bytesRead, totalBytes: source.size }))
  }
  return normalizeSourceIdentity({
    kind: 'content',
    strength: 'strong',
    stability: 'content-addressed',
    algorithm: 'sha256',
    digest: hash.digest(),
    size: source.size,
  })
}
