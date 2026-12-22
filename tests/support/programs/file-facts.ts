import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../../../src/blocks/node.ts'
import { convert } from '../../../src/convert/node.ts'
import { inspect, preview } from '../../../src/inspect/node.ts'
import type { CropOptions } from '../../../src/pipeline.ts'
import { dicomTag } from '../../../src/scientific/formats/dicom/constants.ts'
import {
  dicomIdentityElements,
  dicomMonochromePixelElements,
  dicomUInt16Bytes,
  writeDicomPart10,
} from '../../dicom/part10-writer.ts'
import { pngWithChunk, pngWithIcc } from '../../helpers/jpegxl-untagged-input.ts'
import { png as makePng, type SampleType, tiff } from './files.ts'
import { readTiff } from './read-values.ts'

// What a file says about its samples must reach the numbers, the pictures and the report.

/** The first channel of a picture, or of a part of it. */
async function grays(picture: Uint8Array | undefined, area?: Readonly<CropOptions>) {
  const part = area ?? { x: 0, y: 0, ...(await sharp(picture).metadata()) }
  const { data, info } = await sharp(picture)
    .extract({ left: part.x, top: part.y, width: part.width, height: part.height })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return Array.from(data.filter((_, i) => i % info.channels === 0))
}

export function fileFacts() {
  describe('a file where 0 is white', () => {
    const samples = [0, 51, 102, 255]
    const inverted = samples.map((value) => 255 - value)
    const mono1 = writeDicomPart10({
      transferSyntax: 'explicit-vr-le',
      dataset: [
        ...dicomIdentityElements(),
        ...dicomMonochromePixelElements({
          rows: 1,
          columns: 4,
          bitsAllocated: 16,
          photometric: 'MONOCHROME1',
        }),
        { tag: dicomTag.pixelData, vr: 'OW', value: dicomUInt16Bytes(...samples) },
      ],
    })
    const minIsWhite = (type: SampleType, scale: number) =>
      tiff(
        { width: 4, height: 1, channels: 1, type, sample: (x) => (samples[x] ?? 0) * scale },
        { whiteIsZero: true },
      )
    const files = [
      ['8-bit TIFF', minIsWhite('uint8', 1), 1],
      ['16-bit TIFF', minIsWhite('uint16', 257), 257],
      ['DICOM MONOCHROME1', mono1, 1],
    ] as const

    it.each(files)('shows white as white in every picture of %s', async (_, file, scale) => {
      const image = openImage(file)
      const range = [0, 255 * scale] as const
      const { data } = await image.pixels()
      expect(Array.from(data, Number)).toEqual(samples.map((value) => value * scale))

      const written = await image.file({ format: 'png', range })
      expect(await grays(written.bytes)).toEqual(inverted)
      expect(written.report).toContain('0 is white in this file.')
      expect(written.changes.map(({ message }) => message)[0]).toContain('white to black')
      expect(await grays((await preview(file, { range })).bytes)).toEqual(inverted)
      expect(await grays((await convert(file, { format: 'png', range })).bytes)).toEqual(inverted)
      const { bytes, panels } = await image.look({ step: 0 })
      const [first, , , last] = await grays(bytes, panels[0]?.area)
      expect([first, last]).toEqual([255, 0])

      const view = await image.view()
      const { rgba, range: shown } = await view.tile({ level: 0, x: 0, y: 0 })
      await view.close()
      expect([rgba[0], rgba[12]]).toEqual([255, 0])
      expect(shown && shown[0] > shown[1]).toBe(true)
    })

    it('says so in inspect', async () => {
      const { datasets } = await inspect(mono1)
      expect(datasets?.[0]?.components?.[0]).toMatchObject({ whiteIsZero: true })
    })

    it('keeps this in a TIFF, and drops it when a step makes other numbers', async () => {
      const image = openImage(minIsWhite('uint16', 257))
      const { bytes } = await image.file({ format: 'tiff' })
      if (!bytes) throw Error('There is no file')
      expect(Array.from(readTiff(bytes).data, Number)).toEqual(
        Array.from(samples, (value) => value * 257),
      )
      expect((await inspect(bytes)).datasets?.[0]?.components?.[0]?.whiteIsZero).toBe(true)
      // Pillow and libvips show the same picture.
      const { data } = await sharp(bytes)
        .toColourspace('b-w')
        .raw()
        .toBuffer({ resolveWithObject: true })
      expect(Array.from(data)).toEqual(inverted)

      const density = image.calculate({ formula: '65535 - image' })
      const { bytes: picture } = await density.file({ format: 'png', range: [0, 65535] })
      expect(await grays(picture)).toEqual(inverted)
    })

    it('lets the colors of a palette follow the numbers', async () => {
      const options = { format: 'png', range: [0, 255], palette: 'viridis' } as const
      const plain = tiff({
        width: 4,
        height: 1,
        channels: 1,
        type: 'uint8',
        sample: (x) => samples[x] ?? 0,
      })
      const [a, b] = await Promise.all([
        openImage(minIsWhite('uint8', 1)).file(options),
        openImage(plain).file(options),
      ])
      expect(await grays(a.bytes)).toEqual(await grays(b.bytes))
    })
  })

  // Four equal rows, encoded and read back with imagecodecs (OpenJPEG, libjxl and libavif)
  // and tifffile. The JPEG XL file declares linear light.
  const gray = [
    [
      'JP2',
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAAQsHAAAAAAAPY29scgEAAAAAABEAAACganAyY/9P/1EAKQAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAQsBAf9SAAwAAAABAAAEBAAB/1wABEBg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAALgAB/5Pf4HQRYitFVoRq8oPwrbr5vm+b5vm+b5vm+b5vm+b5v//Z',
    ],
    ['JPEG XL', '/woYEBgULQIIAAEAUABLOGmYyoP3KyhIOG2Q7SPz//4HAA=='],
    [
      'AVIF',
      'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAAOltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAQ0AAAAeAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGhpcHJwAAAASWlwY28AAAAUaXNwZQAAAAAAAAAEAAAABAAAAA5waXhpAAAAAAEMAAAADGF2MUOBQHwAAAAAE2NvbHJuY2x4AAIAAgACgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAJm1kYXQSAAoFWAR9jqAyExAAhtKJKaJJiXQtpcfDYcwFYn4=',
    ],
    [
      'TIFF',
      'SUkqAAgAAAANAAABBAABAAAABAAAAAEBBAABAAAABAAAAAIBAwABAAAADAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAA0AAAABUBAwABAAAAAQAAABYBBAABAAAABAAAABcBBAABAAAAGAAAABoBBQABAAAAqgAAABsBBQABAAAAsgAAACgBAwABAAAAAQAAADEBAgAMAAAAugAAAAAAAAABAAAAAQAAAAEAAAABAAAAdGlmZmZpbGUucHkAAAAAAAAAAAAAAAAAAUAP/wAAAUAP/wAAAUAP/wAAAUAP/w==',
    ],
  ] as const
  const row = [0, 1, 1024, 4095]
  const encode = (text: string) => new TextEncoder().encode(text)

  async function pixels(bytes: Uint8Array | undefined) {
    if (!bytes) throw Error('Missing output')
    return (await openImage(bytes).pixels()).data
  }

  it.each(gray)('measures and writes the 12-bit numbers of %s', async (name, encoded) => {
    const image = openImage(Buffer.from(encoded, 'base64'))
    const samples = Array.from({ length: 4 }, () => row).flat()
    expect(Array.from((await image.pixels()).data, Number)).toEqual(samples)
    expect((await image.statistics().table()).row(0)).toMatchObject({ maximum: 4095, mean: 1280 })
    const { bytes } = await image.file({ format: 'tiff' })
    if (!bytes) throw Error('Missing TIFF')
    expect(Array.from(readTiff(bytes).data, Number)).toEqual(samples)
    const picture = await image.file({ format: 'png' })
    expect(Array.from((await pixels(picture.bytes)).slice(0, 4), Number)).toEqual(
      name === 'JPEG XL' ? [0, 1, 137, 255] : [0, 0, 64, 255],
    )
  })

  it('measures signed OpenJPEG colors and maps their full range for preview', async () => {
    const file = Buffer.from(
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAA4sHAAAAAAAPY29scgEAAAAAABAAAADGanAyY/9P/1EALwAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAA4sBAYsBAYsBAf9SAAwAAAABAQAEBAAB/1wABEBg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAATgAB/5PH7BgXKuFkAnEXuALl72/f4FAX1etUZr/HyhMZ5aFVfDHD7Zl3wd/gXBFCGdq0gOujPTJSk2G5mFDIGOyghxtd/9k=',
      'base64',
    )
    const stored = await openImage(file).pixels()
    expect(stored.sampleType).toBe('int16')
    expect(Array.from(stored.data.slice(0, 6), Number)).toEqual([-2048, 0, 2047, 2047, -2048, 0])
    expect((await grays((await preview(file)).bytes)).slice(0, 2)).toEqual([0, 255])
  })

  it('keeps 12-bit OpenJPEG colors through conversion to PNG', async () => {
    const file = Buffer.from(
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAAwsHAAAAAAAPY29scgEAAAAAABAAAADFanAyY/9P/1EALwAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAwsBAQsBAQsBAf9SAAwAAAABAQAEBAAB/1wABEBg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAATQAB/5PP5DARZt2Ccq1kd/HMGXXf4FghZ/5FJ3r6EHmeu5CSCs0Hic4ulAdP3+BQIWfjkjGCVNluyiRVlERxA+Mo0Uz/2Q==',
      'base64',
    )
    const raw = [0, 1, 1024, 4095, 2048, 2]
    const stored = (await openImage(file).pixels()).data
    expect(Array.from(stored.slice(0, 6), Number)).toEqual(raw)
    const data = await pixels((await convert(file, { format: 'png' })).bytes)
    expect(Array.from(data.slice(0, 6), Number)).toEqual(
      raw.map((v) => Math.round((v * 65535) / 4095)),
    )
    expect((await grays((await preview(file)).bytes)).slice(0, 2)).toEqual([0, 255])
  })

  it('uses MAXVAL for PGM samples and for a resized row', async () => {
    const image = openImage(encode('P2\n4 1\n4095\n0 0 4095 4095\n'))
    expect(Array.from((await image.pixels()).data, Number)).toEqual([0, 0, 4095, 4095])
    expect(
      Array.from(
        (
          await openImage(encode('P2\n4 1\n4095\n1024 1024 1024 1024\n'))
            .resize({ width: 2 })
            .pixels()
        ).data,
        Number,
      ),
    ).toEqual([1024, 1024])
  })
  it('reports how it expanded a small MAXVAL to bytes', async () => {
    const result = await openImage(encode('P2\n3 1\n100\n0 20 100\n')).pixels()
    expect(Array.from(result.data, Number)).toEqual([0, 51, 255])
    expect(result.report).toContain('multiplied by 2.55')
  })

  const levels = [0, 64, 128, 255]
  const plainGray = makePng({
    width: 4,
    height: 1,
    type: 'uint8',
    channels: 1,
    sample: (x) => levels[x] ?? 0,
  }).bytes
  it('reports an explicit gray gamma close to sRGB once', async () => {
    const gamma = Buffer.alloc(4)
    gamma.writeUInt32BE(45_455)
    const result = await openImage(pngWithChunk(plainGray, 'gAMA', gamma)).pixels()
    expect(Array.from(result.data, Number)).toEqual(levels)
    expect(result.report.match(/gamma/gu)).toHaveLength(1)
  })

  it('uses the gray ICC curve only for pictures', async () => {
    const profile = await readFile(
      new URL('../../fixtures/jpegxl/m8-native/gray.icc', import.meta.url),
    )
    const image = openImage(pngWithIcc(plainGray, profile))
    expect(Array.from((await image.pixels()).data, Number)).toEqual(levels)
    const picture = await image.file({ format: 'png' })
    // The independent profile reference in tests/png.test.ts.
    expect(Array.from(await pixels(picture.bytes), Number)).toEqual([0, 112, 170, 255])
  })

  // Pillow PNG with gAMA 100000. The sRGB curve maps 64 and 128 to 137 and 188.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAAAAADcV1ARAAAABGdBTUEAAYagMeiWXwAAAA1JREFUeJxjYHBo+A8AAsQBwDi+YZEAAAAASUVORK5CYII=',
    'base64',
  )
  it('keeps linear measurements and applies gamma to each picture', async () => {
    const image = openImage(png)
    const result = await image.pixels()
    expect(Array.from(result.data, Number)).toEqual([0, 64, 128, 255])
    expect(result.report.match(/gamma of 1/gu)).toHaveLength(1)
    expect((await image.statistics().table()).row(0)).toMatchObject({ mean: 111.75 })
    const { bytes } = await image.file({ format: 'tiff' })
    if (!bytes) throw Error('Missing TIFF')
    expect(Array.from(readTiff(bytes).data, Number)).toEqual([0, 64, 128, 255])
    const shown = [0, 137, 188, 255]
    for (const picture of [
      await image.file({ format: 'png' }),
      await preview(png),
      await convert(png, { format: 'png' }),
    ])
      expect(Array.from(await pixels(picture.bytes), Number)).toEqual(shown)
    const view = await image.view()
    try {
      const { rgba } = await view.tile({ level: 0, x: 0, y: 0 })
      expect(Array.from(rgba.filter((_, i) => i % 4 === 0))).toEqual(shown)
    } finally {
      await view.close()
    }
    const { bytes: look, panels } = await image.look({ step: 0 })
    const area = panels[0]?.area
    if (!area) throw Error('Missing panel')
    expect(await grays(look, area)).toEqual(shown)
    const plain = openImage(encode('P2\n4 1\n255\n0 64 128 255\n'))
    const compared = await image.compare({ with: plain }).pixels()
    expect([compared.data[3], compared.data[39]]).toEqual([64, 137])
  })

  for (const channels of [2, 4]) {
    it.each(['uint8', 'uint16', 'float16', 'float32', 'float64'] as const)(
      `divides ${channels}-channel %s TIFF by opacity unless a component is chosen`,
      async (type) => {
        const max = type === 'uint8' ? 255 : type === 'uint16' ? 65535 : 1
        const unit = max === 1 ? 1 : max + 1
        const source = tiff(
          {
            width: 3,
            height: 1,
            channels,
            type,
            sample(x, _y, c) {
              if (x === 1) return 0
              const value = c === channels - 1 ? 1 : c === 0 ? 0.5 : c === 1 ? 0.25 : 0
              return Math.min(max, value * unit * (x === 0 ? 0.5 : 1))
            },
          },
          { premultiplied: true },
        )
        const image = openImage(source)
        const p = await image.pixels()
        expect(p.data[0]).toBe(unit / 2)
        expect(p.data[channels - 1]).toBe(unit / 2)
        expect(p.data[channels]).toBe(0)
        expect((await image.component({ index: 0 }).pixels()).data[0]).toBe(unit / 4)
        const chosen = image.region({ x: 1, y: 0, width: 2, height: 1 }).component({ index: 0 })
        expect(Array.from((await chosen.pixels()).data, Number)).toEqual([0, unit / 2])
        expect((await image.statistics({ component: 0 }).table()).row(0)).toMatchObject({
          mean: unit / 4,
        })
        const view = await image.view()
        try {
          const { rgba } = await view.tile({ level: 0, x: 0, y: 0 })
          expect([rgba[0], rgba[3]]).toEqual([128, 128])
        } finally {
          await view.close()
        }
        for (const picture of [
          await image.file({ format: 'png' }),
          await preview(source),
          await convert(source, { format: 'png' }),
        ]) {
          const data = await pixels(picture.bytes)
          const half = data instanceof Uint16Array ? 32768 : 128
          expect([data[0], data[3], data[4], data[7]]).toEqual([half, half, 0, 0])
        }
      },
    )
  }

  it('expands 4-bit OpenJPEG samples and states the factor', async () => {
    const input = Buffer.from(
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAAQMHAAAAAAAPY29scgEAAAAAABEAAACManAyY/9P/1EAKQAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAQMBAf9SAAwAAAABAAAEBAAB/1wABEAg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAGgAB/5PfIJARYitFVoRq8of/2Q==',
      'base64',
    )
    const { data, report } = await openImage(input).pixels()
    expect(Array.from(data.slice(0, 4), Number)).toEqual([0, 17, 68, 255])
    expect(report).toContain('multiplied by 17')
  })

  it('keeps signed 12-bit OpenJPEG samples', async () => {
    const input = Buffer.from(
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAAYsHAAAAAAAPY29scgEAAAAAABEAAACVanAyY/9P/1EAKQAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAYsBAf9SAAwAAAABAAAEBAAB/1wABEBg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAIwAB/5Pf4EgRakrZ4S2k3gb/SJIkiRzCuT//2Q==',
      'base64',
    )
    const { data } = await openImage(input).pixels()
    expect(Array.from(data.slice(0, 4), Number)).toEqual([-2048, -1, 0, 2047])
  })

  // libavif, monochrome and full range, with linear light and unspecified primaries.
  it('keeps 10-bit AVIF samples and shows linear light in the preview', async () => {
    const source = Buffer.from(
      'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAAOltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAQ0AAAAfAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGhpcHJwAAAASWlwY28AAAAUaXNwZQAAAAAAAAAEAAAABAAAAA5waXhpAAAAAAEKAAAADGF2MUOBAFwAAAAAE2NvbHJuY2x4AAIACAACgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAJ21kYXQSAAoIGAR9jgQQBUAyERAAhtKJKaJxbkPmC81SgPXa',
      'base64',
    )
    const image = openImage(source)
    expect(Array.from((await image.pixels()).data.slice(0, 4), Number)).toEqual([0, 1, 256, 1023])
    expect((await pixels((await image.file({ format: 'png' })).bytes))[2]).toBe(137)
    expect((await pixels((await preview(source)).bytes))[8]).toBe(137)
  })

  // avifenc and avifdec round trip from a limited range 10-bit monochrome Y4M frame.
  it('keeps AVIF values outside the display range and clips only the picture', async () => {
    const source = Buffer.from(
      'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAAOltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAQ0AAAAmAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGhpcHJwAAAASWlwY28AAAAUaXNwZQAAAAAAAAAGAAAABAAAAA5waXhpAAAAAAEKAAAADGF2MUOBAFwAAAAAE2NvbHJuY2x4AAIADQACAAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAALm1kYXQSAAoFGAhuxiAyGxAAhtKJKaJRSgFjc/qQH61A35vXLUIrde3Xyg==',
      'base64',
    )
    const image = openImage(source)
    expect(Array.from((await image.pixels()).data.slice(0, 6), Number)).toEqual([
      0, 64, 256, 512, 940, 1023,
    ])
    const shown = await pixels((await image.file({ format: 'png' })).bytes)
    expect(Array.from(shown.slice(0, 6), Number)).toEqual([0, 0, 56, 130, 255, 255])
  })
}
