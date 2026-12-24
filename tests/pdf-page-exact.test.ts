import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

let seed = 11
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return (seed >>> 8) / 2 ** 24
}

it('mixes inks between the sixteen solid colors of pdfimages 26.01', async () => {
  const solid =
    'ffffff 00adef ec008c 2e3192 fff200 00a650 ed1c24 363639 231f20 000f24 240000 000002 1c1a00 001300 220000 000000'
      .split(' ')
      .map((color) => Number.parseInt(color, 16))
  const inks = Uint8Array.from({ length: 4 * 1600 }, (_, i) =>
    i < 64 ? (((i >> 2) >> (i & 3)) % 2) * 255 : Math.floor(random() * 256),
  )
  const page = await drawn(
    pageFile(
      '40 0 0 40 0 0 cm /X Do',
      '/XObject<</X 5 0 R>>',
      [
        streamObject(
          '/Subtype/Image/Width 40/Height 40/BitsPerComponent 8/ColorSpace/DeviceCMYK',
          Buffer.from(inks).toString('latin1'),
        ),
      ],
      '',
      '',
      '40 40',
    ),
  )
  const expected = new Uint8Array(4800)
  for (let p = 0; p < 1600; p++)
    for (let channel = 0; channel < 3; channel++) {
      let sum = 0
      for (let i = 0; i < 16; i++) {
        let part = ((Number(solid[i]) >> (16 - 8 * channel)) & 255) / 1
        for (let j = 0; j < 4; j++) {
          const amount = Number(inks[4 * p + j]) / 255
          part *= (i >> j) & 1 ? amount : 1 - amount
        }
        sum += part
      }
      expected[3 * p + channel] = Math.round(sum)
    }
  expect(page.data).toEqual(expected)
})

const axial = '/ShadingType 2/Coords[10 0 90 60]'
const radial = '/ShadingType 3/Coords[40 40 5 60 50 45]'
const ramp = '/Function<</FunctionType 2/Domain[0 1]/C0[1 .2 0]/C1[0 .4 1]/N 1.6>>'
it.each([
  ['axial', `${axial}${ramp}/Extend[true false]`],
  ['axial along the page', `/ShadingType 2/Coords[10 0 90 0]${ramp}`],
  ['axial up the page', `/ShadingType 2/Coords[0 10 0 90]${ramp}/Extend[true true]`],
  ['radial', `${radial}${ramp}/Extend[false true]`],
])(
  'gives an %s gradient the same colors behind a clip, in a box and in a region',
  async (_, dict) => {
    const file = (box: string, clip: string) =>
      pageFile(`${clip} /S sh`, `/Shading<</S<<${dict}/ColorSpace/DeviceRGB${box}>>>>`)
    const whole = await drawn(file('', ''))
    expect(new Set(whole.data).size).toBeGreaterThan(20)
    const doc = await openPdfPages(
      file('/BBox[20 10 80 90]', '50 5 m 95 50 l 50 95 l 5 50 l h W n'),
    )
    const part = await drawn(doc)
    let seen = 0,
      wrong = 0
    for (let y = 0; y < 100; y++)
      for (let x = 0; x < 100; x++) {
        const depth = 45 - Math.abs(x + 0.5 - 50) - Math.abs(y + 0.5 - 50)
        const inside = Math.min(depth, x - 19, 80 - x, y - 9, 90 - y)
        if (inside >= 1) {
          if (part.at(x, y) !== whole.at(x, y)) wrong++
          seen++
        } else if (inside <= -1 && part.at(x, y) !== 0xffffff) wrong++
      }
    expect(seen).toBeGreaterThan(2000)
    const region = await drawn(doc, { region: { x: 33, y: 21, width: 41, height: 37 } })
    for (let y = 0; y < 37; y++)
      for (let x = 0; x < 41; x++) if (region.at(x, y) !== part.at(x + 33, y + 21)) wrong++
    expect(wrong).toBe(0)
  },
)

it('averages a scan bit by bit, also behind a clip and as a stencil', async () => {
  const bits = Uint8Array.from({ length: 8 * 64 }, () => Math.floor(random() * 256))
  const picture = (dict: string) =>
    streamObject(
      `/Subtype/Image/Width 64/Height 64/BitsPerComponent 1${dict}`,
      Buffer.from(bits).toString('latin1'),
    )
  const draw = (dict: string) =>
    drawn(
      pageFile('16 0 0 16 0 0 cm /X Do', '/XObject<</X 5 0 R>>', [picture(dict)], '', '', '16 16'),
    )
  const scan = await draw('/ColorSpace/DeviceGray')
  const stencil = await draw('/ImageMask true')
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      let ones = 0
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const at = 4 * x + i
          ones += (Number(bits[(4 * y + j) * 8 + (at >> 3)]) >> (7 - (at & 7))) & 1
        }
      const gray = Math.round((255 * ones) / 16)
      expect(Math.abs((scan.at(x, y) & 255) - gray)).toBeLessThanOrEqual(1)
      expect(Math.abs((stencil.at(x, y) & 255) - gray)).toBeLessThanOrEqual(1)
    }
})

it('reads all forms of numbers in paths alike', async () => {
  const plain = await drawn(
    pageFile('10 20 m 80.5 25 l 60 -5 70 90.25 30 80 c h f 5 5 m 95 95 l S'),
  )
  const odd = await drawn(
    pageFile(
      '+10 20.00000000000000000001 m\n80.5%note\n25. l 060 -5.0 70 90.25 30 80 c h f 5 5 m 95. 0095 l\rS',
    ),
  )
  expect(odd.data).toEqual(plain.data)
})

it('paints thin lines the same in one read and in pieces', async () => {
  const lines = Array.from(
    { length: 60 },
    () => `${[0, 0, 0, 0].map(() => (random() * 100).toFixed(2)).join(' ')}`,
  ).map((p) => p.replace(/^(\S+ \S+) /, '$1 m ').concat(' l S'))
  const doc = await openPdfPages(pageFile(`.3 w 5 5 90 90 re W n ${lines.join(' ')}`))
  const whole = await drawn(doc, { width: 200 })
  let wrong = 0
  for (const region of [
    { x: 0, y: 0, width: 77, height: 200 },
    { x: 77, y: 31, width: 123, height: 9 },
  ]) {
    const part = await drawn(doc, { width: 200, region })
    for (let y = 0; y < region.height; y++)
      for (let x = 0; x < region.width; x++)
        if (part.at(x, y) !== whole.at(x + region.x, y + region.y)) wrong++
  }
  expect(wrong).toBe(0)
})
