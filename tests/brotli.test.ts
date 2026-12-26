import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  decodeBrotli,
  decodeUncompressedBrotli,
  encodeBrotli,
  encodeUncompressedBrotli,
} from '../src/codecs/brotli.ts'

const pattern = (bytes: number): Uint8Array =>
  Uint8Array.from({ length: bytes }, (_, index) => (index * 37 + Math.floor(index / 251)) & 255)

describe('first-party Brotli', () => {
  it.each([1, 17, 65_535, 65_536, 65_537, 131_089])(
    'round trips %i compressed bytes and agrees with the Node oracle',
    (bytes) => {
      const input = pattern(bytes)
      const encoded = encodeBrotli(input)
      expect(new Uint8Array(brotliDecompressSync(encoded))).toEqual(input)
      expect(decodeBrotli(encoded, { maxOutputBytes: bytes })).toEqual(input)
    },
  )

  it('uses a backward copy to actually compress repeated metadata', () => {
    const input = Uint8Array.from({ length: 4096 }, (_, index) => index & 3)
    const encoded = encodeBrotli(input)

    expect(encoded.byteLength).toBeLessThan(input.byteLength)
    expect(new Uint8Array(brotliDecompressSync(encoded))).toEqual(input)
    expect(decodeBrotli(encoded, { maxOutputBytes: input.byteLength })).toEqual(input)
  })

  // Pseudo-random bytes with repeats, in three byte ranges that select different context modes.
  const mixed = (length: number, kind: number): Uint8Array => {
    const bytes = new Uint8Array(length)
    let seed = length * 31 + kind
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed / 2_147_483_648
    }
    for (let index = 0; index < length; index += 1) {
      const repeated = index > 90 && random() < 0.6 ? bytes[index - 90] : undefined
      const base = kind === 1 && (index & 3) !== 0 ? 0 : kind === 2 ? 128 : 0
      const range = kind === 1 && (index & 3) !== 0 ? 4 : kind === 2 ? 128 : 200
      bytes[index] = repeated ?? base + Math.floor(random() * range)
    }
    return bytes
  }

  it.each([0, 1, 2])('decodes other encoders at every effort, mode and window, data %i', (kind) => {
    let decoded = 0
    for (const length of [1, 40, 900, 20_000]) {
      const input = mixed(length, kind)
      for (const quality of [1, 5, 9, 11]) {
        for (const mode of [0, 1, 2]) {
          for (const window of [10, 16, 22]) {
            const encoded = brotliCompressSync(input, {
              params: {
                [constants.BROTLI_PARAM_QUALITY]: quality,
                [constants.BROTLI_PARAM_MODE]: mode,
                [constants.BROTLI_PARAM_LGWIN]: window,
                [constants.BROTLI_PARAM_NPOSTFIX]: mode === 2 ? 1 : 0,
                [constants.BROTLI_PARAM_NDIRECT]: mode === 2 ? 12 : 0,
              },
            })
            try {
              expect(decodeBrotli(encoded, { maxOutputBytes: length })).toEqual(input)
              decoded += 1
            } catch (error) {
              expect(error).toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
            }
          }
        }
      }
    }
    expect(decoded).toBeGreaterThan(120)
  })

  it('rejects streams that need the built-in word list', () => {
    const encoded = brotliCompressSync(Buffer.from('the government of the United States'))
    expect(() => decodeBrotli(encoded, { maxOutputBytes: 1_000 })).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_OPERATION',
        message: expect.stringContaining('built-in word list'),
      }),
    )
  })

  it('bounds compressed output before decoding literals', () => {
    const encoded = encodeBrotli(pattern(17))
    expect(() => decodeBrotli(encoded, { maxOutputBytes: 16 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
  })

  it.each([0, 1, 17, 65_535, 65_536, 65_537, 131_089])(
    'round trips %i uncompressed bytes and agrees with the Node oracle',
    (bytes) => {
      const input = pattern(bytes)
      const encoded = encodeUncompressedBrotli(input)
      expect(new Uint8Array(brotliDecompressSync(encoded))).toEqual(input)
      expect(decodeUncompressedBrotli(encoded, { maxOutputBytes: bytes })).toEqual(input)
    },
  )

  it('fails before declared output exceeds its budget', () => {
    const encoded = encodeUncompressedBrotli(pattern(17))
    expect(() => decodeUncompressedBrotli(encoded, { maxOutputBytes: 16 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
  })

  it('rejects nonzero alignment and terminal padding', () => {
    const alignment = encodeUncompressedBrotli(pattern(17))
    alignment[3] = (alignment[3] ?? 0) | 0x80
    expect(() => decodeUncompressedBrotli(alignment, { maxOutputBytes: 17 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )

    const terminal = encodeUncompressedBrotli(pattern(17))
    terminal[terminal.length - 1] = 0x07
    expect(() => decodeUncompressedBrotli(terminal, { maxOutputBytes: 17 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  })

  it('rejects compressed meta-blocks without a platform fallback', () => {
    const compressed = Uint8Array.of(
      0x1b,
      0x10,
      0x00,
      0x00,
      0x24,
      0xc4,
      0xc6,
      0xda,
      0x20,
      0x14,
      0x8b,
      0x02,
      0x80,
      0xbb,
      0x65,
      0x59,
      0x90,
      0x44,
      0x02,
      0x98,
      0x23,
    )
    expect(() => decodeUncompressedBrotli(compressed, { maxOutputBytes: 17 })).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
  })
})
