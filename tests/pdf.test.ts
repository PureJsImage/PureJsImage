import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { convert, inspect, openImage } from '../src/index.ts'
import { preview } from '../src/inspect/node.ts'
import { openPdf } from '../src/readers/pdf.ts'
import { sharedPdf } from './helpers/jbig2.ts'
import {
  draw,
  gray,
  inkFigure,
  objects,
  packedPdf,
  parts,
  pdf,
  streamObject,
  twoPages,
} from './helpers/pdf.ts'
import { encrypted } from './helpers/pdf-encrypted.ts'
import { jpegPdf, solidJpeg } from './helpers/pdf-jpeg.ts'

async function samples(
  file: Uint8Array | Awaited<ReturnType<typeof openPdf>>,
  choice: { page: number } | { dataset: number } = { page: 1 },
) {
  const d = await (file instanceof Uint8Array ? await openPdf(file) : file).select(choice)
  for await (const b of d.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
    return [...b.data]
  throw new Error('Missing picture')
}
it('previews a CMYK JPEG and writes the same color to a JPEG sink', async () => {
  const file = jpegPdf(solidJpeg([255, 0, 0, 0]))
  const result = await preview(file, { dataset: 0, width: 4, height: 4, format: 'png' })
  expect([...(await sharp(result.bytes).removeAlpha().raw().toBuffer())].slice(0, 3)).toEqual([
    0, 173, 239,
  ])
  const chunks: Uint8Array[] = []
  const sink = {
    async write(bytes: Uint8Array) {
      chunks.push(bytes.slice())
    },
    async close() {},
    async abort() {},
  }
  await convert(file, { dataset: 0, format: 'jpeg' }, { sink })
  const rgb = await sharp(Buffer.concat(chunks)).raw().toBuffer()
  expect(rgb.length).toBe(8 * 8 * 3)
  for (const [i, value] of [0, 173, 239].entries())
    expect(Math.abs(Number(rgb[i]) - value)).toBeLessThanOrEqual(2)
})
const blackWhite = [0, 0, 0, 255, 255, 255]
it('shares the PDF choice across public readers and preserves rotation and hidden OCR', async () => {
  const input = pdf(`${draw} BT 3 Tr (hidden) Tj ET`, undefined, '/Rotate 90')
  const report = await inspect(input)
  expect(report.pdf).toMatchObject({
    pageCount: 1,
    pages: [{ scan: true, text: false, hiddenText: true, rotation: 90 }],
  })
  expect(report.message).toMatch(
    /^This PDF has 1 page and 1 figure\. .*run purejsimage text FILE --page 1\./,
  )
  expect(report.datasets[0]).toMatchObject({
    width: 2,
    height: 1,
    sampleType: 'uint8',
    pdf: { page: 1, bits: 8, encoding: 'raw', matrix: [0, 2, 1, 0, 0, 0] },
  })
  const converted = await convert(input, { page: 1, format: 'png' })
  const result = await sharp(converted.bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(result.info).toMatchObject({ width: 1, height: 2 })
  expect([...result.data]).toEqual(blackWhite)
  const figure = await convert(input, { dataset: 0, format: 'png' })
  expect(await sharp(figure.bytes).metadata()).toMatchObject({ width: 2, height: 1 })
  expect((await preview(input, { page: 1 })).selection?.page).toBe(1)
  const chain = await openImage(input, { page: 1 }).file({ format: 'png' })
  expect(await sharp(chain.bytes).metadata()).toMatchObject({ width: 1, height: 2 })
  await expect(convert(input, { dataset: 0, page: 1, format: 'png' })).rejects.toThrow(/either/)
  await expect(convert(input, { page: 0, format: 'png' })).rejects.toThrow(/page/)
  await expect(convert(figure.bytes, { page: 1, format: 'png' })).rejects.toThrow(/PDF/)
})
it('lists eight at a time and refuses visible marks without losing the figures', async () => {
  const file = pdf(`${(`q ${draw} Q `).repeat(12)}BT (visible) Tj ET 0 0 1 1 re f`)
  expect(await inspect(file)).toMatchObject({
    datasetCount: 12,
    nextDataset: 8,
    pdf: { omittedDatasets: 4, pages: [{ scan: false, text: true, drawings: true }] },
    message: expect.stringContaining(
      'The list stops at figure 7. For the next ones, inspect again with dataset: 8.',
    ),
  })
  expect((await inspect(file, { dataset: 8 })).datasets).toHaveLength(4)
  expect(await samples(file, { dataset: 11 })).toEqual(blackWhite)
  await expect(convert(file, { page: 1, format: 'png' })).rejects.toThrow(
    /text and drawings.*dataset.*0 through 11.*openPdfPages/,
  )
  const text = pdf('BT (text) Tj ET')
  expect(await inspect(text)).toMatchObject({
    message: expect.stringMatching(
      /purejsimage\/pdf-pages.*draw.*purejsimage view FILE --page 1\.$/,
    ),
    status: 'open',
    datasetCount: 0,
  })
  await expect(convert(text, { page: 1, format: 'png' })).rejects.toThrow(/no figures/)
})
it('composes strips, nested forms, inline images and masks', async () => {
  const form = streamObject('/Subtype/Form/BBox[0 0 1 1]/Matrix[2 0 0 1 0 0]', '/Y Do')
  expect(await samples(pdf('/X Do', form, '', [gray('\0\xff')]))).toEqual(blackWhite)
  expect(
    await samples(pdf('q /X Do Q 1 0 0 1 1 0 cm /Y Do', gray('\0\xff'), '', [gray('\xff\0')])),
  ).toEqual([...blackWhite, 255, 255, 255, 0, 0, 0, ...blackWhite, 255, 255, 255, 0, 0, 0])
  const inline = '2 0 0 1 0 0 cm BI /W 2 /H 1 /BPC 8 /CS /G ID \0\xff EI'
  expect(await samples(pdf(inline))).toEqual(blackWhite)
  const stencil = streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40')
  expect(await samples(pdf(`1 0 0 rg ${draw}`, stencil))).toEqual([255, 0, 0, 255, 255, 255])
  expect(await samples(pdf(draw, gray('\0\0', '/SMask 6 0 R'), '', [gray('\x80\0')]))).toEqual([
    127, 127, 127, 255, 255, 255,
  ])
  expect(await samples(pdf(draw, gray('\0\0', '/Mask 6 0 R'), '', [stencil]))).toEqual(blackWhite)
  expect(await samples(pdf(draw, gray('\0\x11', '/Mask [17 17]')))).toEqual(blackWhite)
})
it('keeps the transparency of a figure with a mask', async () => {
  const figure = (dict: string, mask?: Parameters<typeof pdf>[1], bytes = '\0\0') =>
    samples(pdf(`${draw} BT (text) Tj ET`, gray(bytes, dict), '', mask ? [mask] : []), {
      dataset: 0,
    })
  // What cannot be seen at all is white, for programs that ignore the opacity.
  const hidden = [255, 255, 255, 0]
  expect(await figure('/SMask 6 0 R', gray('\x80\0'))).toEqual([0, 0, 0, 128, ...hidden])
  // The stored color is mixed with black already: 64 at half opacity was 128.
  expect(await figure('/SMask 6 0 R', gray('\x80\0', '/Matte [0]'), '\x40\0')).toEqual([
    128,
    128,
    128,
    128,
    ...hidden,
  ])
  const stencil = streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40')
  expect(await figure('/Mask 6 0 R', stencil)).toEqual([0, 0, 0, 255, ...hidden])
  expect(await figure('/Mask [17 17]', undefined, '\0\x11')).toEqual([0, 0, 0, 255, ...hidden])
  // A mask of another size covers the same rectangle. Two of its samples share one pixel here.
  const wide = streamObject(
    '/Subtype/Image/Width 4/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray',
    '\xff\xff\xff\0',
  )
  expect(await figure('/SMask 6 0 R', wide)).toEqual([0, 0, 0, 255, 0, 0, 0, 128])
})
it('puts a figure with a mask on a color in JPEG and PNG', async () => {
  const file = pdf(`${draw} BT (text) Tj ET`, gray('\0\0', '/SMask 6 0 R'), '', [gray('\0\0')])
  const colors = async (format: 'jpeg' | 'png', background: string) => {
    const { bytes } = await convert(file, { dataset: 0, format, background })
    return [...(await sharp(bytes).raw().toBuffer()).subarray(0, 3)]
  }
  expect(await colors('jpeg', '#ffffff')).toEqual([255, 255, 255])
  const [red = 0, green = 0, blue = 0] = await colors('jpeg', '#0000ff')
  expect(Math.max(red, green)).toBeLessThan(20)
  expect(blue).toBeGreaterThan(235)
  expect(await colors('png', '#0000ff')).toEqual([0, 0, 255])
})
it('saves a logo with its transparency and says when the format has none', async () => {
  const file = pdf(`${draw} BT (text) Tj ET`, gray('\0\0', '/SMask 6 0 R'), '', [gray('\x80\0')])
  const png = await convert(file, { dataset: 0, format: 'png' })
  expect(png).toMatchObject({ width: 2, height: 1, changes: [] })
  expect([...(await sharp(png.bytes).raw().toBuffer())]).toEqual([0, 0, 0, 128, 255, 255, 255, 0])
  const white = await convert(file, { dataset: 0, format: 'png', background: '#ffffff' })
  expect(white.changes.map(({ code }) => code)).toEqual(['ALPHA_FLATTENED'])
  expect(await sharp(white.bytes).raw().toBuffer()).toEqual(
    await sharp(png.bytes).flatten({ background: '#ffffff' }).raw().toBuffer(),
  )
  const jpeg = await convert(file, { dataset: 0, format: 'jpeg', quality: 100 })
  expect(jpeg.changes.map(({ code }) => code)).toContain('ALPHA_FLATTENED')
  expect((await sharp(jpeg.bytes).raw().toBuffer())[0]).toBeGreaterThan(110)
  // Two reads of one column each come from the same decoded figure.
  const dataset = await (await openPdf(file)).select({ dataset: 0 })
  for (const [x, expected] of [
    [0, [0, 0, 0, 128]],
    [1, [255, 255, 255, 0]],
  ] as const)
    for await (const { data } of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x,
      width: 1,
    }))
      expect([...data]).toEqual(expected)
})
it('unpacks samples, indexed color, tints and PDF stream filters', async () => {
  for (const [bits, bytes] of [
    [1, '\x40'],
    [2, '\x30'],
    [4, '\x0f'],
    [16, '\0\0\xff\xff'],
  ] as const)
    expect(await samples(pdf(draw, gray(bytes, `/BitsPerComponent ${bits}`)))).toEqual(blackWhite)
  const flate = deflateSync(Buffer.from([1, 0, 255])).toString('latin1')
  for (const [filter, data] of [
    ['/ASCIIHexDecode', '00ff>'],
    ['/ASCII85Decode', '!<3~>'],
    ['/RunLengthDecode', '\x01\0\xff\x80'],
    ['/FlateDecode /DecodeParms <</Predictor 15/Columns 2>>', flate],
    ['/LZWDecode', '\x80\0\x1f\xf0\x10'],
  ] as const)
    expect(await samples(pdf(draw, gray(data, `/Filter ${filter}`))), filter).toEqual(blackWhite)
  expect(await samples(pdf(draw, gray('\xff\0', '/Decode [1 0]')))).toEqual(blackWhite)
  expect(
    await samples(pdf(draw, gray('\0\x01', '/ColorSpace [/Indexed /DeviceRGB 1 <ff00000000ff>]'))),
  ).toEqual([255, 0, 0, 0, 0, 255])
  expect(
    await samples(
      pdf(
        draw,
        gray('\0\xff', '/ColorSpace [/Separation /Ink /DeviceGray <</FunctionType 2/N 1>>]'),
      ),
    ),
  ).toEqual(blackWhite)
  await expect(samples(pdf(draw, gray('', '/Filter /JBIG2Decode')))).rejects.toThrow(/JBIG2/)
})
it('accepts a line end that Length counts with the compressed data', async () => {
  const data = deflateSync(Buffer.from('\0\xff', 'latin1')).toString('latin1')
  for (const end of ['\n', '\r\n'])
    expect(await samples(pdf(draw, gray(data + end, '/Filter/FlateDecode')))).toEqual(blackWhite)
  await expect(samples(pdf(draw, gray(`${data}\n\n\n`, '/Filter/FlateDecode')))).rejects.toThrow(
    /compressed part of the PDF is damaged/,
  )
})
it('keeps the other pages when one is damaged or has too many drawings', async () => {
  const file = (content: string) =>
    objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Count 2/Kids[3 0 R 6 0 R]/Resources<</XObject<</X 5 0 R>>>>/MediaBox[0 0 2 1]>>',
      '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
      content,
      gray('\0\xff'),
      '<</Type/Page/Parent 2 0 R/Contents 7 0 R>>',
      streamObject('', draw),
    ])
  const full = deflateSync('0 '.repeat(500).concat('n ').repeat(4100)).toString('latin1')
  for (const [content, unsupported, message] of [
    [streamObject('/Filter/FlateDecode', 'no zlib data'), 'damaged', /Page 1 is damaged/],
    [
      streamObject('/Filter/FlateDecode', full),
      'complex',
      /Page 1 is too large or has too many drawings/,
    ],
  ] as const) {
    const opened = await openPdf(file(content))
    expect(opened.report.pages).toMatchObject([{ unsupported }, { scan: true }])
    expect(await samples(opened, { page: 2 })).toEqual(blackWhite)
    expect(() => opened.select({ page: 1 })).toThrow(message)
  }
  const report = await inspect(file(streamObject('/Filter/FlateDecode', 'no zlib data')))
  expect(report.message).toMatch(/Page 1 could not be read to the end/)
})
it('honors the last update and recovers damaged tables', async () => {
  const old = pdf()
  const prev = Number(/startxref\n(\d+)/u.exec(old.toString())?.[1])
  const update = `5 0 obj\n${gray('\xff\0')}\nendobj\n`
  const end = old.length + update.length
  const tail = `xref\n5 1\n${String(old.length).padStart(10, '0')} 00000 n \ntrailer\n<</Size 6/Prev ${prev}>>\nstartxref\n${end}\n%%EOF`
  expect(await samples(Buffer.concat([old, Buffer.from(update + tail, 'latin1')]))).toEqual([
    255, 255, 255, 0, 0, 0,
  ])
  const broken = old.subarray(0, prev)
  expect((await inspect(broken)).pdf?.rebuilt).toBe(true)
  expect(await samples(broken)).toEqual(blackWhite)
})
it('reads a PDF behind other bytes, with offsets from the header or from the file start', async () => {
  const plain = pdf()
  const front = Buffer.from(`Old file header ${'\0'.repeat(420)}`)
  const fromHeader = Buffer.concat([front, plain])
  const shifted = plain
    .toString('latin1')
    .replace(
      /^(\d{10}) 00000 n/gmu,
      (_, n) => `${String(Number(n) + front.length).padStart(10, '0')} 00000 n`,
    )
    .replace(/startxref\n(\d+)/u, (_, n) => `startxref\n${Number(n) + front.length}`)
  const fromFile = Buffer.concat([front, Buffer.from(shifted, 'latin1')])
  const lost = Buffer.concat([front, Buffer.from(shifted.replace(/startxref\n\d+/u, ''), 'latin1')])
  for (const [input, rebuilt] of [
    [fromHeader, false],
    [fromFile, false],
    [lost, true],
  ] as const) {
    expect(await inspect(input)).toMatchObject({ format: 'PDF', pdf: { pageCount: 1, rebuilt } })
    expect(await samples(input)).toEqual(blackWhite)
  }
  const far = Buffer.concat([Buffer.alloc(1100), plain])
  await expect(openPdf(far)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})
it('finds an object at a wrong place and the end of a stream with a wrong length', async () => {
  const plain = pdf().toString('latin1')
  const wrongPlace = plain.replace(
    /^(\d{9})(\d) 00000 n(?= \n(?:.*\n)?trailer)/mu,
    '0000000003 00000 n',
  )
  const wrongLength = plain.replace(/\/Length 2>>/u, '/Length 7>>')
  const noLength = plain.replace(/\/Length 2>>/u, '/Length 9 0 R>>')
  for (const text of [wrongPlace, wrongLength, noLength]) {
    expect(text).not.toBe(plain)
    const file = await openPdf(Buffer.from(text, 'latin1'))
    expect(await samples(file)).toEqual(blackWhite)
  }
})
it('reads a page program whose list goes on in the next part', async () => {
  const items = parts('2 0 0 1 0 0 cm [ 1', undefined, '', [streamObject('', '0 ] 0 d /X Do')])
  items[2] = '<</Type/Page/Parent 2 0 R/Contents[4 0 R 6 0 R]>>'
  const file = await openPdf(objects(items))
  expect(file.report.pages[0]).toMatchObject({ scan: true, count: 1 })
  expect(await samples(file)).toEqual(blackWhite)
})
it('says that there is nothing to choose in a PDF without figures', async () => {
  const items = parts('BT (text) Tj ET', undefined, '', [
    '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
  ])
  items[1] = (items[1] ?? '').replace('3 0 R', '3 0 R 6 0 R').replace('/Count 1', '/Count 2')
  await expect(convert(objects(items), { format: 'png' })).rejects.toThrow(
    /2 pages and no figures\. .*openPdfPages.*--page 1/,
  )
})
it('looks for invisible letters without counting spaces or clipped text', async () => {
  for (const [code, hiddenText] of [
    ['', false],
    ['BT (shown) Tj ET', false],
    ['BT 3 Tr () Tj ( ) Tj <00200020> Tj [( ) -70 ( )] TJ ET', false],
    ['q 0 0 0 0 re W n BT 3 Tr (outside) Tj ET Q', false],
    ['BT 3 Tr [( ) -70 (word)] TJ ET', true],
    ['BT 3 Tr <00000041> Tj ET', true],
  ] as const) {
    const { report } = await openPdf(pdf(`q ${draw} Q ${code}`))
    expect(report.pages[0], code).toMatchObject({ hiddenText, scan: code !== 'BT (shown) Tj ET' })
  }
})
it('offers only the choices that work, with the name of the file', async () => {
  const items = parts(`q ${draw} Q BT (text) Tj ET`, undefined, '', [
    '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
  ])
  items[1] = (items[1] ?? '').replace('3 0 R', '3 0 R 6 0 R').replace('/Count 1', '/Count 2')
  const file = new File([Uint8Array.from(objects(items))], "Aaron's $(report).pdf")
  const command = "purejsimage view 'Aaron'\\''s $(report).pdf' --page 1."
  const choice = await convert(file, { format: 'png' }).catch((error: unknown) => String(error))
  expect(choice).toContain(
    'This PDF has 2 pages and 2 figures. Choose a figure with "dataset" starting at 0. For the whole page',
  )
  expect(choice).toContain(command)
  await expect(convert(file, { page: 1, format: 'png' })).rejects.toThrow(command)
  expect((await inspect(file)).message).toContain(command)
})
it('says why a scan is smaller than the requested width', async () => {
  const report = async (recipe: { width?: number; height?: number; maxPixels?: number }) =>
    (await convert(pdf(), { ...recipe, page: 1, format: 'png' })).report
  expect(await report({ width: 1600 })).toMatch(
    /^A width of 1,600 would enlarge the picture, so it was not used\.$/mu,
  )
  expect(await report({ width: 2, height: 9 })).toMatch(
    /^A height of 9 would enlarge the picture, so it was not used\.$/mu,
  )
  for (const recipe of [{}, { width: 2 }, { width: 1 }, { width: 2, maxPixels: 1 }])
    expect(await report(recipe)).not.toContain('enlarge')
})
it('stops page, form and trailer cycles', async () => {
  const items = parts()
  items[2] = '<</Kids[2 0 R]>>'
  await expect(openPdf(objects(items))).rejects.toBeInstanceOf(ImageError)
  const loop = await openPdf(pdf('/X Do', streamObject('/Subtype/Form', '/X Do')))
  expect(loop.report.pages).toMatchObject([{ unsupported: 'damaged', scan: false }])
  expect(await samples(objects(parts(), `/Prev ${pdf().indexOf('xref')}`))).toEqual(blackWhite)
})
it('bounds 512 seeded mutations through the public PDF entry', async () => {
  let seed = 317
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 512; i++) {
    const b = pdf()
    for (let j = 0; j <= i % 6; j++) {
      const p = 5 + (next() % (b.length - 5))
      b[p] = (b[p] ?? 0) ^ (1 << (next() % 8))
    }
    try {
      await samples(i % 8 ? b : b.subarray(0, next() % b.length))
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
})

it('checks an empty user password and returns permission flags for revisions 2 through 6', async () => {
  const fromHex = (s: string) => Buffer.from(s, 'hex').toString('latin1')
  for (const [revision, security, contents, pixels] of encrypted) {
    const items = parts('', gray(fromHex(pixels)), '', [security])
    items[3] = streamObject('', fromHex(contents))
    const trailer =
      '/ID [<00000000000000000000000000000000><00000000000000000000000000000000>]/Encrypt 6 0 R'
    const file = objects(items, trailer)
    expect((await inspect(file)).pdf?.permissions, String(revision)).toBe(-4)
    expect(await samples(file)).toEqual(blackWhite)
    items[5] = security.replace(/\/U<../u, '/U<ff')
    await expect(convert(objects(items, trailer), { page: 1, format: 'png' })).rejects.toThrow(
      /password/,
    )
  }
})
it('reads key fields that Acrobat fills up to 127 bytes, and flags written without a sign', async () => {
  const [, security = '', contents = '', pixels = ''] = encrypted.at(-1) ?? []
  const fill = '00'.repeat(127 - 48)
  const padded = security
    .replace(/\/(U|O)<([0-9a-f]{96})>/gu, `/$1<$2${fill}>`)
    .replace('/P -4', '/P 4294967292')
  expect(padded.length).toBe(security.length + 4 * (127 - 48) + 8)
  const text = (value: string) => Buffer.from(value, 'hex').toString('latin1')
  const items = parts(text(contents), gray(text(pixels)), '', [padded])
  const file = await openPdf(objects(items, '/Encrypt 6 0 R'))
  expect(file.report.permissions).toBe(-4)
  expect(await samples(file)).toEqual(blackWhite)
})
it('opens object streams with and without a hybrid table', async () => {
  for (const hybrid of [false, true]) {
    const file = packedPdf(hybrid)
    expect((await inspect(file)).pdf?.rebuilt).toBe(false)
    expect(await samples(file)).toEqual(blackWhite)
  }
})
it('prefers the table of a hybrid file to its stream', async () => {
  const turned = '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Rotate 180>>'
  expect(await samples(packedPdf(true, turned))).toEqual([...blackWhite].reverse())
})
it('selects a later page without renumbering its figures', async () => {
  const file = twoPages()
  const report = await inspect(file, { page: 2 })
  expect(report.pdf?.pages).toMatchObject([{ page: 2, count: 1, firstDataset: 1 }])
  expect(report.datasets.map((d) => d.index)).toEqual([1])
  expect((await preview(file, { page: 2 })).selection).toMatchObject({ page: 2, dataset: 1 })
  expect(await samples(file, { page: 2 })).toEqual([255, 255, 255, 0, 0, 0])
  await expect(convert(file, { format: 'png' })).rejects.toThrow(/Choose a scan/)
  await expect(openImage(file).pixels()).rejects.toThrow(/"dataset" starting at 0\.$/u)
})
it('samples a scan over the integer rectangle covered by its outer edges', async () => {
  const file = pdf('2.01 0 0 1 0 0 cm /X Do')
  expect(await samples(file)).toEqual([0, 0, 0, 170, 170, 170])
})
it('respects byte-aligned CCITT rows, color limits and expansion limits', async () => {
  const fax = streamObject(
    '/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns 2/EncodedByteAlign true>>',
    '\x80\x80',
  )
  expect(await samples(pdf(draw, fax), { dataset: 0 })).toEqual(Array(12).fill(255))
  await expect(
    samples(pdf(draw, gray('\0\x01', '/ColorSpace [/DeviceN [/X /Y] /DeviceRGB <<>>]'))),
  ).rejects.toThrow(/tint/)
  await expect(samples(pdf(draw, gray('\0\x01', '/Width 99999999')))).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

it('reads adjacent JPEG regions and a smaller level without mixing rows', async () => {
  const width = 320
  const height = 64
  const pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3
      pixels.fill((y < 32 ? 0 : 128) + (x < 160 ? 0 : 64), at, at + 3)
    }
  const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer()
  const image = streamObject(
    '/Subtype/Image/Width 320/Height 64/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode',
    jpeg.toString('latin1'),
  )
  const dataset = await (await openPdf(pdf(draw, image))).select({ dataset: 0 })
  for (const [x, y, value] of [
    [0, 48, 128],
    [160, 48, 192],
    [0, 0, 0],
    [160, 0, 64],
    [0, 4, 0],
    [160, 4, 64],
  ] as const) {
    for await (const block of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x,
      y,
      width: 160,
      height: 4,
    })) {
      for (let row = 0; row < 4; row++)
        expect(
          block.data
            .subarray(row * block.stride, row * block.stride + 480)
            .every((n) => n === value),
        ).toBe(true)
    }
  }
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    resolutionLevel: 1,
  })) {
    expect([block.width, block.height, block.data[0], block.data.at(-1)]).toEqual([160, 32, 0, 192])
  }
})

it('reads Group 3 fax rows with and without line markers', async () => {
  // White run of two (0111). The second stream prefixes it with the 12-bit EOL.
  for (const bytes of ['\x70', '\0\x17']) {
    const fax = gray(
      bytes,
      '/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K 0/Columns 2/Rows 1>>',
    )
    expect(await samples(pdf(draw, fax))).toEqual(Array(6).fill(255))
  }
})

it('converts calibrated colors and solid inks and rejects an invalid white point', async () => {
  const colors = (space: string, bytes: string) =>
    samples(pdf(draw, gray(bytes, `/ColorSpace ${space}`)))
  const white = '/WhitePoint[.9505 1 1.089]'
  expect(await colors(`[/CalGray <<${white}>>]`, '\0\xff')).toEqual(blackWhite)
  // These RGB and CMYK samples match the RGB output of pdfimages -png.
  expect(await colors(`[/CalRGB <<${white}>>]`, '\xff\0\x10\xff\0\x10')).toEqual([
    255, 0, 98, 255, 0, 98,
  ])
  expect(await colors('/DeviceCMYK', '\0\x80\xff\x20\x80\0\xff\x80')).toEqual([
    219, 119, 16, 70, 113, 20,
  ])
  const lab = await colors(`[/Lab <<${white}>>]`, '\0\x80\x80\xff\x80\x80')
  expect(lab.slice(0, 3).every((n) => n <= 2)).toBe(true)
  expect(lab.slice(3).every((n) => n >= 254)).toBe(true)
  await expect(colors('[/CalGray <</WhitePoint[0 1 0]>>]', '\0\xff')).rejects.toBeInstanceOf(
    ImageError,
  )
})

it('uses shared JBIG2 symbols in figures and packed page masks', async () => {
  for (const mask of [false, true]) {
    const input = sharedPdf(mask)
    const report = await inspect(input)
    expect(report.pdf?.pages[0]?.unsupported).toBeUndefined()
    expect(report.message).toContain('For the scan')
    expect(await samples(input)).toEqual(blackWhite)
    if (!mask) expect(await samples(input, { dataset: 0 })).toEqual(blackWhite)
  }
})

it('refuses a scan with a visible annotation but keeps its figure', async () => {
  const annotated = (flags: number) => {
    const items = parts()
    items[2] = '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Annots[6 0 R]>>'
    items.push(
      `<</Type/Annot/Subtype/Square/Rect[0 0 2 1]/F ${flags}/AP<</N 7 0 R>>>>`,
      streamObject('/Subtype/Form/BBox[0 0 2 1]/Resources<<>>', '0 g 0 0 2 1 re f'),
    )
    return objects(items)
  }
  expect((await inspect(annotated(4))).pdf?.pages[0]).toMatchObject({ scan: false, drawings: true })
  await expect(samples(annotated(4))).rejects.toThrow(/drawings/)
  expect(await samples(annotated(4), { dataset: 0 })).toEqual(blackWhite)
  expect(await samples(annotated(2))).toEqual(blackWhite)
  // Many scans carry links and closed notes, which paint nothing.
  const linked = (rest: string) => {
    const items = parts()
    items[2] = `<</Type/Page/Parent 2 0 R/Contents 4 0 R/Annots[<</Rect[0 0 2 1]${rest}>>]>>`
    return objects(items)
  }
  for (const rest of ['/Subtype/Link/Border[0 0 0]', '/Subtype/Link/BS<</W 0>>', '/Subtype/Popup'])
    expect(await samples(linked(rest))).toEqual(blackWhite)
  for (const rest of ['/Subtype/Link', '/Subtype/Link/Border[0 0 1]', '/Subtype/Text'])
    await expect(samples(linked(rest))).rejects.toThrow(/drawings/)
})

it('refuses scans that depend on optional layer visibility', async () => {
  for (const marked of [true, false]) {
    const items = parts(
      `q ${draw} Q ${marked ? '/OC /Hidden BDC' : ''} 2 0 0 1 0 0 cm /Y Do ${marked ? 'EMC' : ''}`,
      gray('\xff\xff'),
      '',
      [gray('\0\0', marked ? '' : '/OC 7 0 R'), '<</Type/OCG/Name(hidden)>>'],
    )
    items[0] = '<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[7 0 R]/D<</OFF[7 0 R]>>>>>>'
    items[1] = items[1]?.replace('/Resources<<', '/Resources<</Properties<</Hidden 7 0 R>>') ?? ''
    const input = objects(items)
    await expect(samples(input)).rejects.toThrow(/openPdfPages/)
    expect(await samples(input, { dataset: 1 })).toEqual(Array(6).fill(0))
  }
})

it('lets a soft mask override a color key on a page and a figure', async () => {
  const file = pdf(draw, gray('\0\0', '/SMask 6 0 R /Mask[0 0]'), '', [gray('\xff\0')])
  expect(await samples(file)).toEqual(blackWhite)
  expect(await samples(file, { dataset: 0 })).toEqual([0, 0, 0, 255, 255, 255, 255, 0])
})

it('refuses a JPEG color key instead of showing the hidden pixels', async () => {
  const jpeg = await sharp(Buffer.alloc(6), { raw: { width: 2, height: 1, channels: 3 } })
    .jpeg()
    .toBuffer()
  const image = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode/Mask[0 0 0 0 0 0]',
    jpeg.toString('latin1'),
  )
  const file = pdf(draw, image)
  expect((await inspect(file)).pdf?.pages[0]?.scan).toBe(false)
  await expect(samples(file, { dataset: 0 })).rejects.toThrow(/color key/)
  await expect(samples(file)).rejects.toThrow(/color key/)
})

it('rejects a short soft mask instead of turning missing pixels white', async () => {
  const file = pdf(draw, gray('\0\0', '/SMask 6 0 R'), '', [gray('\xff')])
  await expect(samples(file, { dataset: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  // A 25 MP mask fits in memory. An empty stream is still short.
  const empty = pdf(draw, gray('\0\0', '/SMask 6 0 R'), '', [gray('', '/Width 5000/Height 5000')])
  await expect(samples(empty, { dataset: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const large = gray('', '/Width 60000/Height 60000')
  const oversized = pdf(draw, gray('\0\0', '/SMask 6 0 R'), '', [large])
  await expect(samples(oversized, { dataset: 0 })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('clamps the result when a preblended white pixel rounds above white', async () => {
  const file = pdf(draw, gray('\x81\x80', '/SMask 6 0 R'), '', [gray('\x80\x80', '/Matte [0]')])
  expect((await inspect(file)).pdf?.pages[0]?.scan).toBe(false)
  expect(await samples(file, { dataset: 0 })).toEqual(Array(2).fill([255, 255, 255, 128]).flat())
})

it('clips the crop box to the physical page before rotating it', async () => {
  const file = pdf(draw, undefined, '/CropBox[-1 0 3 1]/Rotate 90')
  expect((await inspect(file)).pdf?.pages[0]).toMatchObject({ width: 1, height: 2, scan: true })
  expect(await samples(file)).toEqual(blackWhite)
  expect(await samples(pdf(draw, undefined, '/CropBox[2 1 0 0]'))).toEqual(blackWhite)
})

it('respects winding when two rectangles clip the same part of a scan', async () => {
  const clipped = (second: string) =>
    pdf(`q ${draw} Q 0 0 2 1 re ${second} W n 2 0 0 1 0 0 cm /Y Do`, gray('\xff\xff'), '', [
      gray('\0\0'),
    ])
  expect(await samples(clipped('2 0 -2 1 re'))).toEqual(Array(6).fill(255))
  expect(await samples(clipped('0 0 2 1 re'))).toEqual(Array(6).fill(0))
})

it('refuses a tilted clip even if the image itself is upright', async () => {
  const turn = '1 1 -1 1 1 -.5 cm'
  const back = '.5 -.5 .5 .5 -.25 .75 cm'
  const file = pdf(
    `q ${draw} Q ${turn} 0 0 1 1 re W n ${back} 2 0 0 1 0 0 cm /Y Do`,
    gray('\xff\xff'),
    '',
    [gray('\0\0')],
  )
  await expect(samples(file)).rejects.toThrow(/openPdfPages/)
  const form = streamObject('/Subtype/Form/BBox[0 0 1 1]', `${back} 2 0 0 1 0 0 cm /Y Do`)
  await expect(samples(pdf(`${turn} /X Do`, form, '', [gray('\0\0')]))).rejects.toThrow(
    /openPdfPages/,
  )
})

it('checks a direct PDF metadata budget before reading the file', async () => {
  const bytes = pdf()
  let reads = 0
  const source = {
    size: bytes.length,
    async read(offset: number, length: number) {
      reads++
      return bytes.subarray(offset, offset + length)
    },
  }
  await expect(openPdf(source, { maxMetadataBytes: bytes.length - 1 })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  expect(reads).toBe(0)
  expect((await openPdf(source, { maxMetadataBytes: bytes.length })).report.pageCount).toBe(1)
})

it('skips a page over the pixel limit when recommending a scan', async () => {
  const items = parts(`q ${draw} Q .0001 0 0 .0001 0 0 cm /X Do`)
  items[1] = items[1]?.replace('3 0 R', '3 0 R 6 0 R').replace('/Count 1', '/Count 2') ?? ''
  items.push('<</Type/Page/Parent 2 0 R/Contents 7 0 R>>', streamObject('', draw))
  const file = objects(items)
  const result = await inspect(file)
  expect(result.pdf?.pages[0]).toMatchObject({ scan: false, unsupported: 'complex' })
  expect(result.message).toContain('For the scan on page 2')
  await expect(samples(file)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect(await samples(file, { dataset: 0 })).toEqual(blackWhite)
})

it('flags a missing mask object instead of revealing the whole image', async () => {
  for (const key of ['SMask', 'Mask']) {
    const file = pdf(draw, gray('\0\0', `/${key} 6 0 R`))
    expect((await inspect(file)).pdf?.pages[0]).toMatchObject({
      scan: false,
      unsupported: 'damaged',
    })
    await expect(samples(file)).rejects.toThrow(/damaged/)
    await expect(samples(file, { dataset: 0 })).rejects.toBeInstanceOf(ImageError)
  }
})

it('undoes the lossy JPX transform on three inks and keeps black', async () => {
  // Poppler pdfimages on this four-component stream.
  expect(await samples(inkFigure(), { dataset: 0 })).toEqual([
    69, 175, 218, 7, 72, 117, 49, 51, 116, 223, 232, 10,
  ])
})

it('uses the last visible JPEG samples at the right and bottom of a PDF figure', async () => {
  const data = Buffer.alloc(32 * 32 * 3)
  for (let i = 0; i < 1024; i++) data[i * 3 + (i % 32 >= 26 || i >= 26 * 32 ? 0 : 2)] = 255
  for (const kind of ['baseline', 'progressive', 'rgb']) {
    const progressive = kind === 'progressive'
    const jpeg = await sharp(data, { raw: { width: 32, height: 32, channels: 3 } })
      .jpeg({ progressive, quality: 98 })
      .toBuffer()
    // Keep every encoded block. Move the outer color bars into padding.
    const frame = jpeg.indexOf(Buffer.from([255, progressive ? 194 : 192]))
    expect(frame).toBeGreaterThan(0)
    jpeg.writeUInt16BE(26, frame + 5)
    jpeg.writeUInt16BE(26, frame + 7)
    // The RGB identifiers select separate component interpolation.
    if (kind === 'rgb') {
      const scan = jpeg.indexOf(Buffer.from([255, 218]))
      for (let c = 0; c < 3; c++) {
        jpeg[frame + 10 + 3 * c] = jpeg[scan + 5 + 2 * c] = 'RGB'.charCodeAt(c)
      }
    }
    const figure = streamObject(
      '/Subtype/Image/Width 26/Height 26/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode',
      jpeg.toString('latin1'),
    )
    const ref = await sharp(jpeg).raw().toBuffer()
    const actual = await samples(pdf(draw, figure), { dataset: 0 })
    expect(actual.length).toBe(ref.length)
    expect(Math.max(...actual.map((v, i) => Math.abs(v - (ref[i] ?? 0))))).toBeLessThanOrEqual(3)
  }
})

it('applies the PDF decode array to a gray JPEG', async () => {
  const jpeg = await sharp(Buffer.from([60, 60]), { raw: { width: 2, height: 1, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 100 })
    .toBuffer()
  const file = pdf(draw, gray(jpeg.toString('latin1'), '/Filter/DCTDecode/Decode[1 0]'))
  expect(await samples(file, { dataset: 0 })).toEqual([195, 195, 195, 195, 195, 195])
})

it('adapts Lab figures from the declared white point', async () => {
  // pdfimages -png, D50, with a* and b* encoded as offset bytes.
  const image = gray(
    '\x80\xb0\xa0\x70\x60\x58',
    '/ColorSpace [/Lab <</WhitePoint[.9642 1 .82491]/Range[-128 127 -128 127]>>]',
  )
  expect(await samples(pdf(draw, image), { dataset: 0 })).toEqual([198, 79, 68, 0, 120, 170])
})

it('keeps Lab units in a one-ink DeviceN tint', async () => {
  const image = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace [/DeviceN [/Spot] ' +
      '[/Lab <</WhitePoint[.9642 1 .82491]/Range[-128 127 -128 127]>>] ' +
      '<</FunctionType 2/Domain[0 1]/N 1/C0[100 0 0]/C1[0 0 0]>>]',
    '\0\xff',
  )
  expect(await samples(pdf(draw, image), { dataset: 0 })).toEqual([255, 255, 255, 0, 0, 0])
})

it('clips a Separation tint to the function range', async () => {
  const image = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace [/Separation /Spot ' +
      '/DeviceGray <</FunctionType 2/Domain[0 1]/Range[.2 .8]/N 1>>]',
    '\0\xff',
  )
  expect(await samples(pdf(draw, image))).toEqual([51, 51, 51, 204, 204, 204])
})

it('clips decoded CMYK components before mixing the inks', async () => {
  const image = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceCMYK/Decode[-1 2 0 1 0 1 0 1]',
    '\x00\xff\x00\x00\xff\xff\x00\x00',
  )
  expect(await samples(pdf(draw, image))).toEqual([236, 0, 140, 46, 49, 146])
})

it('honors ColorTransform zero for baseline and progressive PDF JPEGs', async () => {
  for (const progressive of [false, true]) {
    const jpeg = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'black' } })
      .jpeg({ progressive, quality: 100, chromaSubsampling: '4:4:4' })
      .toBuffer()
    const image = streamObject(
      '/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB' +
        '/Filter/DCTDecode/DecodeParms<</ColorTransform 0>>',
      jpeg.toString('latin1'),
    )
    expect(await samples(pdf(draw, image))).toEqual([0, 128, 128, 0, 128, 128])
  }
})

it('paints a stencil with the selected DeviceRGB fill', async () => {
  const stencil = streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40')
  expect(await samples(pdf(`/DeviceRGB cs 1 0 0 sc ${draw}`, stencil))).toEqual([
    255, 0, 0, 255, 255, 255,
  ])
})

it('does not recommend a scan that needs a pattern to color a stencil', async () => {
  const stencil = streamObject('/Subtype/Image/Width 2/Height 1/ImageMask true', '\x40')
  const input = pdf(`/Pattern cs /P scn ${draw}`, stencil)
  expect((await openPdf(input)).report.pages[0]?.scan).toBe(false)
})
