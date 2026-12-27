import { expect, it } from 'vitest'
import { captions, cut } from '../src/cli/caption.ts'

const width = 100
const height = 120
/** A pattern of two grays, with a strip of one color and short lines of ink in it. */
function picture(from: number, to: number, paper: number, ink: number) {
  const data = new Uint8Array(width * height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const inside = y >= from && y < to
      const letter = y > from + 5 && y < from + 14 && x > 9 && x < 60 && x % 4 === 0
      data[i] = inside ? (letter ? ink : paper + (i % 3)) : (x + y) % 16 < 9 ? 60 : 150
    }
  return { data, width, height }
}

it('finds a dark or light strip below and above a picture', () => {
  expect(captions(picture(100, 120, 0, 255))).toEqual([{ from: 100, to: 120 }])
  expect(captions(picture(100, 120, 250, 0))).toEqual([{ from: 100, to: 120 }])
  expect(captions(picture(0, 20, 0, 255))).toEqual([{ from: 0, to: 20 }])
})

it('finds none in a picture without a strip, in an empty strip and on a plain page', () => {
  expect(captions(picture(0, 0, 0, 0))).toEqual([])
  expect(captions(picture(100, 120, 0, 0))).toEqual([])
  expect(captions({ data: new Uint8Array(width * height).fill(255), width, height })).toEqual([])
})

it('doubles a small strip and keeps a large one', () => {
  const small = cut(
    { data: Uint8Array.of(0, 0, 10, 20, 30, 40), width: 2, height: 3 },
    { from: 1, to: 3 },
  )
  expect(small).toMatchObject({ width: 4, height: 4, scale: 2 })
  expect([...small.data]).toEqual([10, 15, 20, 20, 20, 25, 30, 30, 30, 35, 40, 40, 30, 35, 40, 40])
  const large = cut({ data: new Uint8Array(400), width: 2, height: 200 }, { from: 10, to: 200 })
  expect(large).toMatchObject({ width: 2, height: 190, scale: 1 })
})
