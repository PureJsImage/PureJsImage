import sharp from 'sharp'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdf } from '../src/readers/pdf.ts'
import { draw, gray, indexedJpx, objects, parts, pdf, streamObject } from './helpers/pdf.ts'
import { encrypted } from './helpers/pdf-encrypted.ts'
import { calc, inkSamples, tintPicture } from './helpers/pdf-tint.ts'

async function pixels(
  bytes: Uint8Array,
  choice: { dataset: number } | { page: number } = { dataset: 0 },
) {
  const plane = await (await openPdf(bytes)).select(choice)
  for await (const block of plane.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
    return [...block.data]
  throw new Error('Missing PDF pixels')
}

it('matches pdfimages for functions 0, 2, 3 and 4 and one, two, four and six inks', async () => {
  const expected = [
    [255, 255, 255, 35, 31, 32],
    [128, 64, 32, 64, 255, 64],
    [239, 239, 16, 191, 191, 64],
    [102, 102, 102, 41, 41, 41],
    [0, 255, 80, 255, 128, 0],
    [51, 0, 255, 128, 3, 128],
  ]
  for (const [i, file] of inkSamples().entries()) {
    expect(await pixels(file)).toEqual(expected[i])
    expect(await pixels(file, { page: 1 })).toEqual(expected[i])
  }
})
const graySpace = '/DeviceGray'
const blackWhite = [0, 0, 0, 255, 255, 255]
const unit = '<</FunctionType 2/Domain[0 1]/N 1>>'
it('reads packed samples at each PDF precision, including 12 and unsigned 32 bits', async () => {
  for (const bits of [1, 2, 4, 8, 12, 16, 24, 32]) {
    const table = Buffer.from(
      ('1'.repeat(bits) + '0'.repeat(bits))
        .padEnd(8, '0')
        .match(/.{8}/gu)
        ?.map((s) => Number.parseInt(s, 2)) ?? [],
    ).toString('latin1')
    const fn = streamObject(
      `/FunctionType 0/Domain[.2 .8]/Size[2]/BitsPerSample ${bits}/Encode[1 0]/Decode[-1 2]/Range[.2 .8]`,
      table,
    )
    expect(await pixels(tintPicture(0, fn, '\0\xff', graySpace))).toEqual([
      51, 51, 51, 204, 204, 204,
    ])
  }
})
it('keeps signed Lab coordinates and supports a function per component', async () => {
  const white = '<</FunctionType 2/Domain[0 1]/C0[100]/C1[0]/N 1>>'
  const zero = '<</FunctionType 2/Domain[0 1]/C1[0]/N 1>>'
  expect(
    await pixels(
      tintPicture(
        1,
        `[${white}${zero}${zero}]`,
        '\0\xff',
        '[/Lab <</WhitePoint[.9642 1 .82491]>>]',
      ),
    ),
  ).toEqual([255, 255, 255, 0, 0, 0])
})
it('chooses the next interval at a stitching bound and clips the final range', async () => {
  const fn = `<</FunctionType 3/Domain[0 1]/Range[.1 .9]/Bounds[.5]/Encode[0 1 0 1]/Functions[${unit}${unit}]>>`
  expect(await pixels(tintPicture(0, fn, '\x7f\x80', graySpace, '/Decode[0 .99609375]'))).toEqual([
    230, 230, 230, 26, 26, 26,
  ])
})
it('keeps the low bits of 16-bit tints and compares the whole cache key', async () => {
  const fn = calc(1, 1, '.501 gt {1}{0}ifelse')
  expect(
    await pixels(tintPicture(1, fn, '\x80\x40\x80\x43', graySpace, '/BitsPerComponent 16')),
  ).toEqual(blackWhite)
  expect(await pixels(tintPicture(2, calc(2, 3, '0'), '\0\x1f\x01\0'))).toEqual([0, 31, 0, 1, 0, 0])
})
it('applies color keys before reversed Decode and expands an Indexed DeviceN table', async () => {
  const fn = calc(2, 3, '0')
  const mask = tintPicture(
    2,
    fn,
    '\x1e',
    '/DeviceRGB',
    '/BitsPerComponent 2/Decode[1 0 0 1]/Mask[0 0 1 1]',
  )
  expect(await pixels(mask)).toEqual([255, 255, 255, 0, 0, 170, 0, 255])
  const indexed = gray(
    '\0\xff',
    '/ColorSpace[/Indexed [/DeviceN [/A /B] /DeviceRGB 6 0 R] 1 <00ff8004>]/Decode[1 0]',
  )
  expect(await pixels(pdf(draw, indexed, '', [fn]))).toEqual([128, 4, 0, 0, 255, 0])
})
it('applies All to each plate and leaves earlier layers visible through None', async () => {
  const ink = (name: string) =>
    gray('\0\xff', `/ColorSpace[/Separation /${name} /DeviceGray ${unit}]`)
  expect(await pixels(pdf(draw, ink('All')))).toEqual([255, 255, 255, 0, 0, 0])
  const layers = pdf(`${draw} /Y Do`, gray('\0\xff'), '', [ink('None')])
  expect(await pixels(layers, { page: 1 })).toEqual(blackWhite)
  expect(await pixels(layers, { dataset: 1 })).toEqual(Array(6).fill(255))
})
it('keeps page names separate inside Indexed and DeviceN', async () => {
  const source = gray('\0\x01', `/ColorSpace[/Indexed [/DeviceN [/A] /Tone ${unit}] 1 <00ff>]`)
  const items = parts('/X Do /X Do', source)
  items[1] = '<</Type/Pages/Count 2/Kids[3 0 R 6 0 R]/MediaBox[0 0 2 1]>>'
  const page = (tone: string) =>
    `<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</XObject<</X 5 0 R>>/ColorSpace<</Tone ${tone}>>>>>>`
  items[2] = page('/DeviceGray')
  items.push(page('[/CalGray <</WhitePoint[1 1 1]>>]'))
  const doc = await openPdf(objects(items))
  expect(doc.firstOf(3)).toBe(2)
})
it('evaluates the PDF calculator operators with typed operands, degrees and nested branches', async () => {
  const programs = [
    'dup .5 ge { 1 } { 0 } ifelse exch pop',
    '0 lt {1} {false not {1} {0} ifelse} ifelse',
    'pop 2 3 2 copy add 5 eq 3 1 roll mul 6 eq and',
    'pop 1 2 1 index mul 2 eq exch 1 eq and',
    'pop -9 abs sqrt 3 eq 5 2 idiv 2 eq and 7 3 mod 1 eq and',
    'pop 1 neg -1 eq 2 3 exp 8 eq and 1 ln 0 eq and 100 log 2 eq and',
    'pop 90 sin 1 eq 0 cos 1 eq and -1 0 atan 270 eq and',
    'pop 1.6 round 2 eq -1.5 round -1 eq and 1.1 ceiling 2 eq and -1.1 floor -2 eq and',
    'pop -1.9 truncate -1 eq 2 cvr 2 div cvi 1 eq and',
    'pop 1 2 bitshift 4 eq -1 -31 bitshift 1 eq and 3 1 xor 2 eq and 1 2 or 3 eq and 7 not -8 eq and',
    'pop 1 2 ne true false xor and 2 2 le and 3 2 gt and false or',
  ]
  for (const [i, expr] of programs.entries()) {
    const program = i < 2 ? expr : `% test\n${expr} {1} {0} ifelse`
    const file = tintPicture(1, calc(1, 1, program), '\0\xff', graySpace)
    expect(await pixels(file), expr).toEqual(i === 0 ? blackWhite : Array(6).fill(255))
  }
})
it('reports unsupported ink functions with the space, count and type', async () => {
  await expect(
    pixels(tintPicture(2, '<</FunctionType 9/Domain[0 1 0 1]>>', 'abcd')),
  ).rejects.toThrow(/DeviceN with 2 inks, tint function type 9/)
  await expect(
    pixels(
      tintPicture(
        0,
        streamObject(
          '/FunctionType 0/Domain[0 1]/Range[0 1]/BitsPerSample 8/Order 3/Size[2]',
          'ab',
        ),
        'ab',
        graySpace,
      ),
    ),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  await expect(pixels(pdf(draw, gray('ab', '/ColorSpace/Pattern')))).rejects.toThrow(/Pattern/)
})
it('bounds calculator programs, stack, stitching cycles and sample tables', async () => {
  for (const program of [
    'dup '.repeat(130),
    '1 '.repeat(5000),
    ' '.repeat(65536),
    'true {'.repeat(40) + '} if '.repeat(40),
  ]) {
    await expect(
      pixels(tintPicture(1, calc(1, 1, program), 'ab', graySpace)),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  }
  for (const program of [
    'pop pop',
    '1 0 div',
    '-1 sqrt',
    'true add',
    'false { badop } if',
    '1.0 index',
    '5 1 roll',
    'true { 2 }',
    'true',
    '2',
  ]) {
    await expect(
      pixels(tintPicture(1, calc(1, 1, program), 'ab', graySpace)),
    ).rejects.toBeInstanceOf(ImageError)
  }
  for (const fn of [
    '<</FunctionType 3/Domain[0 1]/Bounds[]/Encode[0 1]/Functions[6 0 R]>>',
    streamObject('/FunctionType 0/Domain[0 1]/Range[0 1]/Size[999999999]/BitsPerSample 32', ''),
  ]) {
    await expect(pixels(tintPicture(0, fn, 'ab', graySpace))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  }
})
it('finishes 512 damaged function objects with pixels or a typed error', async () => {
  const files = inkSamples()
  let seed = 847
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  for (let i = 0; i < 512; i++) {
    const b = Buffer.from(files[i % files.length] ?? [])
    const start = b.indexOf('6 0 obj') + 8,
      end = b.lastIndexOf('endobj')
    for (let j = 0; j <= i % 5; j++) {
      const at = start + (next() % (end - start))
      b[at] = (b[at] ?? 0) ^ (1 << (next() >>> 29))
    }
    try {
      await pixels(b)
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
})
it('uses the string filter for palettes inside protected images', async () => {
  const bytes = (s: string) => Buffer.from(s, 'hex').toString('latin1')
  for (const [revision, security, contents, data] of encrypted) {
    // The image and its two-entry palette are both bytes 00 ff in object 5.
    const table = revision === 4 ? '(\\000\\377)' : `<${data}>`
    const encryption = revision === 4 ? security.replace('/StrF/StdCF', '/StrF/Identity') : security
    const image = gray(
      bytes(data),
      `/ColorSpace [/Indexed [/Separation /S /DeviceGray ${unit}] 1 ${table}]`,
    )
    const items = parts(bytes(contents), image, '', [encryption])
    const id = '<00000000000000000000000000000000>'
    expect(await pixels(objects(items, `/ID[${id}${id}]/Encrypt 6 0 R`))).toEqual(blackWhite)
  }
})
it('reads six ink planes from JPEG 2000 and uses image Decode as other programs do', async () => {
  // imagecodecs.jpeg2k_encode(numpy.arange(24,dtype='uint8').reshape(2,2,6),
  // codecformat='J2K', reversible=True, mct=False)
  const raw = Buffer.from(
    'ff4fff510038000000000002000000020000000000000000000000020000000200000000000000000006070101070101070101070101070101070101' +
      'ff52000c00000001000004040001ff5c00044040ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e34' +
      'ff90000a00000000003f0001ff93df8030078157686f5fcfb414088170557fcfb414088170529fcfb414088168d7bfcfb414088168d85fcfb4140880ba3bbfffd9',
    'hex',
  )
  const file = tintPicture(
    6,
    calc(6, 3, 'pop pop pop'),
    raw.toString('latin1'),
    '/DeviceRGB',
    '/Height 2/Filter/JPXDecode/Decode[1 0 1 0 1 0 1 0 1 0 1 0]',
  )
  expect(await pixels(file)).toEqual([0, 1, 2, 6, 7, 8, 12, 13, 14, 18, 19, 20].map((v) => 255 - v))
})
it('uses the PDF tint for a boxed 16-bit JP2 and for a gray JPEG', async () => {
  // imagecodecs.jpeg2k_encode(numpy.array([[32832,32835]],dtype='uint16'),
  // codecformat='JP2', reversible=True)
  const jp2 = Buffer.from(
    '0000000c6a5020200d0a870a00000014667479706a703220000000006a7032200000002d6a7032680000001669686472000000010000000200010f0700000000000f636f6c7201000000000011000000866a703263' +
      'ff4fff5100290000000000020000000100000000000000000000000200000001000000000000000000010f0101ff52000c00000001000004040001ff5c00044080' +
      'ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e34ff90000a0000000000140001ff93c00fb408027cffd9',
    'hex',
  )
  const fn = calc(1, 1, '.501 gt {1}{0}ifelse')
  expect(
    await pixels(
      tintPicture(
        1,
        fn,
        jp2.toString('latin1'),
        graySpace,
        '/Filter/JPXDecode/BitsPerComponent 16',
      ),
    ),
  ).toEqual(blackWhite)
  const jpeg = await sharp(Buffer.from([60, 60]), { raw: { width: 2, height: 1, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 100 })
    .toBuffer()
  expect(
    await pixels(
      tintPicture(0, fn, jpeg.toString('latin1'), graySpace, '/Filter/DCTDecode/Decode[1 0]'),
    ),
  ).toEqual(Array(6).fill(255))
})
it('refuses to undo a preblended mask in the wrong color space', async () => {
  const image = gray('\0\xff', `/ColorSpace [/Separation /Spot /DeviceGray ${unit}]/SMask 6 0 R`)
  await expect(pixels(pdf(draw, image, '', [gray('\x80\xff', '/Matte[1]')]))).rejects.toThrow(
    /Separation with 1 ink, tint function type 2.*preblended/,
  )
})

it('uses JPEG 2000 indices when the PDF and JP2 agree on each color and channel', async () => {
  expect(await pixels(indexedJpx())).toEqual([255, 0, 0, 0, 0, 255])
  for (const file of [
    indexedJpx('ff00000000fe'),
    indexedJpx(undefined, '000001020000010100000100'),
  ])
    await expect(pixels(file)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})
