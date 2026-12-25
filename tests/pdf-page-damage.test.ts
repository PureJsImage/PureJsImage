import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { openPdf } from '../src/readers/pdf.ts'
import {
  createTerminalRestartFixture,
  paddedRestartFixture,
} from './helpers/jpeg-terminal-restart.ts'
import { objects, streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

const latin = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')
const flate = (dict: string, bytes: Uint8Array) =>
  streamObject(`${dict}/Filter/FlateDecode`, latin(bytes))
/** Compressed bytes that break after a part of the data. */
function broken(data: Uint8Array, part: number) {
  const bytes = deflateSync(data)
  return bytes.fill(255, Math.floor(bytes.length * part))
}
let seed = 7
const noise = (length: number) =>
  Uint8Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 24) & 127
  })
const gray = '/Subtype/Image/BitsPerComponent 8/ColorSpace/DeviceGray/Width 40/Height 400'
const damaged = 'Damaged data. The part after the damage is missing or wrong.'
const missing = 'The contents of this page are missing in the file. Look for another copy.'
const profile = 'Damaged or unknown color profile replaced. Check the colors.'

it('replaces a damaged profile with its alternate or with the device of its channels', async () => {
  const cal = '/Alternate[/CalGray<</WhitePoint[.95 1 1.09]/Gamma 2>>]'
  const page = await drawn(
    pageFile(
      '/A cs 1 0 0 sc 10 20 30 40 re f /B cs .5 sc 50 20 10 40 re f /C cs 0 0 0 1 sc 70 20 10 40 re f 0 1 0 rg 0 90 100 10 re f',
      '/ColorSpace<</A[/ICCBased 5 0 R]/B[/ICCBased 6 0 R]/C[/ICCBased 7 0 R]>>',
      [
        streamObject('/N 3', 'no profile'),
        streamObject(`/N 1${cal}`, 'no profile'),
        // An alternate with another number of channels cannot be meant.
        streamObject('/N 4/Alternate/DeviceRGB', 'x'.repeat(400)),
      ],
    ),
  )
  expect(page.at(20, 60)).toBe(0xff0000)
  // Gamma 2 of one half is a quarter of the light, which sRGB stores as 137.
  expect(page.at(55, 60)).toBe(0x898989)
  expect(page.at(75, 60)).toBe(0x231f20)
  expect(page.at(50, 5)).toBe(0x00ff00)
  expect(page.notes).toEqual([
    { kind: profile, count: 3, box: { x: 10, y: 40, width: 70, height: 40 } },
  ])
})

it.each([
  ['names the profile again', '[/ICCBased 5 0 R]'],
  ['has the name of its own color space', '/A'],
  ['is damaged too', '[/CalRGB<</WhitePoint[0 0 0]>>]'],
  ['does not exist', '/Nothing'],
])('uses the device colors if the alternate of a damaged profile %s', async (_, alternate) => {
  const page = await drawn(
    pageFile('/A cs 1 0 0 sc 10 20 30 40 re f', '/ColorSpace<</A[/ICCBased 5 0 R]>>', [
      streamObject(`/N 3/Alternate ${alternate}`, 'no profile'),
    ]),
  )
  expect(page.at(20, 60)).toBe(0xff0000)
  expect(page.notes).toEqual([
    { kind: profile, count: 1, box: { x: 10, y: 40, width: 30, height: 40 } },
  ])
})

it('draws a picture with a damaged profile each time it is used, with a note at its place', async () => {
  const page = await drawn(
    pageFile('q 20 0 0 20 10 10 cm /X Do Q q 20 0 0 20 60 10 cm /X Do Q', '/XObject<</X 5 0 R>>', [
      streamObject(
        '/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace[/ICCBased 6 0 R]',
        '\xff\0\0',
      ),
      streamObject('/N 3', 'no profile'),
    ]),
  )
  expect(page.at(20, 80)).toBe(0xff0000)
  expect(page.notes).toEqual([
    { kind: profile, count: 2, box: { x: 10, y: 70, width: 70, height: 20 } },
  ])
})

it('keeps an error for a figure, which has no notes', async () => {
  const file = pageFile('10 0 0 10 0 0 cm /X Do', '/XObject<</X 5 0 R>>', [
    streamObject(
      '/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace[/ICCBased 6 0 R]',
      '\xff\0\0',
    ),
    streamObject('/N 3', 'no profile'),
  ])
  const figure = (await openPdf(file)).select({ dataset: 0 })
  await expect(
    figure.then(async (d) => {
      for await (const _ of d.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }));
    }),
  ).rejects.toThrow(/color profile of this figure is damaged.*whole page/)
})

it('draws the commands before the damage, for a page and for a form that comes back', async () => {
  const code = (color: string, x: number) =>
    Buffer.from(
      `${color} rg ${x} 0 20 100 re f ${[...noise(30000)].join(' w ')} w 0 0 1 rg 0 0 100 100 re f`,
    )
  const whole = pageFile('1 0 0 rg 0 0 20 100 re f /F Do', '/XObject<</F 5 0 R>>', [
    flate('/Subtype/Form/BBox[0 0 50 100]', broken(code('0 1 0', 30), 0.5)),
  ])
  const doc = await openPdfPages(whole)
  for (let turn = 0; turn < 2; turn++) {
    const page = await drawn(doc)
    expect([page.at(10, 50), page.at(40, 50), page.at(90, 50)]).toEqual([
      0xff0000, 0x00ff00, 0xffffff,
    ])
    expect(page.notes).toEqual([
      { kind: damaged, count: 1, box: { x: 0, y: 0, width: 50, height: 100 } },
    ])
  }
  const file = (data: Uint8Array) =>
    objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 100 100]>>',
      '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
      flate('', data),
    ])
  const page = await drawn(file(broken(code('1 0 0', 0), 0.5)))
  expect([page.at(10, 50), page.at(90, 50)]).toEqual([0xff0000, 0xffffff])
  expect(page.notes[0]).toMatchObject({ kind: damaged, box: { width: 100, height: 100 } })
  // An empty page would hide that everything is lost.
  await expect(drawn(file(new Uint8Array(100).fill(255)))).rejects.toThrow(/damaged/)
})

it.each([
  ['plain rows', '', 40],
  ['rows with a predictor', '/DecodeParms<</Predictor 15/Columns 40>>', 41],
])('leaves the rest of a damaged picture white, with %s', async (_, params, stride) => {
  const data = noise(stride * 400)
  if (stride > 40) for (let y = 0; y < 400; y++) data[y * stride] = 0
  const page = await drawn(
    pageFile(
      '40 0 0 400 0 0 cm /X Do',
      '/XObject<</X 5 0 R>>',
      [flate(gray + params, broken(data, 0.6))],
      '',
      '',
      '40 400',
    ),
  )
  const start = stride - 40
  expect(page.at(5, 0)).toBe(Number(data[start + 5]) * 65793)
  expect(page.at(39, 100)).toBe(Number(data[100 * stride + start + 39]) * 65793)
  expect(page.at(0, 399)).toBe(0xffffff)
  expect(page.notes).toEqual([
    { kind: damaged, count: 1, box: { x: 0, y: 0, width: 40, height: 400 } },
  ])
})

it('keeps the first codes of a damaged LZW picture', async () => {
  // Clear, 65, 66, then a code that does not exist yet. Each has nine bits.
  const codes = [256, 0, 128, 400]
    .map((c) => c.toString(2).padStart(9, '0'))
    .join('')
    .padEnd(40, '0')
  const bytes = (codes.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2))
  const page = await drawn(
    pageFile('40 0 0 10 0 0 cm /X Do', '/XObject<</X 5 0 R>>', [
      streamObject(
        '/Subtype/Image/BitsPerComponent 8/ColorSpace/DeviceGray/Width 4/Height 1/Filter/LZWDecode',
        latin(Uint8Array.from(bytes)),
      ),
    ]),
  )
  expect([5, 15, 25, 35].map((x) => page.at(x, 95))).toEqual([0, 0x808080, 0xffffff, 0xffffff])
  expect(page.notes.map((n) => n.kind)).toEqual([damaged])
})

it('draws a JPEG with wrong restart markers like the correct one, with a note', async () => {
  const whole = await createTerminalRestartFixture()
  const renumbered = whole.slice()
  for (let i = 0; i < whole.length - 1; i++)
    if (whole[i] === 255 && Number(whole[i + 1]) >= 0xd0 && Number(whole[i + 1]) <= 0xd2)
      renumbered[i + 1] = Number(whole[i + 1]) + 3
  const file = (jpeg: Uint8Array) =>
    pageFile('q 32 0 0 32 10 20 cm /X Do Q', '/XObject<</X 5 0 R>>', [
      streamObject(
        '/Subtype/Image/Width 32/Height 32/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode',
        latin(jpeg),
      ),
    ])
  const expected = await drawn(file(whole))
  expect(new Set(expected.data).size).toBeGreaterThan(50)
  expect(expected.notes).toEqual([])
  const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
  async function figure(jpeg: Uint8Array) {
    const parts: Uint8Array[] = []
    for await (const block of (
      await openPdf(file(jpeg)).then((d) => d.select({ dataset: 0 }))
    ).readPlane(plane))
      parts.push(block.data.slice())
    return Buffer.concat(parts)
  }
  // Wrong numbers fail at the first marker. Repeated rows fail after all rows are out.
  for (const jpeg of [renumbered, paddedRestartFixture(whole)]) {
    const page = await drawn(file(jpeg))
    expect(page.data).toEqual(expected.data)
    expect(page.notes).toEqual([
      {
        kind: 'Damaged JPEG data repaired. Check the picture.',
        count: 1,
        box: { x: 10, y: 48, width: 32, height: 32 },
      },
    ])
    expect(await figure(jpeg)).toEqual(await figure(whole))
  }
  // Without restart intervals there is nothing to hold on to.
  const plain = await createTerminalRestartFixture(0)
  const cut = plain.slice()
  cut.set([255, 0xd0], plain.length - 40)
  await expect(drawn(file(cut))).rejects.toThrow(/JPEG/)
})

it('takes an object that is listed at the start of the file, but does not exist, for null', async () => {
  const page = (label: string) =>
    pageFile('/OC /M BDC 0 0 50 100 re f EMC', `/Properties<</M ${label}>>`, ['<<>>'])
  const whole = page('5 0 R').toString('latin1')
  const place = String(whole.indexOf('5 0 obj')).padStart(10, '0')
  const lost = (at: string) =>
    Buffer.from(
      whole.replace('5 0 obj', '9 0 obj').replace(`${place} 00000 n`, `${at} 00000 n`),
      'latin1',
    )
  const { data, notes } = await drawn(lost('0000000000'))
  expect(data).toEqual((await drawn(page('null'))).data)
  expect(notes).toEqual([])
  // A wrong place inside of the file can hide something, so this stays an error.
  await expect(drawn(lost('0000000020'))).rejects.toThrow('Invalid PDF structure')
})

it('keeps what a damaged page has drawn when a mask fails after it', async () => {
  const code = `1 0 0 rg 0 0 100 100 re f /M gs ${[...noise(30000)].join(' w ')} w`
  const page = await drawn(
    objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 100 100]>>',
      '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</ExtGState<</M 5 0 R>>>>>>',
      flate('', broken(Buffer.from(code), 0.5)),
      '<</SMask<</S/Luminosity/G 6 0 R>>>>',
      // A line needs a point where it starts.
      streamObject(
        '/Subtype/Form/BBox[0 0 100 100]/Group<</S/Transparency/CS/DeviceGray>>',
        '1 g 0 0 20 20 re f 5 5 l f',
      ),
    ]),
  )
  expect(page.at(50, 50)).toBe(0xff0000)
  expect(page.notes[0]).toMatchObject({ kind: damaged })
})

it('says that the contents of a page are missing in the file', async () => {
  const whole = pageFile('0 0 100 100 re f').toString('latin1')
  // No object has the number 9. Object 4 is listed at the start of the file, like a deleted one.
  const place = `${String(whole.indexOf('4 0 obj')).padStart(10, '0')} 00000 n`
  for (const [from, to] of [
    ['/Contents 4 0 R', '/Contents 9 0 R'],
    [place, `${'0'.repeat(10)} 00000 n`],
  ] as const) {
    const lost = Buffer.from(
      whole.replace(from, to).replace(/^4 0 obj/mu, from === place ? '8 0 obj' : '$&'),
      'latin1',
    )
    const doc = await openPdfPages(lost)
    const page = await drawn(doc)
    expect(page.at(50, 50)).toBe(0xffffff)
    expect(page.notes).toEqual([
      { kind: missing, count: 1, box: { x: 0, y: 0, width: 100, height: 100 } },
    ])
    expect((await doc.text(1)).notes.join()).toContain(missing)
  }
  // A page without contents is empty on purpose.
  const empty = await drawn(Buffer.from(whole.replace('/Contents 4 0 R', ' '.repeat(15)), 'latin1'))
  expect(empty.notes).toEqual([])
})
