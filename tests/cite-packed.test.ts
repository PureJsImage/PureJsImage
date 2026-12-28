import { expect, it } from 'vitest'
import { colorsOf, grayOf, packed } from '../src/cite/packed.ts'

/** Every length of a run and of a list, up to more than one count can say. */
const page = (() => {
  const colors: number[] = []
  for (let n = 1; n < 300; n += n < 5 ? 1 : 41) {
    for (let i = 0; i < n; i++) colors.push(i % 251, 7, 9)
    for (let i = 0; i < 9 * n; i++) colors.push(n % 256, 255, 255)
  }
  return { data: Uint8Array.from(colors), width: colors.length / 3, height: 1 }
})()

it('gives back every pixel of a packed page', () => {
  const small = packed(page)
  expect(small?.runs.length).toBeLessThan(page.data.length / 3)
  expect(small && colorsOf(small)).toEqual(page)
  expect(small && grayOf(small)).toEqual(grayOf(page))
  expect(grayOf(page).data.slice(0, 2)).toEqual(Uint8Array.of(5, 178))
})

it('does not pack pixels that need more than half of their memory', () => {
  const noise = Uint8Array.from({ length: 3000 }, (_, i) => (i * i) % 251)
  expect(packed({ data: noise, width: 1000, height: 1 })).toBeUndefined()
})
