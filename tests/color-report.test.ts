import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { convert, explainConvert } from '../src/convert/node.ts'
import {
  adobeRgbProfile,
  displayP3RgbProfile,
  grayGammaProfile,
  sampledSrgbProfile,
} from './icc-fixtures.ts'
import { Image } from './image-library.ts'

const size = 24
const samples = Uint8Array.from({ length: 3 * size * size }, (_, i) => i * 53 + (i >> 5) * 97)
const raw = { width: size, height: size, channels: 3 } as const
const rgb = await sharp(samples, { raw }).png().toBuffer()
const gray = await sharp(samples.subarray(0, size * size), { raw: { ...raw, channels: 1 } })
  .toColourspace('b-w')
  .png()
  .toBuffer()

function chunk(type: string, data: Uint8Array) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4, 'latin1')
  bytes.set(data, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), data.length + 8)
  return bytes
}
const numbers = (...values: number[]) => {
  const bytes = Buffer.alloc(4 * values.length)
  for (const [i, value] of values.entries()) bytes.writeUInt32BE(value, 4 * i)
  return bytes
}
const icc = (profile: Uint8Array) =>
  chunk('iCCP', Buffer.concat([Buffer.from('x\0\0', 'latin1'), deflateSync(profile)]))
const gamma = (value: number) => chunk('gAMA', numbers(value))
const srgbPrimaries = numbers(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)
const p3Primaries = numbers(31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000)
const label = (png: Buffer, ...chunks: Buffer[]) =>
  Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)])
const named = Buffer.from(
  (await sharp(await sharp(rgb).withIccProfile('p3').png().toBuffer()).metadata()).icc ?? [],
)

/** Says if the report has the change, after checking that against the pixels of both files. */
async function converts(plain: Uint8Array, labeled: Uint8Array) {
  const recipe = { format: 'png' } as const
  const options = { describe: true }
  const [before, after] = await Promise.all(
    [plain, labeled].map((bytes) => convert(bytes, recipe, options)),
  )
  if (!before || !after) throw Error('Missing output')
  const [a, b] = await Promise.all(
    [before, after].map(({ bytes }) => sharp(bytes).raw().toBuffer()),
  )
  const moved = a?.some((value, i) => Math.abs(value - (b?.[i] ?? 0)) > 2)
  const codes = after.changes.map((change) => change.code)
  const plan = await explainConvert(labeled, recipe, options)
  expect(before.changes.map((change) => change.code)).not.toContain('COLOR_CONVERTED')
  expect(codes.includes('COLOR_CONVERTED')).toBe(moved)
  expect(plan.changes.some((change) => change.code === 'COLOR_CONVERTED')).toBe(moved)
  return moved
}

describe('reported color conversions', () => {
  it.each([
    ['a named P3 profile', rgb, [icc(named)], true],
    ['a P3 profile without a name', rgb, [icc(displayP3RgbProfile())], true],
    ['an Adobe RGB profile without a name', rgb, [icc(adobeRgbProfile())], true],
    ['an sRGB profile without a name', rgb, [icc(sampledSrgbProfile())], false],
    ['a gray profile', gray, [icc(grayGammaProfile('XYZ ', 1.8))], true],
    ['a color profile in a gray picture', gray, [icc(adobeRgbProfile())], false],
    ['a gamma of 1', rgb, [gamma(100000)], true],
    ['the usual gamma', rgb, [gamma(45455)], false],
    ['sRGB primaries with a gamma', rgb, [gamma(45455), chunk('cHRM', srgbPrimaries)], true],
    ['P3 primaries with a gamma', rgb, [gamma(45455), chunk('cHRM', p3Primaries)], true],
    ['P3 primaries alone', rgb, [chunk('cHRM', p3Primaries)], false],
    ['an sRGB chunk', rgb, [chunk('sRGB', Buffer.of(0)), gamma(45455)], false],
    ['P3 as cICP numbers', rgb, [chunk('cICP', Buffer.of(12, 13, 0, 1))], true],
  ])('match the pixels of a PNG with %s', async (_, png, chunks, expected) => {
    expect(await converts(png, label(png, ...chunks))).toBe(expected)
  })

  it.each(['jpeg', 'webp', 'avif', 'tiff', 'jpegxl'] as const)(
    'match the pixels of a %s file with a profile',
    async (format) => {
      const write = async (png: Buffer) =>
        (await Image.open(png)).keepIcc()[format]().toUint8Array()
      const plain = await write(rgb)
      for (const [profile, expected] of [
        [adobeRgbProfile(), true],
        [sampledSrgbProfile(), false],
      ] as const)
        expect(await converts(plain, await write(label(rgb, icc(profile))))).toBe(expected)
    },
  )

  it('match the pixels of a GIF, whose profile is not used', async () => {
    const gif = await sharp(rgb).gif().toBuffer()
    // The profile goes before the final byte in blocks of up to 255 bytes.
    const parts = [Buffer.from('\x21\xff\x0bICCRGBG1012', 'latin1')]
    for (let at = 0; at < named.length; at += 255) {
      const part = named.subarray(at, at + 255)
      parts.push(Buffer.of(part.length), part)
    }
    const labeled = Buffer.concat([gif.subarray(0, -1), ...parts, Buffer.of(0, 0x3b)])
    expect(
      (await convert(labeled, { format: 'png' }, { describe: true })).source?.metadata,
    ).toEqual(['icc'])
    expect(await converts(gif, labeled)).toBe(false)
  })

  it.each([
    [12, 13],
    [1, 6],
    [9, 1],
  ])('match the pixels of an AVIF with the color numbers %i and %i', async (primaries, curve) => {
    const file = Buffer.from(await (await Image.open(rgb)).avif().toUint8Array())
    const labeled = Buffer.from(file)
    labeled.writeUInt32BE(primaries * 65536 + curve, file.indexOf('nclx') + 4)
    expect(await converts(file, labeled)).toBe(true)
  })

  it.each([
    ['srgb-8', false],
    ['gray-srgb-8', false],
    ['p3-8', true],
    ['gamma-8', true],
  ])('name the stated colors of %s.jxl', async (name, expected) => {
    const file = readFileSync(`tests/fixtures/jpegxl/m4-color/${name}.jxl`)
    const { changes } = await convert(file, { format: 'png' }, { describe: true })
    expect(changes.some((change) => change.code === 'COLOR_CONVERTED')).toBe(expected)
  })

  it('include a deep AVIF that becomes a 16-bit PNG', async () => {
    const file = readFileSync('benchmark/corpus/files/avif/filtered-lossy-10bpc-yuv444-96x64.avif')
    const at = file.indexOf('nclx') + 4
    const labeled = Buffer.from(file)
    labeled.writeUInt32BE(12 * 65536 + 13, at)
    const { bytes } = await convert(labeled, { format: 'png' })
    expect((await sharp(bytes).metadata()).depth).toBe('ushort')
    expect(await converts(file, labeled)).toBe(true)
  })
})
