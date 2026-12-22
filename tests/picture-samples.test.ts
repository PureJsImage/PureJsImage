import sharp from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { convert } from '../src/convert/node.ts'
import { preview } from '../src/inspect/node.ts'
import { tiff } from './support/programs/files.ts'
import { readTiff } from './support/programs/read-values.ts'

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

it('keeps 12-bit OpenJPEG colors through conversion to PNG', async () => {
  const file = Buffer.from(
    'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAQAAwsHAAAAAAAPY29scgEAAAAAABAAAADFanAyY/9P/1EALwAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAAwsBAQsBAQsBAf9SAAwAAAABAQAEBAAB/1wABEBg/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAATQAB/5PP5DARZt2Ccq1kd/HMGXXf4FghZ/5FJ3r6EHmeu5CSCs0Hic4ulAdP3+BQIWfjkjGCVNluyiRVlERxA+Mo0Uz/2Q==',
    'base64',
  )
  const expected = [0, 1, 1024, 4095, 2048, 2].map((v) => Math.round((v * 65535) / 4095))
  for (const data of [
    (await openImage(file).pixels()).data,
    await pixels((await convert(file, { format: 'png' })).bytes),
  ])
    expect(Array.from(data.slice(0, 6), Number)).toEqual(expected)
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
  const panel = await sharp(look)
    .extract({ left: area.x, top: area.y, width: area.width, height: area.height })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer()
  expect(Array.from(panel.filter((_, i) => i % 3 === 0))).toEqual(shown)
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
