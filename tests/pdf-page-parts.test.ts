import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { sheet } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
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

it('draws long paths in a part of a page as in the whole page', async () => {
  // Most of these paths lie outside of a part. Some have curves, clips or numbers in other forms.
  const code = Array.from({ length: 160 }, (_, i) => {
    const [x, y] = [random(560), random(740)]
    const at = () => `${(x + random(50)).toFixed(3)} ${(y + random(50)).toFixed(3)}`
    const steps = [
      `${at()} l`,
      `${at()} ${at()} v`,
      `${at()} ${at()} y`,
      `${at()} ${at()} ${at()} c`,
      `+${at()} l`,
      `h ${at()} m ${at()} l`,
      `${Math.round(x)}. .5 l`,
    ]
    const paths = Array.from({ length: 12 }, () => steps[Math.floor(random(7))]).join('\n')
    const paint = ['S', 'f*', 's', 'B', 'W n'][i % 5]
    return `q 0.${i % 9} g ${i % 4} w ${at()} m ${paths} ${paint} ${at()} 20 9 re f Q`
  })
  await compare(pageFile(code.join('\n'), '', [], '', '', '612 792'), 30, 1.3)
})

it('draws a path that goes on after other commands in a part of a page', async () => {
  // These commands begin like those that paint a path, which is far away from most parts so far.
  const others = ['BX EX', 'BT ET', '/DeviceGray cs .5 sc', '/Span BMC EMC', 'f* 300 40 m', '']
  for (const other of others) {
    const code = `4 w 40 40 m 60 50 l ${other} 580 760 l 40 760 l S`
    await compare(pageFile(code, '', [], '', '', '612 792'), 12, 1)
  }
})

describe('a part of a large picture', () => {
  const page = async (
    code: string,
    width: number,
    height: number,
    more = '',
    mask: string[] = [],
  ) => {
    // Shades that change slowly, with a sharp edge every 256 steps.
    const pixels = new Uint8Array(width * height)
    for (let i = 0; i < pixels.length; i++) pixels[i] = ((i % width) >> 1) + (i >> 13)
    const jpeg = await sharp(pixels, { raw: { width, height, channels: 1 } })
      .jpeg()
      .toBuffer()
    const picture = `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode${more}`
    return pageFile(
      code,
      '/XObject<</X 5 0 R>>',
      [streamObject(picture, jpeg.toString('latin1')), ...mask],
      '',
      '',
      '612 792',
    )
  }
  const places = ['550.3 0 0 700.7 20.2 40.6 cm /X Do', '0 600.5 -500.25 0 540 60 cm /X Do']

  it('shows the same pixels in a smaller and in a larger picture', async () => {
    for (const [i, code] of places.entries())
      await compare(await page(code, 1100, 960), 3, i ? 1.9 : 1.2)
  })

  it('shows the same pixels when it stands in several places', async () => {
    // The second place is some whole pixels away, the third a part of a pixel, the last both.
    const place = '550.25 0 0 700.5 20.25 40.5 cm /X Do'
    const code = ['0 0', '60 -40', '.3 .4', '-30.2 40.3'].map(
      (move, i) => `q ${40 + 60 * i} 40 60 700 re W n 1 0 0 1 ${move} cm ${place} Q`,
    )
    await compare(await page(code.join(' '), 1100, 960), 3, 1)
    // A larger picture takes the cells of its first place, so each part shows this place too.
    const large = ['.3 .4', '60 -40', '-30.2 40.3'].map(
      (move, i) => `q ${40 + 60 * i} 40 60 700 re W n 1 0 0 1 ${move} cm ${place} Q`,
    )
    await compare(await page([`q ${place} Q`, ...large].join(' '), 2060, 1950), 3, 1)
  })

  it('shows the same pixels behind a mask of the same size', async () => {
    const [width, height] = [1100, 960]
    const bits = Uint8Array.from(
      { length: Math.ceil(width / 8) * height },
      (_, i) => (i * 37) % 251,
    )
    const mask = streamObject(
      `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ImageMask true`,
      Buffer.from(bits).toString('latin1'),
    )
    const file = await page(places[0] ?? '', width, height, '/Mask 6 0 R', [mask])
    await compare(file, 2, 1.9)
    await compare(file, 2, 1.2)
  })
})
