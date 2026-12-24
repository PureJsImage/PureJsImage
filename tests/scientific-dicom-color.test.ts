import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inspect, openImage } from '../src/index.ts'
import {
  dicomTag,
  explicitVrLittleEndianUid,
  jpegBaseline8BitUid,
  jpegLosslessSv1Uid,
  rleLosslessUid,
} from '../src/scientific/formats/dicom/constants.ts'
import { encodeRgbJpeg } from './dicom/jpeg-encode.ts'
import { encodeJpegLosslessGray } from './dicom/jpeg-lossless-encode.ts'
import {
  type DicomWriteElement,
  dicomEncapsulatedFragments,
  dicomIdentityElements,
  dicomTextBytes,
  dicomUInt16Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'
import { encodeDicomRleFrame } from './dicom/rle-encode.ts'

const folder = 'tests/fixtures/dicom/color'
const file = (name: string) => new Uint8Array(readFileSync(`${folder}/${name}.dcm`))
const saved: unknown = JSON.parse(readFileSync(`${folder}/pydicom.json`, 'utf8'))
const width = 18
const height = 10

/** The pixels that pydicom gives, written by tests/fixtures/dicom/make.py. */
function pydicom(name: string): Uint8Array {
  const text: unknown = saved && typeof saved === 'object' ? Object(saved)[name] : undefined
  if (typeof text !== 'string') throw new Error(`pydicom.json has no ${name}`)
  return new Uint8Array(Buffer.from(text, 'base64'))
}

/** Every number of a frame, 8-bit samples as bytes and 16-bit ones as little endian pairs. */
async function samples(input: Uint8Array, choice: Parameters<typeof openImage>[1] = {}) {
  const { data, components } = await openImage(input, { ...choice, stored: true }).pixels()
  expect(components.map(({ id }) => id)).toEqual(['red', 'green', 'blue'])
  if (data instanceof Uint8Array) return data
  if (!(data instanceof Uint16Array)) throw new Error('These samples have another type')
  return dicomUInt16Bytes(...data)
}

const difference = (a: Uint8Array, b: Uint8Array) => {
  expect(a.length).toBe(b.length)
  let worst = 0
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    const apart = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    worst = Math.max(worst, apart)
    sum += apart
  }
  return { worst, mean: sum / a.length }
}

const cut = (pixels: Uint8Array, x: number, y: number, w: number, h: number, bytes: number) =>
  Buffer.concat(
    Array.from({ length: h }, (_, row) => {
      const start = ((y + row) * width + x) * bytes
      return pixels.subarray(start, start + w * bytes)
    }),
  )

interface ColorFile {
  readonly interpretation?: string
  readonly planar?: number
  readonly rows?: number
  readonly columns?: number
  readonly bits?: 8 | 16
  readonly samples?: number
  readonly signed?: boolean
  readonly data?: Uint8Array
  readonly frame?: Uint8Array
  readonly syntax?: string
}

const colorFile = ({
  interpretation = 'RGB',
  planar = 0,
  rows = 2,
  columns = 2,
  bits = 8,
  samples: count = 3,
  signed = false,
  data = new Uint8Array(rows * columns * 3),
  frame,
  syntax = explicitVrLittleEndianUid,
}: ColorFile) => {
  const short = (tag: number, value: number): DicomWriteElement => ({
    tag,
    vr: 'US',
    value: dicomUInt16Bytes(value),
  })
  return writeDicomPart10({
    transferSyntax: 'explicit-vr-le',
    transferSyntaxUid: syntax,
    dataset: [
      ...dicomIdentityElements(),
      short(dicomTag.samplesPerPixel, count),
      {
        tag: dicomTag.photometricInterpretation,
        vr: 'CS',
        value: dicomTextBytes(interpretation),
      },
      short(dicomTag.planarConfiguration, planar),
      short(dicomTag.rows, rows),
      short(dicomTag.columns, columns),
      short(dicomTag.bitsAllocated, bits),
      short(dicomTag.bitsStored, bits),
      short(dicomTag.highBit, bits - 1),
      short(dicomTag.pixelRepresentation, signed ? 1 : 0),
      {
        tag: dicomTag.pixelData,
        vr: bits > 8 ? 'OW' : 'OB',
        ...(frame
          ? { fragments: dicomEncapsulatedFragments([[frame]], 'empty') }
          : { value: data }),
      },
    ],
  })
}

const problem = async (input: Uint8Array) => {
  const { status, message } = await inspect(input)
  return `${status} ${message}`
}

describe('DICOM color', () => {
  it.each([
    'planes',
    'ybr',
    'ybr-planes',
    'pairs',
    'deep-planes',
    'rle-ybr',
    'rle-deep',
    'j2k-rct',
    'j2k-rgb',
    'ht-rct',
  ])('gives the RGB of pydicom for %s', async (name) => {
    const input = file(name)
    const bytes = pydicom(name)
    const deep = name.includes('deep')
    const frameBytes = width * height * 3 * (deep ? 2 : 1)
    const frames = bytes.length / frameBytes
    const { datasets } = await inspect(input)
    expect(datasets[0]).toMatchObject({ width, height, sampleType: deep ? 'uint16' : 'uint8' })
    expect(datasets[0]?.components?.map(({ kind }) => kind)).toEqual(['red', 'green', 'blue'])
    for (let frame = 0; frame < frames; frame++) {
      const choice = frames > 1 ? { frame } : {}
      const whole = bytes.subarray(frame * frameBytes, (frame + 1) * frameBytes)
      expect(Buffer.compare(await samples(input, choice), whole)).toBe(0)
      // A region that starts and ends inside a pair of pixels.
      const region = { x: 3, y: 4, width: 10, height: 5 }
      const part = await samples(input, { ...choice, region })
      expect(Buffer.compare(part, cut(whole, 3, 4, 10, 5, deep ? 6 : 3))).toBe(0)
    }
  })

  // Each decoder rounds in its own way. The pixels themselves are far from the wrong color space.
  it.each(['jpeg-422', 'jpeg-rgb', 'jpeg-jfif', 'j2k-ict'])(
    'gives the RGB of pydicom for %s within the rounding of the codec',
    async (name) => {
      const { worst, mean } = difference(await samples(file(name)), pydicom(name))
      expect(worst).toBeLessThanOrEqual(2)
      expect(mean).toBeLessThan(0.1)
    },
  )

  it('shows color as it is, without a window or a range', async () => {
    const { data, sampleType } = await openImage(file('ybr-planes')).pixels()
    expect(sampleType).toBe('uint8')
    expect(Buffer.compare(new Uint8Array(data.buffer), pydicom('ybr-planes'))).toBe(0)
  })

  it('reads three components of JPEG Lossless', async () => {
    const rgb = Array.from({ length: 5 * 4 * 3 }, (_, i) => (i * 37) % 251)
    const frame = encodeJpegLosslessGray(5, 4, rgb, { components: 3 })
    const input = colorFile({ rows: 4, columns: 5, frame, syntax: jpegLosslessSv1Uid })
    expect([...(await samples(input))]).toEqual(rgb)
  })

  it('ignores a Planar Configuration of gray pixels', async () => {
    const input = colorFile({
      interpretation: 'MONOCHROME2',
      samples: 1,
      data: Uint8Array.of(1, 2, 3, 4),
    })
    const { data } = await openImage(input).pixels()
    expect([...data]).toEqual([1, 2, 3, 4])
  })

  it('refuses color that does not fit together before it reads pixels', async () => {
    const refusals: readonly (readonly [ColorFile, RegExp])[] = [
      [{ planar: 2 }, /Planar Configuration 2 is invalid/],
      [{ interpretation: 'YBR_FULL_422', columns: 3 }, /even Columns/],
      [{ interpretation: 'YBR_FULL_422', planar: 1 }, /Planar Configuration 0/],
      [{ interpretation: 'MONOCHROME2' }, /MONOCHROME2 does not fit Samples per Pixel 3/],
      [{ samples: 1 }, /RGB does not fit Samples per Pixel 1/],
      [{ samples: 4 }, /Samples per Pixel 4 is unsupported/],
      [{ interpretation: 'YBR_PARTIAL_420' }, /YBR_PARTIAL_420 is unsupported/],
      [{ interpretation: 'YBR_RCT' }, /YBR_RCT is unsupported in this transfer syntax/],
      [{ signed: true }, /signed color/],
      [
        { interpretation: 'YBR_FULL', bits: 16, data: new Uint8Array(24) },
        /YBR_FULL requires 8-bit/,
      ],
      [{ data: new Uint8Array(10) }, /10 bytes; 12 bytes are required/],
      [{ rows: 65535, columns: 65535, data: new Uint8Array(12) }, /limit-exceeded/],
    ]
    for (const [options, message] of refusals)
      expect(await problem(colorFile(options))).toMatch(message)
  })

  it('refuses compressed frames with another number of planes or components', async () => {
    const gray = encodeDicomRleFrame(Uint8Array.of(1, 2, 3, 4), 8, 2)
    await expect(samples(colorFile({ frame: gray, syntax: rleLosslessUid }))).rejects.toThrow(
      /segment count 1 does not match 3 byte planes/,
    )
    const jpeg = await encodeRgbJpeg(2, 2, new Uint8Array(12))
    const input = colorFile({
      interpretation: 'MONOCHROME2',
      samples: 1,
      frame: jpeg,
      syntax: jpegBaseline8BitUid,
    })
    await expect(openImage(input).pixels()).rejects.toThrow(/exactly one component/)
  })
})
