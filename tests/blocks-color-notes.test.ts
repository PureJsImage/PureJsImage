import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { main10PqFixture } from '../benchmark/heif/compatibility/generated-fixtures.ts'
import { experimentalHeifCodec } from '../src/codec-entries/experimental/heic.ts'
import { inspectIccProfile } from '../src/codecs/icc.ts'
import { openImage } from '../src/index.ts'
import { createTools } from '../src/tools.ts'
import { pngWithChunk, untaggedPng } from './helpers/jpegxl-untagged-input.ts'
import { photo } from './support/format-inputs.ts'

const avif = (name: string) =>
  readFile(new URL(`../benchmark/corpus/files/avif/${name}`, import.meta.url))

/** What the report says after the first line, and the numbers of the first pixel. */
const read = async (
  input: Uint8Array,
  open: (input: Uint8Array) => ReturnType<typeof openImage> = openImage,
) => {
  const image = await open(input)
  const { data, report } = await image.region({ x: 0, y: 0, width: 1, height: 1 }).pixels()
  const notes = report
    .split('\n')
    .filter((line) => /\b(?:sRGB|bits|range|profile|gamma)\b/u.test(line))
  return { data: Array.from(data, Number), notes }
}

/** A gamma of 1, as PNG writes it. */
const linear = Uint8Array.of(0, 1, 0x86, 0xa0)
/** The white and the primaries of Display P3 in PNG units. */
const primaries = new Uint8Array(32)
for (const [index, value] of [31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000].entries())
  new DataView(primaries.buffer).setUint32(4 * index, value)

/** One row of a TIFF without compression. */
const tiff = (photometric: number, bits: number, samples: number, data: Uint8Array) => {
  const tags = [
    [256, (data.length * 8) / bits / samples],
    [257, 1],
    [258, bits],
    [259, 1],
    [262, photometric],
    [273, 134],
    [277, samples],
    [278, 1],
    [279, data.length],
  ] as const
  const file = new Uint8Array(160 + data.length)
  const view = new DataView(file.buffer)
  file.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8])
  view.setUint16(8, tags.length)
  for (const [index, [tag, value]] of tags.entries()) {
    const at = 10 + 12 * index
    const several = tag === 258 && samples > 1
    view.setUint16(at, tag)
    view.setUint16(at + 2, 3)
    view.setUint32(at + 4, several ? samples : 1)
    if (several) view.setUint32(at + 8, 122)
    else view.setUint16(at + 8, value)
  }
  for (let sample = 0; sample < samples; sample++) view.setUint16(122 + 2 * sample, bits)
  file.set(data, 134)
  return file
}

describe('the report names what a decoder did to the colors', () => {
  it('names the color profile of a JPEG', async () => {
    const jpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#d02040' },
    })
      .withIccProfile('p3')
      .jpeg()
      .toBuffer()
    expect((await read(jpeg)).notes).toEqual([
      expect.stringMatching(
        /^The colors were converted to sRGB with the color profile of the file \(.*P3.*\)\.$/u,
      ),
    ])
  })

  it('names the gamma and the primaries of a PNG', async () => {
    const png = untaggedPng(2, 8, 4, 4)
    expect((await read(png)).notes).toEqual([])
    expect((await read(pngWithChunk(png, 'gAMA', linear))).notes).toEqual([
      'The colors were converted to sRGB from a gamma of 1.',
    ])
    const both = pngWithChunk(pngWithChunk(png, 'gAMA', linear), 'cHRM', primaries)
    expect((await read(both)).notes).toEqual([
      'The colors were converted to sRGB from the primaries in the file with a gamma of 1.',
    ])
  })

  it('names HDR colors, other primaries and fewer bits of AVIF', async () => {
    expect((await read(await avif('identity-pq-10bpc-yuv444-16x12.avif'))).notes).toEqual([
      'The colors were converted to sRGB from Rec. 2020 with PQ (HDR).',
      'The file has 10 bits for each sample. These samples have 8.',
    ])
    expect((await read(await avif('libavif-colors-text-wcg-sdr-rec2020.avif'))).notes).toEqual([
      'The colors were converted to sRGB from Rec. 2020 with linear light.',
    ])
  })

  it('says that a HEIC with 10 bits gives 8, and that its HDR colors stay as they are', async () => {
    const { openImage: open } = createTools({ codecs: [experimentalHeifCodec] })
    expect((await read(new Uint8Array(main10PqFixture()), open)).notes).toEqual([
      'The file uses Rec. 2020 with PQ (HDR). This reader does not convert it to sRGB.',
      'The file uses the limited video range, 16 to 235 of 255. The samples were stretched to the full range.',
      'The file has 10 bits for each sample. These samples have 8.',
    ])
  })

  it('does not take the 24 or 32 bits of a whole pixel for a sample', async () => {
    for (const format of ['bmp', 'tga', 'ico'])
      expect((await read(await photo(format))).notes, format).toEqual([])
  })

  it('names the largest number of gray with 9 to 15 bits, and that colors were stretched', async () => {
    expect(await read(tiff(1, 12, 1, Uint8Array.of(0xff, 0xf8, 0x00)))).toEqual({
      data: [4095],
      notes: ['The file has 12 bits for each sample. The largest number is 4095.'],
    })
    expect(
      await read(tiff(2, 12, 3, Uint8Array.of(0xff, 0xf8, 0, 0, 0, 0xff, 0xf8, 0, 0))),
    ).toEqual({
      data: [65535, 0x8008, 0],
      notes: ['The file has 12 bits for each sample. They were stretched to 16 bits.'],
    })
    const gray = await read(await readFile(new URL('fixtures/values/10.avif', import.meta.url)))
    expect(gray.notes).toContain(
      'The file has 10 bits for each sample. The largest number is 1023.',
    )
  })

  it('names colors that are no RGB', async () => {
    expect(await read(tiff(8, 8, 3, Uint8Array.of(255, 0, 0)))).toEqual({
      data: [255, 255, 255],
      notes: ['The colors were converted to sRGB from CIE-LAB.'],
    })
  })
})

it('reads a color profile whose name is damaged', async () => {
  const profile = (
    await sharp({
      create: { width: 1, height: 1, channels: 3, background: '#000000' },
    })
      .withIccProfile('p3')
      .png()
      .toBuffer()
      .then((png) => sharp(png).metadata())
  ).icc
  if (!profile) throw new Error('No profile')
  expect(inspectIccProfile(profile).description).toContain('P3')
  const at = profile.indexOf('desc')
  const start = profile.readUInt32BE(at + 4)
  // A length that points behind the tag.
  profile.writeUInt32BE(
    0x7fffffff,
    start + (profile.toString('latin1', start, start + 4) === 'mluc' ? 20 : 8),
  )
  expect(inspectIccProfile(profile).description).toBeUndefined()
})
