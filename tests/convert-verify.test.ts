import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { beforeAll, expect, it, vi } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import type { ImageCodec } from '../src/codec.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { type ConversionCheck, convert, convertMany } from '../src/convert/node.ts'
import * as policies from '../src/convert/policy.ts'
import * as verifier from '../src/convert/verify.ts'

const picture = (width = 8) =>
  sharp({ create: { width, height: 4, channels: 3, background: 'red' } })
let png: Buffer
let movie: Buffer
beforeAll(async () => {
  png = await picture().png().toBuffer()
  const blue = await picture().negate().png().toBuffer()
  movie = await sharp([png, blue], { join: { animated: true } })
    .webp({ lossless: true, delay: [50, 70] })
    .toBuffer()
})

function replacement(bytes: Uint8Array): ImageCodec {
  return {
    ...pngCodec,
    async createEncoder(sink) {
      return {
        async write() {},
        async finish() {
          await sink.write(bytes)
        },
      }
    },
  }
}

const verify = { verify: true }
const recipe = { format: 'png' } as const

it('verifies a passthrough and each result of a shared decode', async () => {
  const kept = await convert(png, { accept: ['png'] }, verify)
  expect(kept.unchanged).toBe(true)
  const { small, large } = await convertMany(
    png,
    { small: { format: 'jpeg', width: 4 }, large: { format: 'webp' } },
    verify,
  )
  for (const file of [kept, small, large]) {
    expect(file.checks).toHaveLength(9)
    expect(file.checks).toContainEqual({
      name: 'decodes',
      ok: true,
      expected: file.height,
      actual: file.height,
    })
    expect((await sharp(file.bytes).metadata()).width).toBe(file.width)
  }
})

it.each(['webp', 'gif', 'png', 'avif'] as const)('reads both frames of %s', async (format) => {
  const result = await convert(movie, { format }, verify)
  expect(result.checks).toContainEqual({ name: 'decodes', ok: true, expected: 8, actual: 8 })
})

it.each(['npy', 'tiff', 'cog', 'ome-tiff', 'ome-zarr'] as const)(
  'reads the samples of %s',
  async (format) => {
    const result = await convert(png, { format }, verify)
    expect(result.checks?.map((c) => c.name)).toEqual([
      'bytes',
      'format',
      ...(['tiff', 'cog', 'ome-tiff'].includes(format) ? ['orientation'] : []),
      'size',
      'decodes',
    ])
  },
)

it('verifies a picture made by a chain', async () => {
  const result = await convert(openImage(png), recipe, verify)
  expect(result.checks).toHaveLength(9)
})

it('checks both limits on the chosen file', async () => {
  const result = await convert(
    png,
    { format: 'jpeg', maxBytes: 1500, maxBase64Bytes: 2000 },
    verify,
  )
  expect(result.checks).toContainEqual({
    name: 'bytes',
    ok: true,
    expected: { bytes: result.size, maxBytes: 1500, maxBase64Bytes: 2000 },
    actual: {
      bytes: result.bytes.length,
      base64Bytes: Buffer.from(result.bytes).toString('base64').length,
    },
  })
})

const wrong: readonly [ConversionCheck['name'], () => Promise<Uint8Array>][] = [
  ['format', () => picture().jpeg().toBuffer()],
  ['size', () => picture(9).png().toBuffer()],
  ['orientation', () => picture().withMetadata({ orientation: 6 }).png().toBuffer()],
  ['frames', async () => (await convert(movie, recipe)).bytes],
  ['alpha', () => picture().ensureAlpha(0.5).png().toBuffer()],
  [
    'metadata',
    () =>
      picture()
        .withExif({ IFD0: { Artist: 'test' } })
        .png()
        .toBuffer(),
  ],
  ['metadata', async () => Buffer.concat([png, Buffer.from('tail')])],
  ['color', () => picture().withIccProfile('p3').png().toBuffer()],
  ['decodes', async () => png.subarray(0, png.length - 17)],
]
it.each(wrong)('rejects the wrong %s from a replacement encoder', async (check, make) => {
  const codecs = [replacement(await make())]
  await expect(convert(png, recipe, { ...verify, codecs })).rejects.toMatchObject({
    code: 'VERIFICATION_FAILED',
    details: { check, expected: expect.anything(), actual: expect.anything() },
  })
})

it.each([
  ['jpeg', jpegCodec],
  ['webp', webpCodec],
  ['png', pngCodec],
  ['avif', avifCodec],
  ['gif', gifCodec],
] as const)('rejects a second %s file behind the first one', async (format, base) => {
  const { bytes } = await convert(png, { format })
  const { createEncoder } = replacement(Buffer.concat([bytes, bytes]))
  if (!createEncoder) throw Error('No encoder')
  const codec: ImageCodec = { ...base, createEncoder }
  await expect(convert(png, { format }, { ...verify, codecs: [codec] })).rejects.toMatchObject({
    code: 'VERIFICATION_FAILED',
    details: { check: 'metadata' },
  })
})

it('rejects bytes above either limit even if a trial reported success', async () => {
  // The trial sink normally discards oversize files before verification.
  const capture = vi.spyOn(verifier, 'verifyOutput')
  try {
    await convert(png, recipe, { ...verify, codecs: [replacement(png)] })
    const call = capture.mock.calls[0]
    if (!call) throw Error('No photo')
    const [input, result, written] = call
    if (!('plan' in input)) throw Error('No plan')
    for (const limit of [
      { maxBytes: png.length - 1 },
      { maxBase64Bytes: png.toString('base64').length - 1 },
    ]) {
      const plan = { ...input.plan, recipe: { ...recipe, ...limit } }
      await expect(
        verifier.verifyOutput({ ...input, plan }, result, written),
      ).rejects.toMatchObject({
        code: 'VERIFICATION_FAILED',
        details: { check: 'bytes' },
      })
    }
  } finally {
    capture.mockRestore()
  }
})

it('decodes the last frame even when the APNG headers and checksums are valid', async () => {
  const bytes = Buffer.from((await convert(movie, recipe)).bytes)
  const start = bytes.lastIndexOf('fdAT')
  expect(start).toBeGreaterThan(0)
  const end = start + 4 + bytes.readUInt32BE(start - 4)
  bytes[start + 8] = 0
  bytes.writeUInt32BE(crc32(bytes.subarray(start, end)), end)
  const codec: ImageCodec = {
    ...pngCodec,
    async createAnimationEncoder(sink) {
      return {
        async frame() {
          return { async write() {}, async finish() {} }
        },
        async finish() {
          await sink.write(bytes)
        },
      }
    },
  }
  await expect(convert(movie, recipe, { ...verify, codecs: [codec] })).rejects.toMatchObject({
    code: 'VERIFICATION_FAILED',
    details: { check: 'decodes' },
  })
})

it('checks the written policy even if the encoder ignores it', async () => {
  const policy = vi.spyOn(policies, 'preparePolicy').mockResolvedValue(undefined)
  try {
    const profile = await picture().withIccProfile('p3').png().toBuffer()
    const file = await convert(
      profile,
      { ...recipe, color: 'keep' },
      { ...verify, codecs: [replacement(profile)] },
    )
    expect(file.checks).toContainEqual({
      name: 'color',
      expected: 'keep',
      actual: 'keep',
      ok: true,
    })
    await expect(
      convert(profile, { ...recipe, color: 'keep' }, { ...verify, codecs: [replacement(png)] }),
    ).rejects.toMatchObject({
      code: 'VERIFICATION_FAILED',
      details: { check: 'color' },
    })
    const privateTags = await picture()
      .withExif({ IFD0: { Software: 'editor' } })
      .png()
      .toBuffer()
    for (const metadata of ['basic', 'none'] as const)
      await expect(
        convert(png, { ...recipe, metadata }, { ...verify, codecs: [replacement(privateTags)] }),
      ).rejects.toMatchObject({
        code: 'VERIFICATION_FAILED',
        details: { check: 'metadata' },
      })
  } finally {
    policy.mockRestore()
  }
})
