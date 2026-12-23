import { expect, it } from 'vitest'
import { Canvas } from '../src/blocks/results/canvas.ts'

function drawn(text: string) {
  const canvas = new Canvas(6, 7)
  canvas.text(text, 0, 0, 1, 6)
  return canvas.data.join()
}

it('has a letter for each character in the name of a page or layer', () => {
  for (const letter of 'paper-2_b.pdf#dataset=10') expect(drawn(letter)).not.toBe(drawn('?'))
  expect(drawn('~')).toBe(drawn('?'))
})
