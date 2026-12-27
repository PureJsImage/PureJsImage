import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { inspectionLimits } from '../src/inspect/limits.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

const packed = (dict: string, data: Uint8Array) =>
  streamObject(`${dict}/Filter/FlateDecode`, deflateSync(data).toString('latin1'))

it('names the limit of a page and lets the caller raise it', async () => {
  const layers = pageFile('0 0 100 100 re f '.repeat(300))
  await expect(drawn(layers, { limits: { maxPageSteps: 1_000_000 } })).rejects.toThrow(
    'This page reaches the work limit of 1,000,000 drawing steps. Draw a smaller region or width, or raise maxPageSteps in "limits".',
  )
  expect((await drawn(layers, { limits: { maxPageSteps: 5_000_000 } })).at(50, 50)).toBe(0)
  // A smaller region does not help when the commands themselves are too many.
  const commands = pageFile('q Q '.repeat(20000))
  await expect(drawn(commands, { limits: { maxPageSteps: 1_000_000 } })).rejects.toThrow(
    'This page reaches the work limit of 1,000,000 drawing steps. Raise maxPageSteps in "limits".',
  )
  const dashes = pageFile('[.01] 0 d 0 0 m 100 100 l S')
  await expect(drawn(dashes, { limits: { maxPageSteps: 100_000 } })).rejects.toThrow(/work limit/)
  expect((await drawn(dashes)).notes).toEqual([])
  const marks = pageFile('1 1 2 2 re f '.repeat(3000))
  await expect(drawn(marks, { limits: { maxWorkingBytes: 1 << 20 } })).rejects.toThrow(
    'This page needs more than its limit of 1,048,576 working bytes. Draw a smaller region or width, or raise maxWorkingBytes in "limits".',
  )
  await drawn(marks, { limits: { maxWorkingBytes: 4 << 20 } })
  expect(inspectionLimits({ maxPageSteps: 5 }).maxPageSteps).toBe(5)
  expect(() => inspectionLimits({ maxPageSteps: 0 })).toThrow(/maxPageSteps/)
})

const whole = '0 0 100 100 re f '
const shade = (dict: string) => `/Shading<</S<<${dict}/Extend[true true]>>>>`
const ramp = (from: string, to: string) =>
  `<</FunctionType 2/Domain[0 1]/C0[${from}]/C1[${to}]/N 1>>`
const spot = streamObject(
  '/FunctionType 4/Domain[0 1]/Range[0 1 0 1 0 1 0 1]',
  '{dup .3 mul exch dup .9 mul exch dup .2 mul exch .1 mul}',
)
const group = (code: string) =>
  streamObject('/Subtype/Form/BBox[0 0 100 100]/Group<</S/Transparency/CS/DeviceGray>>', code)
const cell = (size: number, more = '') =>
  streamObject(
    `/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 ${size} ${size}]/XStep 10/YStep 10${more}`,
    '0 0 5 5 re f',
  )
const cmyk = `<</FunctionType 3/Domain[0 1]/Bounds[.5]/Encode[0 1 0 1]/Functions[${ramp('0 0 0 0', '1 0 0 0')}${ramp('1 0 0 0', '0 1 0 0')}]>>`
// The steps that version 0.30.0 took for twenty layers of each kind. More steps for the same page
// would stop pages at the default limit that were drawn before.
it.each([
  ['fills', 200_060, whole, '', []],
  ['blended fills', 200_060, whole, '/ExtGState<</G<</BM/Multiply>>>>', []],
  ['groups', 600_120, '/F Do ', '/ExtGState<</G<</ca .5>>>>/XObject<</F 5 0 R>>', [group(whole)]],
  ['masks', 600_120, whole, '/ExtGState<</G<</SMask<</S/Luminosity/G 5 0 R>>>>>>', [group(whole)]],
  [
    'diagonal gradients',
    1_200_060,
    '/S sh ',
    shade(
      `/ShadingType 2/ColorSpace/DeviceRGB/Coords[0 0 100 100]/Function ${ramp('1 0 0', '0 1 1')}`,
    ),
    [],
  ],
  [
    'short diagonal gradients',
    559_260,
    '/S sh ',
    shade(
      `/ShadingType 2/ColorSpace/DeviceRGB/Coords[45 45 55 55]/Function ${ramp('1 0 0', '0 1 1')}`,
    ),
    [],
  ],
  [
    'round gradients',
    2_400_060,
    '/S sh ',
    shade(`/ShadingType 3/ColorSpace/DeviceCMYK/Coords[50 50 0 50 50 80]/Function ${cmyk}`),
    [],
  ],
  [
    'gradients of an ink',
    5_800_060,
    '/S sh ',
    shade(
      `/ShadingType 3/ColorSpace[/Separation/Spot/DeviceCMYK 5 0 R]/Coords[50 50 0 50 50 80]/Function ${ramp('0', '1')}`,
    ),
    [spot],
  ],
  ['patterns', 1_200_232, whole, '/Pattern<</P 5 0 R>>', [cell(12)]],
  [
    'rotated patterns',
    600_188,
    whole,
    '/Pattern<</P 5 0 R>>',
    [cell(10, '/Matrix[.7 .7 -.7 .7 0 0]')],
  ],
] as const)(
  'draws %s with the steps of 0.30.0',
  async (_, maxPageSteps, layer, resources, extra) => {
    const start = { '/ExtG': '/G gs ', '/Patt': '/Pattern cs /P scn ' }[resources.slice(0, 5)] ?? ''
    const file = pageFile(start + layer.repeat(20), resources, [...extra])
    const page = await drawn(file, { limits: { maxPageSteps } })
    expect(page.notes).toEqual([])
  },
)

it('reads long lists of drawing commands within the memory limit', async () => {
  const code = Buffer.alloc(9 << 20, ' ')
  code.write('1 0 0 rg 0 0 100 100 re f ', code.length - 40)
  const file = pageFile('/F Do', '/XObject<</F 5 0 R>>', [
    packed('/Subtype/Form/BBox[0 0 100 100]', code),
  ])
  expect((await drawn(file)).at(50, 50)).toBe(0xff0000)
  await expect(drawn(file, { limits: { maxWorkingBytes: 8 << 20 } })).rejects.toThrow(
    /8,388,608 working bytes.*maxWorkingBytes/,
  )
  // Up to an eighth of the limit is free. The drawing itself needs almost all of it here.
  const full = pageFile(`${'1 1 2 2 re f '.repeat(20000)}${' '.repeat(700_000)}`)
  expect((await drawn(full, { limits: { maxWorkingBytes: 8 << 20 } })).at(1, 98)).toBe(0)
})

it('draws a scan of 25 million bits, and skips a picture that is too large with a note', async () => {
  const row = new Uint8Array(625).fill(255, 0, 250)
  const bits = new Uint8Array(625 * 5000)
  for (let y = 0; y < 5000; y++) bits.set(row, y * 625)
  const scan = packed(
    '/Subtype/Image/Width 5000/Height 5000/BitsPerComponent 1/ColorSpace/DeviceGray',
    bits,
  )
  const huge = streamObject(
    '/Subtype/Image/Width 20000/Height 20000/BitsPerComponent 8/ColorSpace/DeviceGray',
    '',
  )
  const page = await drawn(
    pageFile(
      'q 100 0 0 100 0 0 cm /X Do Q q 20 0 0 20 0 0 cm /H Do Q',
      '/XObject<</X 5 0 R/H 6 0 R>>',
      [scan, huge],
    ),
  )
  expect([page.at(39, 5), page.at(40, 5), page.at(10, 95)]).toEqual([0xffffff, 0, 0xffffff])
  expect(page.notes).toEqual([
    {
      kind: 'Picture skipped. It has 20000 x 20000 pixels. Draw the page at a smaller width, or take the picture as a figure.',
      count: 1,
      box: { x: 0, y: 80, width: 20, height: 20 },
    },
  ])
})

it('draws color JPEGs above 24 million pixels at half size and smaller', async () => {
  // As large as a color scan of 21 x 29 cm at 500 dpi.
  const size = { width: 4200, height: 5800 }
  const flat = (background: string, part = size) =>
    sharp({ create: { ...part, channels: 3, background } })
  const right = await flat('#1450c8', { width: 2100, height: 5800 }).png().toBuffer()
  const both = await flat('#c83214')
    .composite([{ input: right, left: 2100, top: 0 }])
    .png({ compressionLevel: 1 })
    .toBuffer()
  const page = (jpeg: Buffer, space: string) =>
    pageFile('q 100 0 0 100 0 0 cm /X Do Q', '/XObject<</X 5 0 R>>', [
      streamObject(
        `/Subtype/Image/Width 4200/Height 5800/BitsPerComponent 8/ColorSpace/${space}/Filter/DCTDecode`,
        jpeg.toString('latin1'),
      ),
    ])
  const rgb = page(await sharp(both).jpeg().toBuffer(), 'DeviceRGB')
  const near = (value: number, color: number) =>
    [16, 8, 0].every((bit) => Math.abs(((value >> bit) & 255) - ((color >> bit) & 255)) < 4)
  for (const width of [100, 700, 1200, 2100]) {
    const { at, notes } = await drawn(rgb, { width })
    expect(notes).toEqual([])
    expect(near(at(width * 0.2, width * 0.5), 0xc83214)).toBe(true)
    expect(near(at(width * 0.8, width * 0.5), 0x1450c8)).toBe(true)
  }
  await expect(drawn(rgb, { width: 2100, limits: { maxWorkingBytes: 16 << 20 } })).rejects.toThrow(
    /working bytes/,
  )
  const large = 'It has 4200 x 5800 pixels'
  await expect(drawn(rgb, { width: 2101 })).rejects.toThrow(`${large}. Draw the page at a smaller`)
  // A JPEG 2000 picture of that size is left out. The rest of the page is drawn.
  const other = streamObject(
    '/Subtype/Image/Width 4200/Height 5800/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/JPXDecode',
    '',
  )
  const mixed = pageFile('0 0 50 100 re f q 40 0 0 40 60 0 cm /X Do Q', '/XObject<</X 5 0 R>>', [
    other,
  ])
  const rest = await drawn(mixed)
  expect(rest.at(10, 10)).toBe(0)
  expect(rest.notes).toMatchObject([{ kind: expect.stringContaining(`${large} and is no JPEG`) }])
})

it('draws a gradient of 255 parts, as drawing programs write them', async () => {
  const count = 255
  const step = (i: number) => (i / count).toFixed(5)
  const parts = Array.from(
    { length: count },
    (_, i) => `<</FunctionType 2/Domain[0 1]/N 1/C0[${step(i)}]/C1[${step(i + 1)}]>>`,
  )
  const bounds = Array.from({ length: count - 1 }, (_, i) => step(i + 1)).join(' ')
  const gradient = (whole: string) =>
    pageFile(
      '/S sh',
      `/Shading<</S<</ShadingType 2/ColorSpace/DeviceGray/Coords[0 0 100 0]/Function ${whole}>>>>`,
    )
  const many = await drawn(
    gradient(
      `<</FunctionType 3/Domain[0 1]/Functions[${parts.join('')}]/Bounds[${bounds}]/Encode[${'0 1 '.repeat(count)}]>>`,
    ),
  )
  const one = await drawn(gradient('<</FunctionType 2/Domain[0 1]/N 1/C0[0]/C1[1]>>'))
  expect(many.at(90, 50) & 255).toBeGreaterThan(220)
  for (let i = 0; i < one.data.length; i++)
    expect(Math.abs(Number(many.data[i]) - Number(one.data[i]))).toBeLessThan(2)
})
