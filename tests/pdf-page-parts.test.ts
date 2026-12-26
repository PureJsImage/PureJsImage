import { expect, it } from 'vitest'
import { sheet } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

let seed = 5
function random(most: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return ((seed >>> 8) / 2 ** 24) * most
}

/** Compare parts of a page with the same rows and columns of the whole page. */
async function compare(file: Uint8Array, parts: number, scale: number) {
  const whole = await drawn(file, { scale })
  const rows = whole.data.length / 3 / whole.width
  for (let i = 0; i < parts; i++) {
    const [width, height] = [20 + Math.floor(random(120)), 20 + Math.floor(random(60))]
    const x = Math.floor(random(whole.width - width))
    const y = Math.floor(random(rows - height))
    const part = await drawn(file, { scale, region: { x, y, width, height } })
    const expected = new Uint8Array(3 * width * height)
    for (let row = 0; row < height; row++) {
      const from = 3 * ((y + row) * whole.width + x)
      expected.set(whole.data.subarray(from, from + 3 * width), 3 * row * width)
    }
    expect(Buffer.compare(part.data, expected), `part ${x} ${y} ${width} ${height}`).toBe(0)
  }
}

it('draws the letters in a part of a page as in the whole page', async () => {
  // The mask of a letter is made once, at the first place on the page. At this scale the edges of
  // many letters lie on a border between two shades, where another place can round another way.
  const at = (most: number) => Math.round(100 * random(most)) / 100
  for (const size of [10, 12]) {
    const words = Array.from({ length: 700 }, () => ['Rag & bone', at(560), at(780), size] as const)
    await compare(sheet(words), 25, 1)
  }
})

it('draws the lines in a part of a page as in the whole page', async () => {
  const code = Array.from({ length: 300 }, (_, i) => {
    const [x, y] = [random(600).toFixed(2), random(780).toFixed(2)]
    const points = [0, 1, 2, 3, 4, 5].map(() => (random(60) - 30).toFixed(2)).join(' ')
    // Pointed corners and wide pens reach farther than the points of a line.
    const paint = ['S', 'f', 'B', '[4 3] 0 d s [] 0 d', 'f*'][i % 5]
    return `q ${1 + (i % 7)} w 1 0 0 1 ${x} ${y} cm 0 0 m ${points} c ${random(40).toFixed(1)} 3 l ${paint} Q`
  }).join(' ')
  await compare(pageFile(code, '', [], '', '', '612 792'), 40, 1.3)
})
