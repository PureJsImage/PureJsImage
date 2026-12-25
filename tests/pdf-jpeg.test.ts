import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdf } from '../src/readers/pdf.ts'
import { objects, parts, streamObject } from './helpers/pdf.ts'
import { deviceN, inverse, jpegPdf, solidJpeg, taggedRedJpeg } from './helpers/pdf-jpeg.ts'
import { calc } from './helpers/pdf-tint.ts'
import { channelSwappingRgbProfile, constantGrayCmykProfile } from './icc-fixtures.ts'

const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
type Dataset = Awaited<ReturnType<Awaited<ReturnType<typeof openPdf>>['select']>>
async function read(
  d: Dataset,
  resolutionLevel = 0,
  region?: { x: number; y: number; width: number; height: number },
) {
  const rows: Uint8Array[] = []
  for await (const b of d.readPlane({ ...plane, resolutionLevel, ...region })) {
    const bytes = b.width * b.format.channels
    for (let y = 0; y < b.height; y++)
      rows.push(b.data.subarray(y * b.stride, y * b.stride + bytes))
  }
  return Buffer.concat(rows)
}
const figure = async (file: Buffer) => (await openPdf(file)).select({ dataset: 0 })
const first = async (file: Buffer) => [...(await read(await figure(file))).subarray(0, 3)]
const transform = (n: number) => `/DecodeParms<</ColorTransform ${n}>>`
const cyan = [0, 173, 239]
it('uses the PDF color space even when the JPEG carries its own profile', async () => {
  const jpeg = taggedRedJpeg()
  const icc = streamObject('/N 3', Buffer.from(channelSwappingRgbProfile()).toString('latin1'))
  expect(await first(jpegPdf(jpeg, '', '/DeviceRGB'))).toEqual([255, 0, 0])
  expect(await first(jpegPdf(jpeg, '', '[/ICCBased 6 0 R]', [icc]))).toEqual([0, 0, 255])
})
it('keeps black until the PDF applies Decode, the profile or the tint function', async () => {
  const inks = [255, 0, 0, 0]
  expect(await first(jpegPdf(solidJpeg(inks)))).toEqual(cyan)
  expect(await first(jpegPdf(solidJpeg(inks, 0), transform(1)))).toEqual(cyan)
  expect(await first(jpegPdf(solidJpeg([0, 255, 255, 255], 0), inverse))).toEqual(cyan)
  // First RGB triplet from pdfimages with ColorTransform 1 and no marker.
  expect(await first(jpegPdf(solidJpeg([23, 94, 24, 179]), transform(1)))).toEqual([9, 36, 20])
  const icc = streamObject('/N 4', Buffer.from(constantGrayCmykProfile()).toString('latin1'))
  const gray = await first(jpegPdf(solidJpeg(inks), '', '[/ICCBased 6 0 R]', [icc]))
  for (const v of gray) expect(Math.abs(v - 188)).toBeLessThanOrEqual(1)
  for (const n of [2, 3, 4, 5, 8, 16, 32])
    expect(await first(deviceN(n))).toEqual([32, 64, n === 2 ? 0 : 192])
  const four = jpegPdf(
    solidJpeg([21, 70, 30, 50]),
    inverse,
    '[/DeviceN [/A/B/C/D] /DeviceRGB 6 0 R]',
    [calc(4, 3, '4 -1 roll pop')],
  )
  expect(await first(four)).toEqual([185, 225, 205])
  await expect(first(jpegPdf(solidJpeg([1, 2])))).rejects.toThrow(/2 compressed components/)
  await expect(first(jpegPdf(solidJpeg(inks), transform(2)))).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

it('keeps just the DC coefficient of each separate ink scan at eighth size', async () => {
  const file = await openPdf(jpegPdf(solidJpeg([23, 94, 24, 179])), { maxWorkingBytes: 400 })
  const d = await file.select({ dataset: 0 })
  expect([...(await read(d, 3))]).toEqual([90, 60, 71])
  await expect(read(d)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const inks = await figure(deviceN(32))
  for (const level of [1, 2, 3])
    expect([...(await read(inks, level)).subarray(0, 3)]).toEqual([32, 64, 192])
})

const photo = (mode: string) =>
  readFileSync(new URL(`./fixtures/pdf/ycck-${mode}.jpg`, import.meta.url))
const picture = (jpeg: Buffer, extra = '', more: string[] = []) =>
  jpegPdf(jpeg, inverse + extra, undefined, more, 129, 137)
it('decodes subsampled baseline and progressive YCCK at all four levels and at strip boundaries', async () => {
  const baseline = await figure(picture(photo('none'), transform(0)))
  const progressive = await figure(picture(photo('plane')))
  const bare = Buffer.concat([photo('none').subarray(0, 2), photo('none').subarray(18)])
  const explicit = await figure(picture(bare, transform(1)))
  for (let level = 0; level <= 3; level++) {
    const full = await read(baseline, level)
    if (!level) expect([...full.subarray(0, 3)]).toEqual([182, 154, 181])
    const width = Math.ceil(129 / 2 ** level)
    expect(full.length).toBe(3 * width * Math.ceil(137 / 2 ** level))
    expect((await read(progressive, level)).equals(full)).toBe(true)
    expect((await read(explicit, level)).equals(full)).toBe(true)
    const y = level ? 3 : 125
    const crop = await read(await figure(picture(photo('plane'))), level, {
      x: 5,
      y,
      width: 7,
      height: 9,
    })
    for (let i = 0; i < 9; i++)
      expect(crop.subarray(21 * i, 21 * i + 21)).toEqual(
        full.subarray(3 * ((y + i) * width + 5), 3 * ((y + i) * width + 12)),
      )
  }
})
it('continues across adjacent tiles and restarts when reading backwards', async () => {
  const d = await figure(picture(photo('none')))
  const full = await read(await figure(picture(photo('none'))))
  for (const y of [0, 128, 2]) {
    for (const [x, width] of [
      [0, 128],
      [128, 1],
    ] as const) {
      const tile = await read(d, 0, { x, y, width, height: 5 })
      for (let j = 0; j < 5; j++) {
        const start = 3 * ((y + j) * 129 + x)
        expect(
          tile
            .subarray(j * width * 3, (j + 1) * width * 3)
            .equals(full.subarray(start, start + width * 3)),
        ).toBe(true)
      }
    }
  }
})
const mask = (w: number, h: number, bytes: Buffer) =>
  streamObject(
    `/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode`,
    deflateSync(bytes).toString('latin1'),
  )
it('reads a soft mask at the original resolution and averages the same cells for a crop', async () => {
  const alpha = Buffer.from(Array.from({ length: 129 * 137 }, (_, i) => i & 255))
  const file = picture(photo('plane'), '/SMask 6 0 R', [mask(129, 137, alpha)])
  const d = await figure(file)
  const full = await read(d)
  expect(alpha.equals(full.filter((_, i) => i % 4 === 3))).toBe(true)
  expect([...full.subarray(0, 4)]).toEqual([255, 255, 255, 0])
  for (const level of [1, 2, 3]) {
    const a = await read(await figure(file), level, { x: 3, y: 4, width: 1, height: 1 })
    const width = Math.ceil(129 / 2 ** level),
      height = Math.ceil(137 / 2 ** level)
    let sum = 0,
      n = 0
    for (let y = Math.floor((4 * 137) / height); y < Math.floor((5 * 137) / height); y++)
      for (let x = Math.floor((3 * 129) / width); x < Math.floor((4 * 129) / width); x++) {
        sum += Number(alpha[y * 129 + x])
        n++
      }
    expect(a[3]).toBe(Math.round(sum / n))
  }
  const jpegMask = streamObject(
    '/Subtype/Image/Width 8/Height 8/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode/Decode[1 0]',
    solidJpeg([99]).toString('latin1'),
  )
  const pair = jpegPdf(solidJpeg([255, 0, 0, 0]), '/SMask 6 0 R', undefined, [jpegMask])
  const masked = await figure(pair)
  const limited = await openPdf(pair, { maxWorkingBytes: 2800 })
  await expect(read(await limited.select({ dataset: 0 }))).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  expect([...(await read(masked, 3))]).toEqual([...cyan, 156])
  const short = picture(photo('none'), '/SMask 6 0 R', [mask(129, 137, Buffer.alloc(2))])
  await expect(first(short)).rejects.toBeInstanceOf(ImageError)
})
it('checks declared dimensions and caller limits before decoding', async () => {
  const huge = solidJpeg([1, 2, 3, 4], 0, 60000, 60000)
  const d = await figure(jpegPdf(huge, '', undefined, [], 60000, 60000))
  await expect(read(d, 3, { x: 0, y: 0, width: 1, height: 1 })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  await expect(first(jpegPdf(huge))).rejects.toBeInstanceOf(ImageError)
  for (const limits of [{ maxPixels: 100 }, { maxDecodedBytes: 100 }, { maxWorkingBytes: 100 }]) {
    const file = await openPdf(picture(photo('none')), limits)
    await expect(read(await file.select({ dataset: 0 }), 3)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  }
})
it('finishes 2000 seeded mutations with pixels or an ImageError', async () => {
  let state = 71
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  const data = solidJpeg([32, 64, 128, 192], 0)
  const original = jpegPdf(data, inverse)
  // Batch 1,500 independent JPEGs in one page. Mutate the container
  // as well in 500 separate files.
  const images: string[] = []
  let names = '',
    draw = ''
  for (let i = 0; i < 1500; i++) {
    const jpeg = Buffer.from(data)
    const p = next() % data.length
    jpeg[p] = Number(jpeg[p]) ^ (1 << (next() >>> 29))
    names += `/I${i} ${5 + i} 0 R`
    draw += `/I${i} Do `
    images.push(
      streamObject(
        '/Subtype/Image/Width 8/Height 8/BitsPerComponent 8/ColorSpace/DeviceCMYK/Filter/DCTDecode',
        jpeg.toString('latin1'),
      ),
    )
  }
  const items = parts(draw)
  items[1] = items[1]?.replace('/X 5 0 R/Y 6 0 R', names) ?? ''
  const doc = await openPdf(objects([...items.slice(0, 4), ...images]))
  expect(doc.pictures).toHaveLength(1500)
  for (let dataset = 0; dataset < 1500; dataset++) {
    try {
      await read(await doc.select({ dataset }))
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
    }
  }
  for (let i = 0; i < 500; i++) {
    const bytes = Buffer.from(original)
    const p = next() % bytes.length
    bytes[p] = Number(bytes[p]) ^ (1 << (next() >>> 29))
    try {
      await read(await figure(bytes))
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
    }
  }
}, 20_000)

it('streams a 25 million pixel spot JPEG and matching Flate mask', async () => {
  const side = 5000
  // Each block has zero DC difference and an end code. Five bits per block.
  const header = solidJpeg([128], undefined, side, side).subarray(0, -3)
  const scan = Buffer.alloc(Math.ceil((5 * 625 * 625) / 8))
  scan[scan.length - 1] = 7
  const jpeg = Buffer.concat([header, scan, Buffer.of(255, 217)])
  const space = '[/Separation /Spot /DeviceGray <</FunctionType 2/Domain[0 1]/N 1>>]'
  const file = jpegPdf(
    jpeg,
    '/SMask 6 0 R',
    space,
    [mask(side, side, Buffer.alloc(side * side, 128))],
    side,
    side,
  )
  const doc = await openPdf(file, { maxWorkingBytes: 4 << 20 })
  const d = await doc.select({ dataset: 0 })
  const region = { x: 29, y: 9, width: 1, height: 1 }
  expect([...(await read(d, 0, region))]).toEqual([128, 128, 128, 128])
  expect([...(await read(d, 3, region))]).toEqual([128, 128, 128, 128])
  const page = await doc.select({ page: 1 })
  expect([...(await read(page, 0, region))]).toEqual([191, 191, 191])
  expect([...(await read(page, 3, region))]).toEqual([191, 191, 191])
})
