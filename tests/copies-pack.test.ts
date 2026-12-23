import { describe, expect, it } from 'vitest'
import { pack, shelve, unpack, whole } from '../src/copies/pack.ts'
import { reduce } from '../src/locate/features.ts'

function randomNumbers(seed: number) {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

describe('pictures that wait in memory', () => {
  it('come back sample for sample', () => {
    const random = randomNumbers(20261222)
    for (let round = 0; round < 300; round++) {
      const [width, height] = [1 + Math.floor(random() * 70), 1 + Math.floor(random() * 40)]
      const noise = [0, 1, 6, 40, 256][round % 5] ?? 0
      const slope = random() * 9
      const data = Uint8Array.from(
        { length: width * height },
        (_, i) => slope * (i % width) + Math.floor(i / width) + random() * noise,
      )
      const packed = pack({ width, height, data })
      expect(unpack(packed)).toEqual({ width, height, data })
      // Four bits for a run of 16, and never more than the samples themselves.
      expect(packed.bits.length).toBeLessThanOrEqual(
        data.length + height * Math.ceil(width / 16) + 2,
      )
    }
  })

  it('hides behind a small picture and shares it with a copy of the entry', () => {
    const data = Uint8Array.from({ length: 800 * 600 }, (_, i) => (i % 800) / 4 + ((i * 7) % 5))
    const detail = Uint8Array.from({ length: 64 * 576 }, (_, i) => (i * i) % 251)
    const gray = { width: 800, height: 600, data, detail }
    const small = shelve(gray)
    expect(small).toEqual(reduce({ width: 800, height: 600, data }, 64))
    expect(whole({ ...{ gray: small } }.gray)).toEqual(gray)
    expect(pack(gray).bits.length).toBeLessThan(0.6 * data.length)
    const tiny = { width: 60, height: 60, data: data.slice(0, 3600) }
    expect(whole(shelve(tiny))).toBe(tiny)
  })
})
