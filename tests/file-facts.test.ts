import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { convert } from '../src/convert/node.ts'
import { inspect, preview } from '../src/inspect/node.ts'
import type { CropOptions } from '../src/pipeline.ts'
import { dicomTag } from '../src/scientific/formats/dicom/constants.ts'
import {
  dicomIdentityElements,
  dicomMonochromePixelElements,
  dicomUInt16Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'
import { type SampleType, tiff } from './support/programs/files.ts'
import { readTiff } from './support/programs/read-values.ts'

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
