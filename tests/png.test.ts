import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { deflateSync, gunzipSync, inflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { crc32 } from '../src/codecs/crc32.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { paeth } from '../src/codecs/png-common.ts'
import { createPngDecoder } from '../src/codecs/png-decode.ts'
import { getPaethOffsets, paethByte } from '../src/codecs/png-paeth.ts'
import * as portable from '../src/convert/index.ts'
import { convert, explainConvert } from '../src/convert/node.ts'
import { explainImage } from '../src/explain.ts'
import { inspectionLimits } from '../src/inspect/limits.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { inflatePng, nodeRuntime } from '../src/node-runtime.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { pngWorkingMemory } from '../src/png-working-memory.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource, sourceSessionEnd, sourceSessionStart } from '../src/source.ts'
import { explainVariants, variants } from '../src/variants.ts'
import { paletteRows } from './helpers/indexed-png.ts'
import { HostileSource } from './hostile-source.ts'
import {
  adobeRgbProfile,
  constantGrayCmykProfile,
  displayP3RgbProfile,
  grayGammaProfile,
} from './icc-fixtures.ts'
import { createTestImageLibrary, Image } from './image-library.ts'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })))
})

const rgbaPng = (width: number, height: number): Buffer => {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      image.data[offset] = x * 17 + y
      image.data[offset + 1] = y * 29 + x
      image.data[offset + 2] = x * 11 + y * 7
      image.data[offset + 3] = (x + y) % 3 === 0 ? 80 : 255
    }
  }
  return PNG.sync.write(image, { colorType: 6, inputColorType: 6, bitDepth: 8 })
}

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const encodedType = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.byteLength)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(encodedType, data))
  return Buffer.concat([length, encodedType, data, checksum])
}

const specializedPng = (
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  scanlines: Uint8Array,
  palette?: Uint8Array,
  chunksBeforePalette: readonly Buffer[] = [],
): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = bitDepth
  header[9] = colorType
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    ...chunksBeforePalette,
    ...(palette ? [pngChunk('PLTE', palette)] : []),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', new Uint8Array()),
  ])
}

const uncompressedPngScanlines = (png: Uint8Array): Uint8Array => {
  const idat: Uint8Array[] = []
  let offset = 8
  while (offset < png.byteLength) {
    const view = new DataView(png.buffer, png.byteOffset + offset, 4)
    const length = view.getUint32(0, false)
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8))
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length))
    offset += length + 12
  }
  return inflateSync(Buffer.concat(idat))
}

const unfilteredSinglePngRow = (png: Uint8Array, bytesPerPixel: number): Uint8Array => {
  const filtered = uncompressedPngScanlines(png)
  const filter = filtered[0] ?? 0
  const output = new Uint8Array(filtered.byteLength - 1)
  for (let index = 0; index < output.byteLength; index += 1) {
    const left = index >= bytesPerPixel ? (output[index - bytesPerPixel] ?? 0) : 0
    const encoded = filtered[index + 1] ?? 0
    output[index] = (encoded + (filter === 1 ? left : 0)) & 0xff
  }
  expect([0, 1]).toContain(filter)
  return output
}

const pngGamma = (value: number): Buffer => {
  const gamma = Buffer.alloc(4)
  gamma.writeUInt32BE(value)
  return gamma
}

const srgbChromaticities = (): Buffer => {
  const chromaticities = Buffer.alloc(32)
  const values = [31_270, 32_900, 64_000, 33_000, 30_000, 60_000, 15_000, 6_000]
  for (let index = 0; index < values.length; index += 1) {
    chromaticities.writeUInt32BE(values[index] ?? 0, index * 4)
  }
  return chromaticities
}

const displayP3IccChunk = (): Buffer =>
  Buffer.concat([
    Buffer.from('Display P3\0', 'latin1'),
    Buffer.from([0]),
    deflateSync(displayP3RgbProfile()),
  ])

describe('PNG pixel pipeline', () => {
  it('rejects a display window on RGB in both planning and rendering', async () => {
    const input = specializedPng(1, 1, 8, 2, Uint8Array.of(0, 128, 128, 128))
    const result = (await Image.open(input)).window({ center: 128, width: 32 }).webp()
    await expect(explainImage(result)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(result.toBuffer()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it.each([8, 16])('windows %i-bit gray samples before output color conversion', async (depth) => {
    const row = new Uint8Array(1 + depth / 8).fill(128, 1)
    const window = depth === 8 ? { center: 128, width: 32 } : { center: 32896, width: 8192 }
    for (const signal of [
      pngChunk('cICP', Uint8Array.of(1, 8, 0, 1)),
      pngChunk('gAMA', pngGamma(100_000)),
      pngChunk(
        'iCCP',
        Buffer.concat([Buffer.from('Gray\0\0'), deflateSync(grayGammaProfile('XYZ ', 1))]),
      ),
      pngChunk('sRGB', Uint8Array.of(0)),
    ]) {
      const image = await Image.open(specializedPng(1, 1, depth, 0, row, undefined, [signal]))
      const result = image.window(window)
      const plan = await explainImage(result.webp())
      expect(plan.precision.outputColorSemantics).toBeUndefined()
      const { data } = await result.toRaw({ format: 'rgba8' })
      expect([127, 128]).toContain(data[0])
      for (const bytes of [
        await result.png().toBuffer(),
        await result.webp({ lossless: true }).toBuffer(),
        await result.jpeg({ quality: 100 }).toBuffer(),
        await result.avif({ lossless: 'rgb' }).toBuffer(),
        await result.gif().toBuffer(),
      ]) {
        const decoded = await (await Image.open(bytes)).toRaw({ format: 'rgba8' })
        expect([...decoded.data]).toEqual([...data])
      }
    }
  })

  it.each([8, 16])('matches %i-bit PNG overlay colors to the canvas', async (depth) => {
    const black = await Image.open(specializedPng(1, 1, 8, 2, Uint8Array.of(0, 0, 0, 0)))
    const linear = pngChunk('cICP', Uint8Array.of(1, 8, 0, 1))
    const row = new Uint8Array(1 + (3 * depth) / 8).fill(128, 1)
    const overlay = specializedPng(1, 1, depth, 2, row, undefined, [linear])
    const result = black.composite(overlay)
    const webp = await result.webp({ lossless: true }).toBuffer()
    expect([...(await (await Image.open(webp)).toRaw({ format: 'rgba8' })).data]).toEqual([
      188, 188, 188, 255,
    ])
    expect([...PNG.sync.read(await result.png().toBuffer()).data]).toEqual([188, 188, 188, 255])

    const native = await Image.open(
      specializedPng(1, 1, 8, 2, Uint8Array.of(0, 0, 0, 0), undefined, [linear]),
    )
    const kept = await native.composite(overlay).png().toBuffer()
    expect(kept.includes(linear)).toBe(true)
    expect([...PNG.sync.read(kept).data]).toEqual([128, 128, 128, 255])
    expect(await native.composite(overlay).webp({ lossless: true }).toBuffer()).toEqual(webp)
  })

  it.each([
    ['gamma', pngChunk('gAMA', pngGamma(100_000)), [128, 128, 128], [188, 188, 188]],
    ['linear', pngChunk('cICP', Uint8Array.of(1, 8, 0, 1)), [128, 128, 128], [188, 188, 188]],
    ['Display P3', pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)), [180, 100, 40], [193, 95, 14]],
  ] as const)(
    'renders %s PNG thumbnails in sRGB at both input depths',
    async (color, signal, rgb, expected) => {
      for (const depth of [8, 16]) {
        const pixel = depth === 8 ? rgb : rgb.flatMap((value) => [value, value])
        const row = Uint8Array.of(0, ...pixel, ...pixel)
        const input = specializedPng(2, 1, depth, 2, row, undefined, [signal])
        const image = await Image.open(input)
        const resized = image.resize({ width: 1 })
        const requests = {
          still: { format: 'png', width: 1 },
          thumbnail: { format: 'webp', width: 1, options: { lossless: true } },
        } as const
        const plan = await explainVariants(image, requests)
        expect(plan.map((pass) => pass.reason)).toEqual(
          depth === 16 || color === 'linear' ? ['initial', 'color'] : ['initial'],
        )
        const outputs = await variants(image, requests)
        expect(outputs.still).toEqual(await resized.png().toBuffer())
        if (depth === 16) expect(outputs.still.includes(signal)).toBe(true)
        const webp = await resized.webp({ lossless: true }).toBuffer()
        expect(outputs.thumbnail).toEqual(webp)
        const background = await Image.open(
          specializedPng(2, 1, 8, 2, new Uint8Array(7), undefined, [
            pngChunk('sRGB', Uint8Array.of(0)),
          ]),
        )
        const overlay = await background.composite(input).toRaw({ format: 'rgba8' })
        for (const [i, value] of expected.entries())
          expect(Math.abs(Number(overlay.data[i]) - value)).toBeLessThanOrEqual(1)
        for (const bytes of [
          webp,
          await resized.jpeg({ quality: 100 }).toBuffer(),
          await resized.avif({ lossless: 'rgb' }).toBuffer(),
          await resized.gif().toBuffer(),
        ]) {
          const { data } = await (await Image.open(bytes)).toRaw({ format: 'rgba8' })
          for (const [i, value] of expected.entries())
            expect(Math.abs(Number(data[i]) - value)).toBeLessThanOrEqual(1)
        }
      }
    },
  )

  it('converts gray and RGBA linear samples without applying the curve to alpha', async () => {
    const signal = pngChunk('cICP', Uint8Array.of(1, 8, 0, 1))
    for (const depth of [8, 16]) {
      for (const [colorType, channels] of [
        [0, 1],
        [4, 2],
        [6, 4],
      ] as const) {
        const samples = new Uint8Array(1 + (channels * depth) / 8).fill(128, 1)
        const input = specializedPng(1, 1, depth, colorType, samples, undefined, [signal])
        const output = await (await Image.open(input)).webp({ lossless: true }).toBuffer()
        const { data } = await (await Image.open(output)).toRaw({ format: 'rgba8' })
        expect([...data]).toEqual([188, 188, 188, colorType === 0 ? 255 : 128])
      }
    }
  })

  it('retains the primary cICP signal alongside a fallback ICC profile', async () => {
    for (const [primaries, transfer] of [
      [1, 13],
      [1, 8],
      [12, 13],
    ] as const) {
      const signal = pngChunk('cICP', Uint8Array.of(primaries, transfer, 0, 1))
      const input = specializedPng(1, 1, 8, 2, Uint8Array.of(0, 180, 100, 40), undefined, [
        signal,
        pngChunk('iCCP', displayP3IccChunk()),
      ])
      const image = await Image.open(input)
      const output = await image.keepIcc().png().toBuffer()
      expect(output.includes(signal)).toBe(true)
      expect(output.includes('iCCP')).toBe(true)
      expect(output.includes('sRGB')).toBe(false)
      const metadata = await pngCodec.preservedMetadata?.(
        new MemorySource(output),
        defaultImageLimits,
      )
      expect(metadata?.icc).toEqual(displayP3RgbProfile())
      expect(await (await Image.open(output)).toRaw()).toEqual(await image.toRaw())
      await expect(image.keepIcc().webp().toBuffer()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })

  it('keeps APNG color signals when selecting frames and rewriting the timeline', async () => {
    const file = await readFile(new URL('./fixtures/apng/valid/2frame_simple.png', import.meta.url))
    for (const signal of [
      pngChunk('cHRM', srgbChromaticities()),
      pngChunk('cICP', Uint8Array.of(1, 8, 0, 1)),
    ]) {
      const input = Buffer.concat([file.subarray(0, 33), signal, file.subarray(33)])
      for (const options of [
        { frame: 0 },
        { frame: 1 },
        { animated: true },
        { animated: true, delayMs: 200 },
      ]) {
        const image = await Image.open(input, options)
        const bytes = await image.resize({ width: 8 }).png().toBuffer()
        expect(bytes.includes(signal)).toBe(true)
        expect(bytes.indexOf(signal)).toBeLessThan(bytes.indexOf('IDAT'))
        expect((await (await Image.open(bytes)).metadata()).frames).toBe(options.animated ? 2 : 1)
      }
      const animation = await Image.open(input, { animated: true })
      const indexed = await animation.png({ quantize: { colors: 8 } }).toBuffer()
      expect(indexed.includes(signal)).toBe(true)
      expect(indexed.indexOf(signal)).toBeLessThan(indexed.indexOf('PLTE'))
    }
  })

  it('ignores truncated and out-of-range PNG EXIF orientation tags', async () => {
    const invalid = Buffer.from('4d4d002a00000008000101120003000000010009000000000000', 'hex')
    for (const exif of [invalid, invalid.subarray(0, 18)]) {
      const input = specializedPng(2, 1, 8, 0, Uint8Array.of(0, 10, 20), undefined, [
        pngChunk('eXIf', exif),
      ])
      const image = await Image.open(input)
      expect((await image.metadata()).orientation).toBeUndefined()
      expect([...(await image.autoOrient().toRaw()).data]).toEqual([10, 20])
    }
  })

  it('converts an opaque GRAY iCCP profile with independently checked samples', async () => {
    const profile = await readFile(new URL('./fixtures/jpegxl/m8-native/gray.icc', import.meta.url))
    const reference = gunzipSync(
      await readFile(
        new URL('./fixtures/jpegxl/profile-pipeline/gray8-alpha8.bin.gz', import.meta.url),
      ),
    )
    const input = specializedPng(4, 1, 8, 0, Uint8Array.of(0, 0, 64, 128, 255), undefined, [
      pngChunk(
        'iCCP',
        Buffer.concat([Buffer.from('Gray\0', 'latin1'), Buffer.from([0]), deflateSync(profile)]),
      ),
    ])
    const output = await (await Image.open(input)).png().toBuffer()
    const gray = unfilteredSinglePngRow(output, 1)
    expect(Array.from(gray)).toEqual([reference[0], reference[4], reference[8], reference[12]])

    // Gray with alpha decodes to RGBA and converts each equal color sample by the same curve.
    const withAlpha = specializedPng(
      4,
      1,
      8,
      4,
      Uint8Array.of(0, 0, 255, 64, 200, 128, 100, 255, 10),
      undefined,
      [
        pngChunk(
          'iCCP',
          Buffer.concat([Buffer.from('Gray\0', 'latin1'), Buffer.from([0]), deflateSync(profile)]),
        ),
      ],
    )
    const rgba = unfilteredSinglePngRow(await (await Image.open(withAlpha)).png().toBuffer(), 4)
    for (let pixel = 0; pixel < 4; pixel += 1) {
      for (let channel = 0; channel < 3; channel += 1)
        expect(
          Math.abs((rgba[pixel * 4 + channel] ?? 0) - (reference[pixel * 4] ?? 0)),
        ).toBeLessThanOrEqual(1)
      expect(rgba[pixel * 4 + 3]).toBe([255, 200, 100, 10][pixel])
    }
  })

  it('ignores an iCCP profile that does not fit the color type', async () => {
    const iccp = (profile: Uint8Array) =>
      pngChunk('iCCP', Buffer.concat([Buffer.from('p\0\0', 'latin1'), deflateSync(profile)]))
    const read = async (
      depth: number,
      colorType: number,
      pixels: readonly number[],
      profile: Uint8Array,
      extra: readonly Buffer[] = [],
      palette?: Uint8Array,
    ) => {
      const input = specializedPng(1, 1, depth, colorType, Uint8Array.of(0, ...pixels), palette, [
        iccp(profile),
        ...extra,
      ])
      const image = await Image.open(input)
      const kept = await image.keepIcc().png().toBuffer()
      expect(kept.includes('iCCP')).toBe(false)
      return [...(await image.toRaw()).data]
    }
    // Firefox and WebKit show these values too. libpng also drops such profiles.
    const rgb = adobeRgbProfile()
    expect(await read(8, 0, [64], rgb)).toEqual([64])
    expect(await read(16, 0, [64, 3], rgb)).toEqual([64 * 256 + 3])
    expect(await read(8, 4, [64, 200], rgb)).toEqual([64, 64, 64, 200])
    expect(await read(16, 4, [64, 3, 200, 0], rgb)).toEqual([16_387, 16_387, 16_387, 51_200])
    expect(await read(8, 0, [64], rgb, [pngChunk('tRNS', Uint8Array.of(0, 9))])).toEqual([
      64, 64, 64, 255,
    ])
    const gray = grayGammaProfile('XYZ ', 1)
    expect(await read(8, 2, [200, 50, 50], gray)).toEqual([200, 50, 50])
    expect(await read(8, 3, [0], gray, [], Uint8Array.of(200, 50, 50))).toEqual([200, 50, 50])
    expect(await read(8, 2, [200, 50, 50], constantGrayCmykProfile())).toEqual([200, 50, 50])
    // The next color chunk applies instead.
    const gamma = [pngChunk('gAMA', pngGamma(100_000))]
    expect(await read(8, 0, [64], rgb, gamma)).toEqual([137])
  })

  it('ignores a gAMA value of 0 like Chrome, Firefox, WebKit and libpng', async () => {
    const zero = pngChunk('gAMA', pngGamma(0))
    const palette = Uint8Array.of(200, 50, 50)
    for (const [depth, type, pixel, table] of [
      [8, 2, [200, 50, 90], undefined],
      [16, 0, [64, 3], undefined],
      [8, 3, [0], palette],
    ] as const) {
      const row = Uint8Array.of(0, ...pixel)
      const plain = await Image.open(specializedPng(1, 1, depth, type, row, table))
      const image = await Image.open(specializedPng(1, 1, depth, type, row, table, [zero]))
      expect(await image.metadata()).toEqual(await plain.metadata())
      expect((await image.toRaw()).data).toEqual((await plain.toRaw()).data)
      expect(await image.png().toBuffer()).toEqual(await plain.png().toBuffer())
    }
  })

  it('reads a Lab connection-space GRAY curve as L* rather than linear Y', async () => {
    const iccp = (profile: Uint8Array): Buffer =>
      pngChunk(
        'iCCP',
        Buffer.concat([Buffer.from('Gray\0', 'latin1'), Buffer.from([0]), deflateSync(profile)]),
      )
    // LittleCMS 2.17 maps sample 128 through a gamma 1.0 kTRC to sRGB 119 with a Lab PCS
    // (L* 50.2 is Y 0.186) and to 188 with an XYZ PCS (Y 0.502).
    for (const [pcs, expected] of [
      ['Lab ', 119],
      ['XYZ ', 188],
    ] as const) {
      const profile = grayGammaProfile(pcs, 1)
      const opaque = specializedPng(1, 1, 8, 0, Uint8Array.of(0, 128), undefined, [iccp(profile)])
      expect(
        Array.from(unfilteredSinglePngRow(await (await Image.open(opaque)).png().toBuffer(), 1)),
      ).toEqual([expected])
      const withAlpha = specializedPng(1, 1, 8, 4, Uint8Array.of(0, 128, 255), undefined, [
        iccp(profile),
      ])
      expect(
        Array.from(unfilteredSinglePngRow(await (await Image.open(withAlpha)).png().toBuffer(), 4)),
      ).toEqual([expected, expected, expected, 255])
      const deep = specializedPng(1, 1, 16, 0, Uint8Array.of(0, 128, 128), undefined, [
        iccp(profile),
      ])
      const deepPam = await (await Image.open(deep)).pam().toUint8Array()
      const sample = new DataView(deepPam.buffer, deepPam.byteOffset).getUint16(
        deepPam.byteLength - 2,
        false,
      )
      expect(Math.abs(sample / 257 - expected)).toBeLessThan(0.6)
    }
  })

  it('converts a Display-P3 iCCP profile to sRGB without changing alpha', async () => {
    const profileData = Buffer.concat([
      Buffer.from('Display P3\0', 'latin1'),
      Buffer.from([0]),
      deflateSync(displayP3RgbProfile()),
    ])
    const input = specializedPng(
      2,
      1,
      8,
      6,
      Uint8Array.of(0, 180, 100, 40, 77, 90, 110, 130, 201),
      undefined,
      [pngChunk('iCCP', profileData)],
    )
    const decoded = PNG.sync.read(await (await Image.open(input)).png().toBuffer())

    expect(Array.from(decoded.data)).toEqual([193, 95, 14, 77, 85, 111, 132, 201])
  })

  it('converts 16-bit profile pixels to sRGB unless keepIcc() keeps the profile', async () => {
    const profileData = Buffer.concat([
      Buffer.from('Display P3\0', 'latin1'),
      Buffer.from([0]),
      deflateSync(displayP3RgbProfile()),
    ])
    const profiled = specializedPng(
      1,
      1,
      16,
      2,
      Uint8Array.of(0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc),
      undefined,
      [pngChunk('iCCP', profileData)],
    )
    const converted = Buffer.from(await (await Image.open(profiled)).png().toBuffer())
    expect(converted[24]).toBe(16)
    expect(converted.includes(Buffer.from('iCCP'))).toBe(false)
    expect(converted.includes(Buffer.from('sRGB'))).toBe(true)
    // The established 8-bit conversion of the same high bytes agrees within one step.
    const eightBit = specializedPng(1, 1, 8, 2, Uint8Array.of(0, 0x12, 0x56, 0x9a), undefined, [
      pngChunk('iCCP', profileData),
    ])
    const reference = unfilteredSinglePngRow(
      Buffer.from(await (await Image.open(eightBit)).png().toBuffer()),
      3,
    )
    const deep = unfilteredSinglePngRow(converted, 6)
    for (let channel = 0; channel < 3; channel += 1)
      expect(Math.abs((deep[channel * 2] ?? 0) - (reference[channel] ?? 0))).toBeLessThanOrEqual(1)
    const preserved = await (await Image.open(profiled)).keepIcc().png().toBuffer()
    expect(Buffer.from(preserved).includes(Buffer.from('iCCP'))).toBe(true)
    expect(unfilteredSinglePngRow(Buffer.from(preserved), 6)).toEqual(
      Uint8Array.of(0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc),
    )

    const gamma = Buffer.alloc(4)
    gamma.writeUInt32BE(100_000)
    const signaled = specializedPng(1, 1, 16, 0, Uint8Array.of(0, 0x80, 0), undefined, [
      pngChunk('gAMA', gamma),
    ])
    const preservedGamma = Buffer.from(await (await Image.open(signaled)).png().toBuffer())
    expect(preservedGamma[24]).toBe(16)
    expect(uncompressedPngScanlines(preservedGamma)).toEqual(Buffer.from([0, 0x80, 0]))
    const gammaOffset = preservedGamma.indexOf(Buffer.from('gAMA'))
    const idatOffset = preservedGamma.indexOf(Buffer.from('IDAT'))
    expect(gammaOffset).toBeGreaterThan(0)
    expect(gammaOffset).toBeLessThan(idatOffset)
    expect(preservedGamma.readUInt32BE(gammaOffset + 4)).toBe(100_000)
    expect(
      crc32(
        preservedGamma.subarray(gammaOffset, gammaOffset + 4),
        preservedGamma.subarray(gammaOffset + 4, gammaOffset + 8),
      ),
    ).toBe(preservedGamma.readUInt32BE(gammaOffset + 8))
  })

  it('keeps standalone cHRM coordinates without assuming a transfer curve or an ICC profile', async () => {
    const coordinates = srgbChromaticities()
    coordinates.writeUInt32BE(63_512, 8)
    const chunk = pngChunk('cHRM', coordinates)
    const samples = Uint8Array.of(0, 180, 100, 40, 123, 180, 100, 40, 123)
    const input = specializedPng(2, 1, 8, 6, samples, undefined, [chunk])
    const image = await Image.open(input)
    const raw = await image.toRaw({ format: 'rgba8' })
    expect(raw.colorSemantics).toMatchObject({
      provenance: 'container-signaled',
      transfer: { kind: 'unspecified' },
      chromaticities: {
        whitePoint: { x: 0.3127, y: 0.329 },
        primaries: [
          { x: 0.63512, y: 0.33 },
          { x: 0.3, y: 0.6 },
          { x: 0.15, y: 0.06 },
        ],
      },
    })
    const output = await image.resize({ width: 1 }).png().toBuffer()
    expect(output.includes(chunk)).toBe(true)
    for (const type of ['iCCP', 'sRGB', 'gAMA', 'cICP']) expect(output.includes(type)).toBe(false)
    expect(Array.from(PNG.sync.read(output).data)).toEqual([180, 100, 40, 123])
  })

  it('retains standalone cHRM and exact 16-bit samples for gray and RGB', async () => {
    const chunk = pngChunk('cHRM', srgbChromaticities())
    for (const colorType of [0, 2]) {
      const samples = Uint8Array.of(0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc).subarray(
        0,
        colorType === 0 ? 3 : 7,
      )
      const input = specializedPng(1, 1, 16, colorType, samples, undefined, [chunk])
      const output = await (await Image.open(input)).png().toBuffer()
      expect(output.includes(chunk)).toBe(true)
      expect(unfilteredSinglePngRow(output, samples.length - 1)).toEqual(samples.subarray(1))
    }
  })

  it('rejects incomplete or inexact cHRM and missing ICC profiles', async () => {
    const common = {
      family: 'rgb',
      matrix: 'identity',
      range: 'full',
      alpha: 'none',
      provenance: 'container-signaled',
      primaries: 'unspecified',
      transfer: { kind: 'unspecified' },
    } as const
    const whitePoint = { x: 0.3127, y: 0.329 }
    for (const colorSemantics of [
      { ...common, chromaticities: { whitePoint } },
      {
        ...common,
        chromaticities: {
          whitePoint,
          primaries: [
            { x: 0.640001, y: 0.33 },
            { x: 0.3, y: 0.6 },
            { x: 0.15, y: 0.06 },
          ] as const,
        },
      },
      {
        ...common,
        provenance: 'icc',
        primaries: 'source-profile',
        transfer: { kind: 'source-profile' },
      },
    ] as const) {
      await expect(
        pngCodec.createEncoder?.(new Uint8ArraySink(), {
          width: 1,
          height: 1,
          pixelFormat: 'rgb8',
          options: {},
          runtime: nodeRuntime,
          colorSemantics,
        }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('applies PNG gAMA and cHRM only when no higher-precedence sRGB chunk exists', async () => {
    const gamma = Buffer.alloc(4)
    gamma.writeUInt32BE(100_000)
    const gammaInput = specializedPng(1, 1, 8, 6, Uint8Array.of(0, 128, 128, 128, 91), undefined, [
      pngChunk('gAMA', gamma),
    ])
    const gammaDecoded = PNG.sync.read(await (await Image.open(gammaInput)).png().toBuffer())
    expect(Array.from(gammaDecoded.data)).toEqual([188, 188, 188, 91])
    const grayInput = specializedPng(1, 1, 8, 0, Uint8Array.of(0, 128), undefined, [
      pngChunk('gAMA', gamma),
    ])
    const grayDecoded = PNG.sync.read(await (await Image.open(grayInput)).png().toBuffer())
    expect(Array.from(grayDecoded.data)).toEqual([188, 188, 188, 255])

    const chromaticities = Buffer.alloc(32)
    const values = [31_270, 32_900, 68_000, 32_000, 26_500, 69_000, 15_000, 6_000]
    for (let index = 0; index < values.length; index += 1) {
      chromaticities.writeUInt32BE(values[index] ?? 0, index * 4)
    }
    const p3Input = specializedPng(1, 1, 8, 6, Uint8Array.of(0, 180, 100, 40, 123), undefined, [
      pngChunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
      pngChunk('cHRM', chromaticities),
    ])
    const stored = await (await Image.open(p3Input, { colorOutput: 'preserve' })).toRaw()
    expect([...stored.data]).toEqual([180, 100, 40, 123])
    expect(stored.colorSemantics).toMatchObject({
      primaries: 'unspecified',
      chromaticities: { whitePoint: { x: 0.3127, y: 0.329 } },
      provenance: 'container-signaled',
    })
    const p3Decoded = PNG.sync.read(await (await Image.open(p3Input)).png().toBuffer())
    expect(Array.from(p3Decoded.data.subarray(0, 3))).not.toEqual([180, 100, 40])
    expect(p3Decoded.data[3]).toBe(123)

    const srgbInput = specializedPng(1, 1, 8, 6, Uint8Array.of(0, 128, 128, 128, 91), undefined, [
      pngChunk('gAMA', gamma),
      pngChunk('sRGB', Uint8Array.of(0)),
    ])
    const srgbDecoded = PNG.sync.read(await (await Image.open(srgbInput)).png().toBuffer())
    expect(Array.from(srgbDecoded.data)).toEqual([128, 128, 128, 91])
  })

  it.each([
    ['8-bit gray', 8, 0],
    ['16-bit gray', 16, 0],
    ['8-bit palette', 8, 3],
    ['8-bit RGB', 8, 2],
    ['16-bit RGB', 16, 2],
    ['8-bit gray with alpha', 8, 4],
    ['16-bit RGBA', 16, 6],
  ] as const)(
    'gives %s samples the gAMA colors that browsers show',
    async (_name, depth, colorType) => {
      const levels = [0, 16, 64, 128, 200, 255]
      const color = colorType === 0 || colorType === 4 ? 1 : 3
      const alpha = colorType === 4 || colorType === 6
      const pixels = levels.flatMap((level, index) =>
        colorType === 3 ? [index] : [...new Array(color).fill(level), ...(alpha ? [255] : [])],
      )
      const row = Uint8Array.from([
        0,
        ...(depth === 16 ? pixels.flatMap((value) => [value, value]) : pixels),
      ])
      const palette = Uint8Array.from(levels.flatMap((level) => [level, level, level]))
      const read = async (gamma: number, colorOutput?: 'preserve') => {
        const input = specializedPng(
          6,
          1,
          depth,
          colorType,
          row,
          colorType === 3 ? palette : undefined,
          [pngChunk('gAMA', pngGamma(gamma))],
        )
        const raw = await (await Image.open(input, colorOutput && { colorOutput })).toRaw()
        const channels = raw.data.length / levels.length
        const divisor = depth === 16 ? 257 : 1
        const samples = levels.map((_, x) => Math.round((raw.data[x * channels] ?? -1) / divisor))
        return { samples, transfer: raw.colorSemantics?.transfer.kind }
      }
      // Read back from a canvas in Chrome 159. A gAMA value near 1/2.2 means sRGB.
      expect(await read(100_000)).toEqual({
        samples: [0, 71, 137, 188, 229, 255],
        transfer: 'srgb',
      })
      expect(await read(48_000)).toEqual({ samples: [0, 10, 67, 134, 204, 255], transfer: 'srgb' })
      for (const gamma of [43_300, 45_455, 47_000])
        expect(await read(gamma)).toEqual({ samples: levels, transfer: 'srgb' })
      expect(await read(100_000, 'preserve')).toEqual({ samples: levels, transfer: 'gamma' })
    },
  )

  it('allows rounding in cHRM and ignores coordinates that describe no color space', async () => {
    const gamma = pngChunk('gAMA', pngGamma(100_000))
    const open = (points: readonly number[], signal: readonly Buffer[] = [gamma]) => {
      const data = Buffer.alloc(32)
      points.forEach((value, index) => {
        data.writeUInt32BE(value, index * 4)
      })
      const row = Uint8Array.of(0, 200, 50, 50)
      return Image.open(
        specializedPng(1, 1, 8, 2, row, undefined, [...signal, pngChunk('cHRM', data)]),
      )
    }
    const read = async (points: readonly number[], signal?: readonly Buffer[]) => [
      ...(await (await open(points, signal)).toRaw()).data,
    ]
    // A red point rounded to x + y = 1.00001. Chrome 159 shows these values.
    const rounded = [31_270, 32_900, 64_000, 36_001, 30_000, 60_000, 15_000, 6_000]
    expect(await read(rounded)).toEqual([229, 128, 118])
    const written = await (await open(rounded, [])).png().toBuffer()
    expect(await read(rounded, [])).toEqual([200, 50, 50])
    expect(written.includes('cHRM')).toBe(true)

    for (const points of [
      [0, 0, 0, 0, 0, 0, 0, 0],
      [31_270, 32_900, 90_000, 33_000, 30_000, 60_000, 15_000, 6_000],
      [31_270, 32_900, 64_000, 0, 30_000, 60_000, 15_000, 6_000],
      [31_270, 32_900, 30_000, 60_000, 30_000, 60_000, 30_000, 60_000],
    ]) {
      expect(await read(points)).toEqual([229, 122, 122])
      const plain = await open(points, [])
      expect([...(await plain.toRaw()).data]).toEqual([200, 50, 50])
      expect((await plain.png().toBuffer()).includes('cHRM')).toBe(false)
    }
  })

  it('preserves standardized native 16-bit sRGB and Display P3 signaling', async () => {
    const samples = Uint8Array.of(0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc)
    const srgbInput = specializedPng(1, 1, 16, 2, samples, undefined, [
      pngChunk('sRGB', Uint8Array.of(2)),
    ])
    const srgbOutput = Buffer.from(await (await Image.open(srgbInput)).png().toBuffer())
    const srgbOffset = srgbOutput.indexOf(Buffer.from('sRGB'))
    expect(srgbOffset).toBeGreaterThan(0)
    expect(srgbOutput[srgbOffset + 4]).toBe(2)
    expect(unfilteredSinglePngRow(srgbOutput, 6)).toEqual(samples.subarray(1))

    const p3Input = specializedPng(1, 1, 16, 2, samples, undefined, [
      pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)),
    ])
    const p3Output = Buffer.from(await (await Image.open(p3Input)).png().toBuffer())
    const cicpOffset = p3Output.indexOf(Buffer.from('cICP'))
    expect(cicpOffset).toBeGreaterThan(0)
    expect(p3Output.subarray(cicpOffset + 4, cicpOffset + 8)).toEqual(Buffer.from([12, 13, 0, 1]))
    expect(unfilteredSinglePngRow(p3Output, 6)).toEqual(samples.subarray(1))
  })

  it('uses PNG color-chunk precedence for native 16-bit pixels', async () => {
    const samples = Uint8Array.of(0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc)
    const fallbackChunks = [
      pngChunk('gAMA', pngGamma(45_455)),
      pngChunk('cHRM', srgbChromaticities()),
    ]

    const srgbInput = specializedPng(1, 1, 16, 2, samples, undefined, [
      ...fallbackChunks,
      pngChunk('sRGB', Uint8Array.of(1)),
    ])
    const srgbOutput = Buffer.from(await (await Image.open(srgbInput)).png().toBuffer())
    const srgbOffset = srgbOutput.indexOf(Buffer.from('sRGB'))
    expect(srgbOffset).toBeGreaterThan(0)
    expect(srgbOutput[srgbOffset + 4]).toBe(1)
    expect(srgbOutput.includes(Buffer.from('gAMA'))).toBe(false)
    expect(srgbOutput.includes(Buffer.from('cHRM'))).toBe(false)
    expect(unfilteredSinglePngRow(srgbOutput, 6)).toEqual(samples.subarray(1))

    const cicpInput = specializedPng(1, 1, 16, 2, samples, undefined, [
      ...fallbackChunks,
      pngChunk('sRGB', Uint8Array.of(0)),
      pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)),
    ])
    const cicpOutput = Buffer.from(await (await Image.open(cicpInput)).png().toBuffer())
    const cicpOffset = cicpOutput.indexOf(Buffer.from('cICP'))
    expect(cicpOffset).toBeGreaterThan(0)
    expect(cicpOutput.subarray(cicpOffset + 4, cicpOffset + 8)).toEqual(Buffer.from([12, 13, 0, 1]))
    expect(cicpOutput.includes(Buffer.from('sRGB'))).toBe(false)
    expect(cicpOutput.includes(Buffer.from('cHRM'))).toBe(false)
    expect(unfilteredSinglePngRow(cicpOutput, 6)).toEqual(samples.subarray(1))

    const cicpWithIccInput = specializedPng(1, 1, 16, 2, samples, undefined, [
      pngChunk('iCCP', displayP3IccChunk()),
      pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)),
    ])
    const cicpWithIccOutput = Buffer.from(
      await (await Image.open(cicpWithIccInput)).png().toBuffer(),
    )
    expect(cicpWithIccOutput.includes(Buffer.from('cICP'))).toBe(true)
    expect(cicpWithIccOutput.includes(Buffer.from('iCCP'))).toBe(false)
    expect(unfilteredSinglePngRow(cicpWithIccOutput, 6)).toEqual(samples.subarray(1))

    // cHRM with gAMA converts 16-bit samples to sRGB, matching the 8-bit conversion.
    const chromaticInput = specializedPng(1, 1, 16, 2, samples, undefined, fallbackChunks)
    const chromaticOutput = Buffer.from(await (await Image.open(chromaticInput)).png().toBuffer())
    expect(chromaticOutput.includes(Buffer.from('sRGB'))).toBe(true)
    expect(chromaticOutput.includes(Buffer.from('cHRM'))).toBe(false)
    const chromaticReference = unfilteredSinglePngRow(
      Buffer.from(
        await (
          await Image.open(
            specializedPng(
              1,
              1,
              8,
              2,
              Uint8Array.of(0, 0x12, 0x56, 0x9a),
              undefined,
              fallbackChunks,
            ),
          )
        )
          .png()
          .toBuffer(),
      ),
      3,
    )
    const chromaticRow = unfilteredSinglePngRow(chromaticOutput, 6)
    for (let channel = 0; channel < 3; channel += 1)
      expect(
        Math.abs((chromaticRow[channel * 2] ?? 0) - (chromaticReference[channel] ?? 0)),
      ).toBeLessThanOrEqual(1)

    const iccInput = specializedPng(1, 1, 16, 2, samples, undefined, [
      ...fallbackChunks,
      pngChunk('iCCP', displayP3IccChunk()),
    ])
    // The profile takes precedence over cHRM and gAMA and converts to sRGB.
    const convertedIcc = Buffer.from(await (await Image.open(iccInput)).png().toBuffer())
    expect(convertedIcc.includes(Buffer.from('sRGB'))).toBe(true)
    expect(convertedIcc.includes(Buffer.from('iCCP'))).toBe(false)
    const iccOutput = Buffer.from(await (await Image.open(iccInput)).keepIcc().png().toBuffer())
    expect(iccOutput.includes(Buffer.from('iCCP'))).toBe(true)
    expect(iccOutput.includes(Buffer.from('gAMA'))).toBe(false)
    expect(iccOutput.includes(Buffer.from('cHRM'))).toBe(false)
    expect(unfilteredSinglePngRow(iccOutput, 6)).toEqual(samples.subarray(1))
  })

  it('treats a full-range cICP chunk with unspecified primaries and transfer as absent', async () => {
    const samples = Uint8Array.of(0, 10, 120, 240)
    const untagged = specializedPng(1, 1, 8, 2, samples, undefined, [
      pngChunk('cICP', Uint8Array.of(2, 2, 0, 1)),
    ])
    const output = Buffer.from(await (await Image.open(untagged)).png().toBuffer())
    expect(output.includes(Buffer.from('cICP'))).toBe(false)
    expect(unfilteredSinglePngRow(output, 3)).toEqual(samples.subarray(1))
    // The remaining chunks then apply.
    const fallback = specializedPng(1, 1, 8, 2, samples, undefined, [
      pngChunk('sRGB', Uint8Array.of(1)),
      pngChunk('cICP', Uint8Array.of(2, 2, 0, 1)),
    ])
    const fallbackOutput = Buffer.from(await (await Image.open(fallback)).png().toBuffer())
    expect(fallbackOutput.includes(Buffer.from('sRGB'))).toBe(true)
    expect(unfilteredSinglePngRow(fallbackOutput, 3)).toEqual(samples.subarray(1))
    // Partly specified values, such as PQ with unspecified primaries, and narrow range stay errors.
    for (const cicp of [
      Uint8Array.of(2, 16, 0, 1),
      Uint8Array.of(9, 2, 0, 1),
      Uint8Array.of(2, 2, 0, 0),
    ]) {
      const signaled = specializedPng(1, 1, 8, 2, samples, undefined, [pngChunk('cICP', cicp)])
      await expect((await Image.open(signaled)).png().toBuffer()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })

  it('preserves native gAMA when 16-bit color-key transparency expands to RGBA', async () => {
    const gamma = Buffer.alloc(4)
    gamma.writeUInt32BE(35_000)
    const input = specializedPng(2, 1, 16, 0, Uint8Array.of(0, 0x12, 0x34, 0xab, 0xcd), undefined, [
      pngChunk('gAMA', gamma),
      pngChunk('tRNS', Uint8Array.of(0x12, 0x34)),
    ])
    const output = Buffer.from(await (await Image.open(input)).png().toBuffer())
    const gammaOffset = output.indexOf(Buffer.from('gAMA'))
    expect(output.readUInt32BE(gammaOffset + 4)).toBe(35_000)
    expect(unfilteredSinglePngRow(output, 8)).toEqual(
      Uint8Array.of(
        0x12,
        0x34,
        0x12,
        0x34,
        0x12,
        0x34,
        0,
        0,
        0xab,
        0xcd,
        0xab,
        0xcd,
        0xab,
        0xcd,
        0xff,
        0xff,
      ),
    )
  })

  it('falls back to gamma and drops an ICC profile with damaged curve data', async () => {
    const gamma = pngChunk('gAMA', Uint8Array.of(0, 1, 134, 160))
    for (const type of [0, 2, 4] as const) {
      const profile = Buffer.from(type === 2 ? adobeRgbProfile() : grayGammaProfile('XYZ ', 2))
      // Keep the header and tag table valid, but declare more samples than the curve holds.
      profile.writeUInt32BE(1000, profile.indexOf('curv') + 8)
      const icc = pngChunk(
        'iCCP',
        Buffer.concat([Buffer.from('profile\0\0'), deflateSync(profile)]),
      )
      const row = Uint8Array.of(0, 100, 120, 140).slice(0, type === 0 ? 2 : type === 4 ? 3 : 4)
      const file = (chunks: Buffer[]) => specializedPng(1, 1, 8, type, row, undefined, chunks)
      const reference = await (await Image.open(file([gamma]))).toRaw()
      const image = await Image.open(file([gamma, icc]))
      expect((await image.metadata()).colorProfile).toBeUndefined()
      expect((await image.toRaw()).data).toEqual(reference.data)
      expect((await image.keepIcc().png().toBuffer()).includes(Buffer.from('iCCP'))).toBe(false)
    }
  })

  it('ignores corrupt ICC data and color-manages common full-range cICP signaling', async () => {
    const corruptIcc = [
      Buffer.from([1, 2, 3]),
      deflateSync(Buffer.from('short')),
      deflateSync(Buffer.alloc(200)),
    ].map((profile) =>
      specializedPng(1, 1, 8, 2, Uint8Array.of(0, 1, 2, 3), undefined, [
        pngChunk('iCCP', Buffer.concat([Buffer.from('profile\0\0'), profile])),
      ]),
    )
    const displayP3 = specializedPng(1, 1, 8, 6, Uint8Array.of(0, 180, 100, 40, 77), undefined, [
      pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)),
    ])
    const unsupportedHdr = specializedPng(1, 1, 8, 2, Uint8Array.of(0, 1, 2, 3), undefined, [
      pngChunk('cICP', Uint8Array.of(9, 16, 0, 1)),
    ])

    for (const input of corruptIcc) {
      const image = await Image.open(input)
      expect((await image.metadata()).colorProfile).toBeUndefined()
      expect([...(await image.toRaw()).data]).toEqual([1, 2, 3])
    }
    const decoded = PNG.sync.read(await (await Image.open(displayP3)).png().toBuffer())
    expect(Array.from(decoded.data)).toEqual([193, 95, 14, 77])
    await expect((await Image.open(unsupportedHdr)).metadata()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: 'PNG cICP primaries 9 and transfer 16 are not implemented',
    })
  })

  it('decodes and encodes RGBA pixels without materializing a public bitmap', async () => {
    const input = rgbaPng(19, 11)
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()

    const before = PNG.sync.read(input)
    const after = PNG.sync.read(output)
    expect({ width: after.width, height: after.height }).toEqual({ width: 19, height: 11 })
    expect(after.data).toEqual(before.data)
  })

  it('fuses crop into PNG decoding and writes the exact selected pixels', async () => {
    const input = PNG.sync.read(rgbaPng(17, 13))
    const output = await (await Image.open(PNG.sync.write(input)))
      .crop({ x: 4, y: 3, width: 8, height: 6 })
      .png({ compressionLevel: 3 })
      .toBuffer()
    const cropped = PNG.sync.read(output)

    expect({ width: cropped.width, height: cropped.height }).toEqual({ width: 8, height: 6 })
    for (let y = 0; y < cropped.height; y += 1) {
      const sourceStart = ((y + 3) * input.width + 4) * 4
      const targetStart = y * cropped.width * 4
      expect(cropped.data.subarray(targetStart, targetStart + cropped.width * 4)).toEqual(
        input.data.subarray(sourceStart, sourceStart + cropped.width * 4),
      )
    }
  })

  it('copies every 8-bit RGBA pixel across a 32-row decode block', async () => {
    const input = rgbaPng(13, 40)
    const reference = PNG.sync.read(input)
    const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())

    expect({ width: output.width, height: output.height }).toEqual({ width: 13, height: 40 })
    expect(output.data).toEqual(reference.data)
  })

  it.each(['rgba', 'indexed'])(
    'reuses only released %s PNG blocks and ignores stale releases',
    async (mode) => {
      const input = mode === 'indexed' ? paletteRows(19, 103, 256, true) : rgbaPng(2048, 103)
      const reference = PNG.sync.read(input).data
      const decoder = await createPngDecoder(new MemorySource(input), defaultImageLimits)
      const blocks: PixelBlock[] = []
      for await (const block of decoder.decode()) {
        blocks.push(block)
        const start = block.y * block.stride
        expect(reference.subarray(start, start + block.data.length).equals(block.data)).toBe(true)
        if (blocks.length === 1) block.release?.()
        if (blocks.length === 2) blocks[0]?.release?.()
      }
      expect(blocks.map((block) => block.height)).toEqual([32, 32, 32, 7])
      expect(blocks[0]?.data).toBe(blocks[1]?.data)
      expect(blocks[1]?.data).not.toBe(blocks[2]?.data)
      const retained = blocks[1]
      if (!retained) throw new Error('Missing retained block')
      const start = retained.y * retained.stride
      expect(reference.subarray(start, start + retained.data.length).equals(retained.data)).toBe(
        true,
      )
    },
  )

  it.each([2049, 4096, 10_000, 17_000])(
    'bounds PNG blocks at width %i without splitting a row',
    async (width) => {
      const input = rgbaPng(width, 10)
      const reference = PNG.sync.read(input).data
      const decoder = await createPngDecoder(new MemorySource(input), defaultImageLimits)
      let offset = 0
      for await (const block of decoder.decode()) {
        expect(block.data.byteLength).toBeLessThanOrEqual(Math.max(64 * 1024, block.stride))
        expect(block.data.byteLength).toBe(block.stride * block.height)
        expect(reference.subarray(offset, offset + block.data.length).equals(block.data)).toBe(true)
        offset += block.data.byteLength
        block.release?.()
      }
      expect(offset).toBe(reference.byteLength)
    },
  )

  it('crops the last column and a strip that crosses a 32-row block', async () => {
    const source = PNG.sync.read(rgbaPng(11, 40))
    const input = PNG.sync.write(source)
    const lastColumn = PNG.sync.read(
      await (await Image.open(input)).crop({ x: 10, y: 0, width: 1, height: 40 }).png().toBuffer(),
    )
    const crossing = PNG.sync.read(
      await (await Image.open(input)).crop({ x: 3, y: 28, width: 5, height: 8 }).png().toBuffer(),
    )

    expect({ width: lastColumn.width, height: lastColumn.height }).toEqual({ width: 1, height: 40 })
    expect({ width: crossing.width, height: crossing.height }).toEqual({ width: 5, height: 8 })
    for (let y = 0; y < 40; y += 1) {
      expect(lastColumn.data.subarray(y * 4, y * 4 + 4)).toEqual(
        source.data.subarray((y * 11 + 10) * 4, (y * 11 + 11) * 4),
      )
    }
    for (let y = 0; y < 8; y += 1) {
      const sourceStart = ((y + 28) * 11 + 3) * 4
      expect(crossing.data.subarray(y * 20, y * 20 + 20)).toEqual(
        source.data.subarray(sourceStart, sourceStart + 20),
      )
    }
  })

  it('preserves 16-bit RGBA sample bytes through PNG re-encoding', async () => {
    const input = specializedPng(
      2,
      1,
      16,
      6,
      Uint8Array.of(
        0,
        0x12,
        0x34,
        0x56,
        0x78,
        0x9a,
        0xbc,
        0xde,
        0xf0,
        0x01,
        0x02,
        0x03,
        0x04,
        0x05,
        0x06,
        0x07,
        0x08,
      ),
    )
    const encoded = await (await Image.open(input)).png({ compressionLevel: 0 }).toBuffer()
    const output = PNG.sync.read(encoded)

    expect(encoded[24]).toBe(16)
    expect(Array.from(output.data)).toEqual([0x12, 0x56, 0x9a, 0xde, 0x01, 0x03, 0x05, 0x07])
    expect(Array.from(uncompressedPngScanlines(encoded))).toEqual([
      0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
      0x08,
    ])
  })

  it('decodes palette and 16-bit grayscale PNG variants', async () => {
    const palette = specializedPng(
      2,
      2,
      8,
      3,
      Uint8Array.of(0, 0, 1, 0, 2, 3),
      Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255),
    )
    const gray16 = specializedPng(
      2,
      2,
      16,
      0,
      Uint8Array.of(0, 0, 0, 0x12, 0x34, 0, 0xab, 0xcd, 0xff, 0xff),
    )

    for (const input of [palette]) {
      const reference = PNG.sync.read(input)
      const pipeline = (await Image.open(input)).png()
      const output = PNG.sync.read(await pipeline.toBuffer())
      await expect(pipeline.metadata()).resolves.toMatchObject({ bitDepth: 8 })
      expect({ width: output.width, height: output.height }).toEqual({
        width: reference.width,
        height: reference.height,
      })
      expect(output.data).toEqual(reference.data)
    }
    const pipeline = (await Image.open(gray16)).png({ compressionLevel: 0 })
    const encoded = await pipeline.toBuffer()
    await expect(pipeline.metadata()).resolves.toMatchObject({ bitDepth: 16 })
    expect(encoded[24]).toBe(16)
    expect(Array.from(uncompressedPngScanlines(encoded))).toEqual([
      0, 0x00, 0x00, 0x12, 0x34, 0, 0xab, 0xcd, 0xff, 0xff,
    ])
  })

  it('keeps low 16-bit grayscale bytes through crop, rotation, resize, and PNG output', async () => {
    const sample = (value: number): readonly [number, number] => [value >>> 8, value & 0xff]
    const values = [0x0001, 0x0102, 0x0203, 0x0304, 0x0405, 0x0506, 0x0607, 0x0708, 0x0809]
    const scanlines = Uint8Array.from([
      0,
      ...values.slice(0, 3).flatMap(sample),
      0,
      ...values.slice(3, 6).flatMap(sample),
      0,
      ...values.slice(6, 9).flatMap(sample),
    ])
    const input = specializedPng(3, 3, 16, 0, scanlines)
    const output = await (await Image.open(input))
      .crop({ x: 1, y: 0, width: 2, height: 3 })
      .rotate(90)
      .resize({ width: 3, height: 2, fit: 'fill', kernel: 'nearest' })
      .png({ compressionLevel: 0 })
      .toBuffer()

    expect(output[24]).toBe(16)
    expect(Array.from(uncompressedPngScanlines(output))).toEqual([
      0,
      ...[0x0708, 0x0405, 0x0102].flatMap(sample),
      0,
      ...[0x0809, 0x0506, 0x0203].flatMap(sample),
    ])
  })

  it('preserves 16-bit grayscale alpha and truecolor color-key transparency', async () => {
    const grayAlpha = specializedPng(
      2,
      1,
      16,
      4,
      Uint8Array.of(0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0),
    )
    const grayOutput = await (await Image.open(grayAlpha)).png({ compressionLevel: 0 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(grayOutput))).toEqual([
      0, 0x12, 0x34, 0x12, 0x34, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0x9a, 0xbc, 0x9a, 0xbc, 0xde,
      0xf0,
    ])

    const transparency = Uint8Array.of(0x11, 0x12, 0x21, 0x22, 0x31, 0x32)
    const truecolor = specializedPng(
      2,
      1,
      16,
      2,
      Uint8Array.of(0, 0x11, 0x12, 0x21, 0x22, 0x31, 0x32, 0x11, 0x13, 0x21, 0x22, 0x31, 0x32),
      undefined,
      [pngChunk('tRNS', transparency)],
    )
    const colorOutput = await (await Image.open(truecolor)).png({ compressionLevel: 0 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(colorOutput))).toEqual([
      0, 0x11, 0x12, 0x21, 0x22, 0x31, 0x32, 0, 0, 0x11, 0x13, 0x21, 0x22, 0x31, 0x32, 0xff, 0xff,
    ])
  })

  it('streams PNG output to a file and honors compression level', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-png-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'output.png')
    const input = rgbaPng(128, 128)
    const image = await Image.open(input)

    const uncompressed = await image.png({ compressionLevel: 0 }).toBuffer()
    const compressed = await image.png({ compressionLevel: 9 }).toBuffer()
    await image.png({ compressionLevel: 6 }).toFile(path)

    expect(compressed.byteLength).toBeLessThan(uncompressed.byteLength)
    expect(PNG.sync.read(await readFile(path)).data).toEqual(PNG.sync.read(input).data)
  })

  it('wraps each channel independently when reconstructing a four-byte Sub row', async () => {
    const input = specializedPng(
      3,
      1,
      8,
      6,
      Uint8Array.of(1, 255, 127, 128, 254, 1, 1, 255, 3, 129, 128, 1, 255),
    )
    const output = await (await Image.open(input)).png({ compressionLevel: 0 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(output))).toEqual([
      0, 255, 127, 128, 254, 0, 128, 127, 1, 129, 0, 128, 0,
    ])
  })

  it('preserves residual bytes as the adaptive filter changes between rows', async () => {
    const input = specializedPng(
      4,
      5,
      8,
      0,
      Uint8Array.from(
        [
          [0, 10, 10, 10, 0],
          [0, 20, 20, 20, 0],
          [0, 20, 20, 0, 0],
          [0, 10, 10, 0, 0],
          [0, 0, 0, 0, 0],
        ].flat(),
      ),
    )
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    const rows = uncompressedPngScanlines(output)

    expect(Array.from(rows.subarray(0, 5))).toEqual([1, 10, 0, 0, 246])
    expect(Array.from(rows.subarray(5, 10))).toEqual([4, 10, 0, 0, 246])
    expect(Array.from(rows.subarray(10, 15))).toEqual([2, 0, 0, 236, 0])
    expect(Array.from(rows.subarray(15, 20))).toEqual([3, 0, 251, 251, 0])
    expect(Array.from(rows.subarray(20))).toEqual([0, 0, 0, 0, 0])
  })

  it('uses Up on repeated rows, checks trailing bytes and keeps None on blank rows', async () => {
    for (const width of [7, 8]) {
      const stride = width + 1
      const blank = new Uint8Array(stride)
      const row = new Uint8Array(stride)
      row[width] = 128
      const input = specializedPng(
        width,
        5,
        8,
        0,
        Uint8Array.of(...row, ...row, ...blank, ...blank, ...row),
      )
      const output = await (await Image.open(input)).png({ palette: false }).toBuffer()
      const rows = uncompressedPngScanlines(output)
      expect(rows[stride]).toBe(2)
      expect(rows[2 * stride]).toBe(0)
      expect(rows[3 * stride]).toBe(0)
      expect(PNG.sync.read(output).data).toEqual(PNG.sync.read(input).data)
    }
  })

  it('preserves every scanline across queued deflate blocks and a partial final block', async () => {
    const input = rgbaPng(769, 101)
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    expect(PNG.sync.read(output).data.equals(PNG.sync.read(input).data)).toBe(true)
  })

  it('selects Sub, Paeth and Up across flat RGBA rows with transparent margins', async () => {
    const width = 96
    const stride = 1 + width * 4
    const pixels = new Uint8Array(3 * stride)
    for (let x = 8; x < width - 8; x++) {
      const offset = 1 + x * 4
      pixels.set([100, 150, 190, 255], offset)
      pixels.set([101, 149, 192, 255], stride + offset)
    }
    pixels.copyWithin(2 * stride, stride, 2 * stride)
    const input = specializedPng(width, 3, 8, 6, pixels)
    const output = await (await Image.open(input)).png().toBuffer()
    const rows = uncompressedPngScanlines(output)
    expect([rows[0], rows[stride], rows[2 * stride]]).toEqual([1, 4, 2])
    const residuals = Buffer.alloc(width * 4)
    residuals.set([1, 255, 2, 0], 8 * 4)
    expect(rows.subarray(stride + 1, 2 * stride)).toEqual(residuals)
    expect(PNG.sync.read(output).data).toEqual(PNG.sync.read(input).data)
  })

  it.each([
    [8, 0, 1],
    [8, 2, 3],
    [8, 6, 4],
    [16, 0, 2],
    [16, 2, 6],
    [16, 6, 8],
  ] as const)(
    'scores rows with flat areas exactly at %i bits and color type %i',
    async (bitDepth, colorType, bytes) => {
      const width = 157
      const height = 24
      const stride = 1 + width * bytes
      const input = new Uint8Array(height * stride)
      for (let y = 0; y < height; y += 1)
        for (let i = 0; i < width * bytes; i += 1) {
          const x = Math.floor(i / bytes)
          const opaque = bytes === 4 && i % 4 === 3
          // Boxes of several widths, a noisy strip, and black at the start of some rows.
          let value = y > 4 && y < 11 && x > 20 && x < 61 ? 40 + (i % bytes) : 200
          if (y > 7 && x > 90 && x < 97) value = (i * 57 + y * 91) & 255
          if (y > 12 && x < y) value = 0
          if (y === 20) value = 255 - (x & 7) * 3
          input[y * stride + 1 + i] = opaque ? 255 : value
        }
      const expected = new Uint8Array(input.length)
      const residual = (filter: number, y: number, i: number): number => {
        const at = (row: number, index: number) =>
          row < 0 || index < 0 ? 0 : (input[row * stride + 1 + index] ?? 0)
        const left = at(y, i - bytes)
        const above = at(y - 1, i)
        const corner = at(y - 1, i - bytes)
        const p = left + above - corner
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - above), Math.abs(p - corner)]
        const paeth = a <= b && a <= c ? left : b <= c ? above : corner
        const predicted = [0, left, above, (left + above) >>> 1, paeth][filter] ?? 0
        return (at(y, i) - predicted) & 255
      }
      for (let y = 0; y < height; y += 1) {
        let lowest = Infinity
        for (let filter = 0; filter < 5; filter += 1) {
          const row = Uint8Array.from({ length: stride - 1 }, (_, i) => residual(filter, y, i))
          const score = row.reduce((sum, value) => sum + Math.min(value, 256 - value), 0)
          if (score >= lowest) continue
          lowest = score
          expected.set([filter, ...row], y * stride)
        }
      }
      const png = specializedPng(width, height, bitDepth, colorType, input)
      const output = await (await Image.open(png)).png({ palette: false }).toBuffer()
      expect(Buffer.from(uncompressedPngScanlines(output)).equals(expected)).toBe(true)
    },
  )

  it('preserves Paeth residuals for neighbor differences near 32', async () => {
    const previous = [96, 64, 95, 127, 94, 62, 93, 125, 92]
    const current = [127, 96, 96, 127, 94, 62, 93, 125, 92]
    const input = specializedPng(9, 2, 8, 0, Uint8Array.of(0, ...previous, 0, ...current))
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(output).subarray(10))).toEqual([
      4, 31, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
  })

  it('scores Paeth exactly at both ends of the byte difference range', async () => {
    const previous = [0, 255, 255, 0, 0, 255, 0, 255, 1, 254, 97, 43, 120, 240, 30, 58]
    const current = [255, 0, 0, 255, 255, 0, 255, 0, 2, 255, 95, 42, 120, 239, 31, 56]
    const input = specializedPng(16, 2, 8, 0, Uint8Array.of(0, ...previous, 0, ...current))
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(output).subarray(17))).toEqual([
      4, 255, 1, 0, 255, 0, 1, 255, 1, 2, 1, 254, 255, 0, 255, 1, 254,
    ])
  })

  it('rewrites all RGBA residuals when Paeth follows an Average row', async () => {
    const first = [84, 138, 190, 248, 44, 70, 96, 126, 20, 33, 44, 61, 8, 14, 24, 32, 3, 8, 11, 15]
    const second = [92, 141, 194, 255, 51, 94, 95, 141, 36, 38, 28, 45, 22, 0, 19, 33, 19, 0, 0, 25]
    const input = specializedPng(5, 2, 8, 6, Uint8Array.of(0, ...first, 0, ...second))
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    const rows = uncompressedPngScanlines(output)
    expect(rows[0]).toBe(3)
    expect(Array.from(rows.subarray(21))).toEqual([
      4, 8, 3, 4, 7, 7, 24, 255, 15, 16, 224, 240, 240, 2, 242, 251, 1, 253, 0, 245, 10,
    ])
  })

  it('keeps the final predictor residual beside a zero suffix', async () => {
    const input = specializedPng(
      10,
      2,
      8,
      0,
      Uint8Array.of(0, 0, 0, 28, 51, 33, 15, 30, 0, 0, 0, 0, 0, 0, 30, 2, 26, 95, 87, 0, 0, 0),
    )
    const output = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()
    expect(Array.from(uncompressedPngScanlines(output))).toEqual([
      3, 0, 0, 28, 37, 8, 255, 23, 241, 0, 0, 4, 0, 0, 2, 207, 24, 80, 248, 226, 0, 0,
    ])
  })

  it('uses adaptive row filters to reduce smooth-image output size', async () => {
    const input = rgbaPng(256, 128)
    const decoded = PNG.sync.read(input)
    const filterZeroScanlines = new Uint8Array((decoded.width * 4 + 1) * decoded.height)
    for (let row = 0; row < decoded.height; row += 1) {
      filterZeroScanlines.set(
        decoded.data.subarray(row * decoded.width * 4, (row + 1) * decoded.width * 4),
        row * (decoded.width * 4 + 1) + 1,
      )
    }
    const filterZero = specializedPng(decoded.width, decoded.height, 8, 6, filterZeroScanlines)
    const adaptive = await (await Image.open(input)).png({ compressionLevel: 6 }).toBuffer()

    expect(adaptive.byteLength).toBeLessThan(filterZero.byteLength / 2)
    expect(PNG.sync.read(adaptive).data).toEqual(decoded.data)
  })

  it('rejects corrupt PNG image data and cleans up failed output files', async () => {
    const corrupt = rgbaPng(4, 4).slice()
    const idat = corrupt.indexOf(Buffer.from('IDAT'))
    corrupt[idat + 4] = (corrupt[idat + 4] ?? 0) ^ 0xff
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-png-corrupt-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'should-not-exist.png')

    await expect((await Image.open(corrupt)).png().toFile(path)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('Node PNG inflate', () => {
  const split = async function* (data: Uint8Array): AsyncGenerator<Uint8Array> {
    const scratch = new Uint8Array(31)
    for (let offset = 0; offset < data.length; offset += scratch.length) {
      const chunk = data.subarray(offset, offset + scratch.length)
      scratch.set(chunk)
      yield scratch.subarray(0, chunk.length)
    }
  }

  it('renders a PNG in Node without the web DecompressionStream global', async () => {
    const input = rgbaPng(6, 4)
    vi.stubGlobal('DecompressionStream', undefined)
    try {
      const output = await (await Image.open(input)).png().toBuffer()
      expect(PNG.sync.read(output).data.equals(PNG.sync.read(input).data)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('names AbortController when a host lacks it', async () => {
    const image = await Image.open(rgbaPng(6, 4))
    vi.stubGlobal('AbortController', undefined)
    await expect(image.toRaw().finally(() => vi.unstubAllGlobals())).rejects.toMatchObject({
      details: { missing: 'AbortController' },
    })
  })

  it.each(['reusable', 'shared', 'mutable'])(
    'snapshots %s input before handing it to zlib',
    async (kind) => {
      const pixels = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
      const bytes = specializedPng(2, 1, 8, 6, Uint8Array.of(0, ...pixels))
      const shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
      shared.set(bytes)
      const source =
        kind === 'reusable'
          ? new HostileSource(bytes)
          : new MemorySource(kind === 'shared' ? shared : bytes)
      const decoder = await createPngDecoder(
        source,
        defaultImageLimits,
        {},
        undefined,
        (chunks, maximum) => {
          const delayed = async function* (): AsyncGenerator<Uint8Array> {
            for await (const chunk of chunks) {
              if (kind === 'shared') shared.fill(0)
              else if (kind === 'mutable') bytes.fill(0)
              else await source.read(0, 1)
              yield chunk
            }
          }
          return inflatePng(delayed(), maximum)
        },
      )
      let rows = 0
      for await (const block of decoder.decode()) {
        expect(block.data).toEqual(pixels)
        rows += block.height
      }
      expect(rows).toBe(1)
    },
  )

  it('consumes each borrowed IDAT fragment before the next read', async () => {
    const original = Buffer.alloc(256 * 1024)
    for (let i = 0; i < original.length; i++) original[i] = (i >> 3) ^ i
    const decoded = await buffer(inflatePng(split(deflateSync(original)), original.length))
    expect(decoded.equals(original)).toBe(true)
  })

  it('preserves the decoded byte limit and stops an unfinished producer on cancellation', async () => {
    const compressed = deflateSync(Buffer.alloc(300_000))
    await expect(buffer(inflatePng(split(compressed), 64_000))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    let closed = false
    const source = async function* (): AsyncGenerator<Uint8Array> {
      try {
        yield* split(compressed)
      } finally {
        closed = true
      }
    }
    for await (const chunk of inflatePng(source(), 300_000)) {
      expect(chunk.length).toBeGreaterThan(0)
      break
    }
    expect(closed).toBe(true)
  })

  it('rejects both truncated zlib data and an incorrect Adler-32', async () => {
    const valid = deflateSync(Buffer.alloc(100_000))
    const wrongAdler = Buffer.from(valid)
    wrongAdler[wrongAdler.length - 1] = (wrongAdler.at(-1) ?? 0) ^ 1
    for (const invalid of [valid.subarray(0, -2), wrongAdler]) {
      await expect(buffer(inflatePng(split(invalid), 100_000))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'PNG image data could not be decompressed',
      })
    }
  })

  it('preserves the decoder of a custom codec derived from the reference PNG codec', async () => {
    let opens = 0
    const library = createTestImageLibrary([
      {
        ...pngCodec,
        async createDecoder(...args: Parameters<NonNullable<typeof pngCodec.createDecoder>>) {
          opens++
          if (!pngCodec.createDecoder) throw new Error('Missing PNG decoder')
          return pngCodec.createDecoder(...args)
        },
      },
    ])
    await (await library.open(rgbaPng(3, 2))).png().toBuffer()
    expect(opens).toBe(1)
  })
})

describe('PNG scanline arithmetic', () => {
  it('preserves a moving alpha mask through Sub and Up decoding and odd-width resize', async () => {
    const width = 101
    const height = 39
    const mask = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width
      const y = Math.floor(i / width)
      if (y % 9 === 0 || x < y || x >= width - y) return 0
      return (x * 71 + y * 127) & 255
    })
    const rgba = new PNG({ width, height })
    for (let i = 0; i < rgba.data.length; i++) {
      rgba.data[i] = i % 4 === 3 ? (mask[i >> 2] ?? 0) : (i * 61) & 255
    }
    const target = { width: 67, height: 25, fit: 'fill' } as const
    const expected = await Image.fromRaw(mask, { width, height, format: 'gray8' })
      .resize(target)
      .toRaw()
    for (const filterType of [1, 2] as const) {
      const bytes = PNG.sync.write(rgba, { filterType })
      const image = await Image.open(bytes)
      const alpha = await image.resize(target).extractChannel('alpha').toRaw()
      expect(alpha.data).toEqual(expected.data)
    }
  })

  it('matches the Paeth tie rules modulo 256 for every byte triple', () => {
    const table = getPaethOffsets()
    for (let a = 0; a < 256; a++)
      for (let b = 0; b < 256; b++)
        for (let c = 0; c < 256; c++) {
          if ((paethByte(table, a, b, c) & 255) !== paeth(a, b, c))
            throw new Error(`Paeth mismatch at ${a},${b},${c}`)
        }
  })

  it('handles independent Up carries, Paeth histories and odd crops under every filter', async () => {
    for (const [type, channels] of [
      [0, 1],
      [2, 3],
      [4, 2],
      [6, 4],
    ] as const) {
      for (const width of [1, 63, 64, 65, 66, 67]) {
        const stride = width * channels + 1
        const height = 37
        const filtered = Uint8Array.from(
          { length: stride * height },
          (_, i) => (i * 113 + (i >> 4) * 37) & 255,
        )
        for (let y = 0; y < height; y++) filtered[y * stride] = y % 5
        const bytes = specializedPng(width, height, 8, type, filtered)
        const reference = PNG.sync.read(bytes)
        const cropX = width > 1 ? 1 : 0
        const result = await (await Image.open(bytes))
          .crop({ x: cropX, y: 1, width: width - cropX, height: 35 })
          .toRaw({ format: 'rgba8' })
        const expected = Buffer.concat(
          Array.from({ length: 35 }, (_, y) =>
            reference.data.subarray(((y + 1) * width + cropX) * 4, (y + 2) * width * 4),
          ),
        )
        expect(expected.equals(Uint8Array.from(result.data))).toBe(true)
      }
    }
  })
})

describe('PNG resize memory', () => {
  const size = { format: 'png', width: 1 } as const
  const photo = async (bytes: Uint8Array) => {
    const source = new MemorySource(bytes)
    const metadata = await pngCodec.metadata(source, defaultImageLimits)
    return { source, codec: pngCodec, metadata, limits: inspectionLimits({}) }
  }

  it.each([
    ['RGB', specializedPng(2, 1, 8, 2, Uint8Array.of(0, 2, 3, 4, 5, 6, 7))],
    ['RGBA', rgbaPng(4, 4)],
    [
      'palette',
      specializedPng(2, 1, 1, 3, Uint8Array.of(0, 64), Uint8Array.of(255, 0, 0, 0, 0, 255)),
    ],
    ['gray', specializedPng(2, 1, 1, 0, Uint8Array.of(0, 64))],
    ['gray with alpha', specializedPng(2, 1, 8, 4, Uint8Array.of(0, 0, 0, 255, 255))],
  ] as const)(
    'keeps %s output at both exact limits and refuses one byte below',
    async (_, bytes) => {
      const ordinary = await convert(bytes, size)
      const need = async (destination: 'collect' | 'sink') => {
        const { managedMemory } = await explainConvert(bytes, size, {
          maxManagedBytes: 1,
          destination,
        })
        if (!managedMemory?.requiredBytes) throw new Error(managedMemory?.reason)
        expect(managedMemory.status).toBe('over')
        expect(managedMemory.reason).toContain('runtime compression')
        return managedMemory.requiredBytes
      }
      const stream = await need('sink')
      const collect = await need('collect')
      expect(await convert(bytes, size, { maxManagedBytes: collect })).toEqual(ordinary)
      await expect(convert(bytes, size, { maxManagedBytes: collect - 1 })).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: {
          required: collect,
          bytesWritten: 0,
          alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: stream }],
        },
      })
      const sink = new Uint8ArraySink()
      await convert(bytes, size, { maxManagedBytes: stream, sink })
      expect(sink.toUint8Array()).toEqual(ordinary.bytes)
      const short = { write: vi.fn(), close: vi.fn(), abort: vi.fn() }
      await expect(
        convert(bytes, size, { maxManagedBytes: stream - 1, sink: short }),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: { required: stream, bytesWritten: 0 },
      })
      expect(short.write).not.toHaveBeenCalled()
      expect(short.abort).toHaveBeenCalledTimes(1)
      const neither = convert(bytes, size, { maxManagedBytes: stream - 1 })
      await expect(neither).rejects.toMatchObject({
        details: { required: stream, bytesWritten: 0 },
      })
      await expect(neither).rejects.not.toHaveProperty('details.alternatives')
    },
  )

  it('uses the portable planner without reopening a one-shot PNG', async () => {
    const bytes = rgbaPng(4, 4)
    const maxManagedBytes = 8 * 1024 * 1024
    const plan = await portable.explainConvert(bytes, size, { maxManagedBytes })
    expect(plan.managedMemory?.status).toBe('fits')
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        return bytes.subarray(offset, offset + length)
      },
      [sourceSessionStart]: vi.fn(),
      [sourceSessionEnd]: vi.fn(async () => {}),
    }
    const result = await portable.convert(source, size, { maxManagedBytes })
    expect(source[sourceSessionStart]).toHaveBeenCalledTimes(1)
    expect(source[sourceSessionEnd]).toHaveBeenCalledTimes(1)
    expect(result).toEqual(await portable.convert(bytes, size))
  })

  it('reserves header reads before opening metadata and declines compressed profiles', async () => {
    const bytesIn = specializedPng(4, 4, 8, 6, new Uint8Array(68), undefined, [
      pngChunk('tEXt', Buffer.concat([Buffer.from('Title\0'), Buffer.alloc(40_000, 65)])),
    ])
    const refused = convert(bytesIn, size, { maxManagedBytes: 262144 })
    await expect(refused).rejects.not.toHaveProperty('details.required')
    await expect(refused).rejects.toThrow('explainConvert')
    const file = await photo(bytesIn)
    const plan = await pngWorkingMemory(file, size, 'sink')
    const bytes = plan.buffers?.find((b) => b.kind === 'headers')?.bytes
    if (!bytes) throw new Error(plan.reason)
    const reserve = (limit: number) => (required: number) => {
      if (required > limit) throw new Error('Header limit')
    }
    await expect(pngWorkingMemory(file, reserve(bytes - 1))).rejects.toThrow('Header limit')
    expect((await pngWorkingMemory(file, reserve(bytes))).reason).toBeUndefined()
    const source = new MemorySource(
      specializedPng(2, 1, 8, 2, new Uint8Array(7), undefined, [
        pngChunk('iCCP', displayP3IccChunk()),
      ]),
    )
    expect(
      (await pngWorkingMemory({ codec: pngCodec, source }, reserve(2 ** 22))).reason,
    ).toContain('profile')
  })

  it('averages premultiplied samples and counts collection only when requested', async () => {
    const bytes = specializedPng(
      2,
      1,
      8,
      6,
      Uint8Array.of(0, 255, 0, 0, 0, 0, 0, 255, 255),
      undefined,
      [pngChunk('sRGB', Uint8Array.of(0)), pngChunk('tEXt', Buffer.from('Title\0Alpha'))],
    )
    const file = await photo(bytes)
    const collect = await pngWorkingMemory(file, size, 'collect')
    const stream = await pngWorkingMemory(file, size, 'sink')
    if (!collect.codec || !stream.codec) throw new Error('Missing PNG bound')
    const expected = await convert(bytes, size)
    const result = await convert(bytes, size, { codecs: [collect.codec] })
    expect(result).toEqual(expected)
    expect([...PNG.sync.read(Buffer.from(result.bytes)).data]).toEqual([0, 0, 255, 128])
    const sink = new Uint8ArraySink()
    await convert(bytes, size, { codecs: [stream.codec], sink })
    expect(sink.toUint8Array()).toEqual(result.bytes)
    expect(collect.buffers.filter((b) => b.kind !== 'collection')).toEqual(stream.buffers)
    expect(collect.buffers.find((b) => b.kind === 'collection')?.bytes).toBeGreaterThanOrEqual(
      2 * result.bytes.length,
    )
    expect(collect.reason).toContain('runtime compression')
  })

  it('resizes a one-pixel-wide RGB image and keeps the filter and row reservations', async () => {
    const bytes = specializedPng(
      1,
      5,
      8,
      2,
      Uint8Array.of(0, 10, 20, 30, 1, 10, 20, 30, 2, 0, 0, 0, 3, 5, 10, 15, 4, 0, 0, 0),
    )
    const recipe = { format: 'png', height: 2 } as const
    const plan = await pngWorkingMemory(await photo(bytes), recipe, 'collect')
    if (!plan.codec) throw new Error(plan.reason)
    expect(plan.buffers.map((b) => b.kind)).toEqual([
      'headers',
      'decoder',
      'decode-bands',
      'filters',
      'queued-rows',
      'encoder',
      'collection',
    ])
    const result = await convert(bytes, recipe, { codecs: [plan.codec] })
    expect([...PNG.sync.read(Buffer.from(result.bytes)).data]).toEqual([
      10, 20, 30, 255, 10, 20, 30, 255,
    ])
  })

  it('refuses a bound for other PNG layouts and repeated encodes', async () => {
    const png = rgbaPng(4, 4)
    const interlaced = Buffer.from(png)
    interlaced[28] = 1
    interlaced.writeUInt32BE(crc32(interlaced.subarray(12, 29)), 29)
    const animated = await readFile(
      new URL('./fixtures/apng/valid/2frame_simple.png', import.meta.url),
    )
    const cases = [
      [interlaced, 'Interlaced'],
      [animated, 'Animated'],
      [specializedPng(2, 1, 16, 2, new Uint8Array(13)), '16-bit'],
      [specializedPng(2, 1, 16, 0, new Uint8Array(5)), '16-bit'],
      [
        specializedPng(2, 1, 8, 2, new Uint8Array(7), undefined, [
          pngChunk('iCCP', displayP3IccChunk()),
        ]),
        'profile',
      ],
    ] as const
    for (const [bytes, reason] of cases) {
      const maxManagedBytes = 8 * 1024 * 1024
      const { managedMemory } = await explainConvert(bytes, size, { maxManagedBytes })
      expect(managedMemory?.reason).toContain(reason)
      expect(managedMemory?.status).toBe('unknown')
      expect(managedMemory?.requiredBytes).toBeUndefined()
      const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() }
      await expect(convert(bytes, size, { maxManagedBytes, sink })).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        message: expect.stringContaining(reason),
        details: { bytesWritten: 0 },
      })
      expect(sink.write).not.toHaveBeenCalled()
    }
    expect(
      (await pngWorkingMemory(await photo(png), { ...size, maxBytes: 1200 }, 'sink')).reason,
    ).toContain('several')
  })

  it.each(['gray8', 'rgb8'] as const)(
    'reports the %s prefix on a late compressed output error',
    async (format) => {
      const gray = format === 'gray8'
      const stride = 257 * (gray ? 1 : 3)
      const bytes = specializedPng(514, 2, 8, gray ? 0 : 2, new Uint8Array(2 * (2 * stride + 1)))
      const plan = await pngWorkingMemory(await photo(bytes), { format: 'png', width: 257 }, 'sink')
      if (!plan.codec?.createEncoder) throw new Error(plan.reason)
      const sink = new Uint8ArraySink()
      const encoder = await plan.codec.createEncoder(sink, {
        width: 257,
        height: 1,
        pixelFormat: format,
        options: {},
        runtime: {
          ...nodeRuntime,
          createDeflateEncoder(_options, write) {
            return {
              async write() {
                await write(Uint8Array.of(0x78, 0x9c))
              },
              async finish() {
                await write(new Uint8Array(65_536))
              },
              async abort() {},
            }
          },
        },
      })
      const data = new Uint8Array(stride)
      if (!gray)
        for (let i = 0; i < 257; i++) {
          data[3 * i] = i
          data[3 * i + 1] = i >>> 8
        }
      await encoder.write({ x: 0, y: 0, width: 257, height: 1, stride, format, data })
      const bytesWritten = sink.toUint8Array().length
      // Signature, IHDR and a two-byte IDAT.
      expect(bytesWritten).toBe(8 + 25 + 14)
      await expect(encoder.finish()).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: { stage: 'encode', bytesWritten },
      })
      expect(sink.toUint8Array()).toHaveLength(bytesWritten)
    },
  )

  it('checks runtime output before copying a chunk into the staged file', async () => {
    const plan = await pngWorkingMemory(await photo(rgbaPng(2, 2)), size, 'collect')
    if (!plan.codec?.createEncoder) throw new Error(plan.reason)
    const sink = new Uint8ArraySink()
    const encoder = await plan.codec.createEncoder(sink, {
      width: 1,
      height: 1,
      pixelFormat: 'rgba8',
      options: {},
      runtime: {
        ...nodeRuntime,
        createDeflateEncoder(_options, write) {
          return {
            async write() {
              await write(new Uint8Array(65_536))
            },
            async finish() {},
            async abort() {},
          }
        },
      },
    })
    await expect(
      encoder.write({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        stride: 4,
        format: 'rgba8',
        data: new Uint8Array(4),
      }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { stage: 'encode', bytesWritten: 0 },
    })
    expect(sink.toUint8Array()).toHaveLength(0)
  })
})
