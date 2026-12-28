import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { applyRgbIcc, parseRgbIccTransform } from '../src/codecs/icc.ts'
import { createJpegCodec, jpegCodec } from '../src/codecs/jpeg.ts'
import { decodeJpegCoefficientImage, type ThumbnailDecoder } from '../src/codecs/jpeg-baseline.ts'
import { parseJpegCoefficientImage } from '../src/codecs/jpeg-coefficients.ts'
import { decodeThumbnail } from '../src/codecs/jpeg-thumbnail.ts'
import { convert, explainConvert } from '../src/convert/index.ts'
import { ImageError } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { createResizeTransform } from '../src/resize.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import {
  createTerminalRestartFixture,
  decodeTerminalFixture,
  paddedRestartFixture,
  verifyJpegTerminalRestart,
  withJpegTerminalSuffix,
} from './helpers/jpeg-terminal-restart.ts'
import { reusedSource } from './hostile-source.ts'
import {
  channelSwappingRgbProfile,
  constantGrayCmykProfile,
  rgbLutOnlyProfile,
} from './icc-fixtures.ts'
import { Image } from './image-library.ts'
import { baselineJpegFixtures } from './jpeg-compatibility-fixtures.ts'

type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

const progressiveJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQECQQJBAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wgARCAAYACADASIAAhEBAxEB/8QAGgABAAMAAwAAAAAAAAAAAAAAAAECBQQGB//EABYBAQEBAAAAAAAAAAAAAAAAAAABAv/aAAwDAQACEAMQAAAB8pJIaWandaGFOGL/AP/EABwQAAICAgMAAAAAAAAAAAAAAAAEAQIFEhQVIP/aAAgBAQABBQL01VPQ4adjrk5JxSpfFUg//8QAFBEBAAAAAAAAAAAAAAAAAAAAIP/aAAgBAwEBPwEf/8QAFhEAAwAAAAAAAAAAAAAAAAAAABAR/9oACAECAQE/AXT/xAAhEAABAwIHAQAAAAAAAAAAAAABAAIDIoEEEBIgM0JDkf/aAAgBAQAGPwLcw4Z82rsJBlx/CvQXVMsipmN2r//EACIQAAEBBgcAAAAAAAAAAAAAAAEAEBEgIXHhMUFRYYGRwf/aAAgBAQABPyGIEiZE7DmAEyiqPVpKdqKwJ4KMSW15f//aAAwDAQACAAMAAAAQ4/fC/8QAFxEBAQEBAAAAAAAAAAAAAAAAAQAREP/aAAgBAwEBPxCHTYef/8QAFhEBAQEAAAAAAAAAAAAAAAAAAQAR/9oACAECAQE/EJMctYV//8QAIBABAAIBAwUBAAAAAAAAAAAAAREhADFhsRAgQVGhwf/aAAgBAQABPxDtIkmY2xG2UIxRCV1mr8X0TmPcpcuMT3uReVlas0HjgxkIHp/T8Z//2Q==',
  'base64',
)

const rgbaImage = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Uint8Array => {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data.set(pixel(x, y), (y * width + x) * 4)
    }
  }
  return data
}

const encodedJpeg = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
  quality = 100,
): Uint8Array => jpeg.encode({ width, height, data: rgbaImage(width, height, pixel) }, quality).data

const jpegLuminanceSampling = (input: Uint8Array): number => {
  let offset = 2
  while (offset + 4 <= input.byteLength) {
    while (input[offset] === 0xff) offset += 1
    const marker = input[offset]
    offset += 1
    if (marker === 0xc0) {
      const sampling = input[offset + 9]
      if (sampling === undefined) throw new Error('JPEG frame is truncated')
      return sampling
    }
    const length = ((input[offset] ?? 0) << 8) | (input[offset + 1] ?? 0)
    if (length < 2) throw new Error('JPEG marker length is invalid')
    offset += length
  }
  throw new Error('JPEG baseline frame was not found')
}

interface JpegStructure {
  readonly componentCount: number
  readonly restartInterval: number
  readonly restartMarkers: readonly number[]
  readonly restartMarkerOffsets: readonly number[]
}

interface JpegScanDescription {
  readonly components: number
  readonly spectralStart: number
  readonly spectralEnd: number
  readonly successiveHigh: number
  readonly successiveLow: number
  readonly restartMarkers: readonly number[]
}

interface ProgressiveJpegStructure {
  readonly frameMarker: number
  readonly componentCount: number
  readonly huffmanTableMarkers: number
  readonly restartInterval: number
  readonly scans: readonly JpegScanDescription[]
}

const progressiveJpegStructure = (input: Uint8Array): ProgressiveJpegStructure => {
  let offset = 2
  let frameMarker = 0
  let componentCount = 0
  let huffmanTableMarkers = 0
  let restartInterval = 0
  const scans: JpegScanDescription[] = []
  while (offset + 1 < input.byteLength) {
    if (input[offset] !== 0xff) throw new Error('JPEG marker prefix is missing')
    while (input[offset] === 0xff) offset += 1
    const marker = input[offset] ?? 0
    offset += 1
    if (marker === 0xd9) break
    const length = ((input[offset] ?? 0) << 8) | (input[offset + 1] ?? 0)
    if (length < 2 || offset + length > input.byteLength) {
      throw new Error('JPEG marker length is invalid')
    }
    if (marker === 0xc0 || marker === 0xc2) {
      frameMarker = marker
      componentCount = input[offset + 7] ?? 0
    }
    if (marker === 0xdd) {
      restartInterval = ((input[offset + 2] ?? 0) << 8) | (input[offset + 3] ?? 0)
    }
    if (marker === 0xc4) huffmanTableMarkers += 1
    if (marker !== 0xda) {
      offset += length
      continue
    }

    const components = input[offset + 2] ?? 0
    const spectralOffset = offset + 3 + components * 2
    const successive = input[spectralOffset + 2] ?? 0
    offset += length
    const restartMarkers: number[] = []
    while (offset + 1 < input.byteLength) {
      if (input[offset] !== 0xff) {
        offset += 1
        continue
      }
      const markerOffset = offset
      while (input[offset] === 0xff) offset += 1
      const entropyMarker = input[offset] ?? 0
      if (entropyMarker === 0) {
        offset += 1
        continue
      }
      if (entropyMarker >= 0xd0 && entropyMarker <= 0xd7) {
        restartMarkers.push(entropyMarker)
        offset += 1
        continue
      }
      offset = markerOffset
      break
    }
    scans.push({
      components,
      spectralStart: input[spectralOffset] ?? 0,
      spectralEnd: input[spectralOffset + 1] ?? 0,
      successiveHigh: successive >>> 4,
      successiveLow: successive & 15,
      restartMarkers,
    })
  }
  return { frameMarker, componentCount, huffmanTableMarkers, restartInterval, scans }
}

const jpegStructure = (input: Uint8Array): JpegStructure => {
  let offset = 2
  let componentCount = 0
  let restartInterval = 0
  while (offset + 4 <= input.byteLength) {
    while (input[offset] === 0xff) offset += 1
    const marker = input[offset]
    offset += 1
    if (marker === 0xd9) break
    const length = ((input[offset] ?? 0) << 8) | (input[offset + 1] ?? 0)
    if (length < 2) throw new Error('JPEG marker length is invalid')
    if (marker === 0xc0) componentCount = input[offset + 7] ?? 0
    if (marker === 0xdd)
      restartInterval = ((input[offset + 2] ?? 0) << 8) | (input[offset + 3] ?? 0)
    if (marker === 0xda) {
      offset += length
      break
    }
    offset += length
  }
  const restartMarkers: number[] = []
  const restartMarkerOffsets: number[] = []
  while (offset + 1 < input.byteLength) {
    if (input[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = input[offset + 1] ?? 0
    offset += 2
    if (marker === 0) continue
    if (marker >= 0xd0 && marker <= 0xd7) {
      restartMarkers.push(marker)
      restartMarkerOffsets.push(offset - 2)
    } else if (marker === 0xd9) break
  }
  return { componentCount, restartInterval, restartMarkers, restartMarkerOffsets }
}

const withOrientation = (input: Uint8Array, orientation: Orientation): Uint8Array => {
  const payload = Uint8Array.of(
    0x45,
    0x78,
    0x69,
    0x66,
    0,
    0,
    0x49,
    0x49,
    0x2a,
    0,
    8,
    0,
    0,
    0,
    1,
    0,
    0x12,
    0x01,
    3,
    0,
    1,
    0,
    0,
    0,
    orientation,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  )
  const segment = new Uint8Array(payload.byteLength + 4)
  segment.set([0xff, 0xe1, 0, payload.byteLength + 2], 0)
  segment.set(payload, 4)
  const output = new Uint8Array(input.byteLength + segment.byteLength)
  output.set(input.subarray(0, 2), 0)
  output.set(segment, 2)
  output.set(input.subarray(2), 2 + segment.byteLength)
  return output
}

const writeSignature = (data: Uint8Array, offset: number, value: string): void => {
  for (let index = 0; index < value.length; index += 1) {
    data[offset + index] = value.charCodeAt(index)
  }
}

const withIccProfile = (input: Uint8Array, profile: Uint8Array): Uint8Array => {
  const name = Uint8Array.from('ICC_PROFILE\0', (character) => character.charCodeAt(0))
  const payload = new Uint8Array(name.byteLength + 2 + profile.byteLength)
  payload.set(name)
  payload.set([1, 1], name.byteLength)
  payload.set(profile, name.byteLength + 2)
  const segment = new Uint8Array(payload.byteLength + 4)
  segment.set([0xff, 0xe2, (payload.byteLength + 2) >>> 8, (payload.byteLength + 2) & 0xff])
  segment.set(payload, 4)
  const output = new Uint8Array(input.byteLength + segment.byteLength)
  output.set(input.subarray(0, 2))
  output.set(segment, 2)
  output.set(input.subarray(2), 2 + segment.byteLength)
  return output
}

const withAdobeTransform = (input: Uint8Array, transform: 0 | 1 | 2): Uint8Array => {
  const payload = Uint8Array.of(0x41, 0x64, 0x6f, 0x62, 0x65, 0, 0, 100, 0, 0, 0, transform)
  const segment = new Uint8Array(payload.byteLength + 4)
  segment.set([0xff, 0xee, 0, payload.byteLength + 2])
  segment.set(payload, 4)
  const output = new Uint8Array(input.byteLength + segment.byteLength)
  output.set(input.subarray(0, 2))
  output.set(segment, 2)
  output.set(input.subarray(2), 2 + segment.byteLength)
  return output
}

const withProgressiveFrameMarker = (input: Uint8Array): Uint8Array => {
  const output = Uint8Array.from(input)
  for (let offset = 0; offset + 1 < output.byteLength; offset += 1) {
    if (output[offset] === 0xff && output[offset + 1] === 0xc0) {
      output[offset + 1] = 0xc2
      return output
    }
  }
  throw new Error('Generated JPEG did not contain a baseline frame marker')
}

const jpegMarkerOffset = (input: Uint8Array, marker: number): number => {
  for (let offset = 2; offset + 1 < input.byteLength; offset += 1) {
    if (input[offset] === 0xff && input[offset + 1] === marker) return offset
  }
  throw new Error(`Generated JPEG did not contain marker 0x${marker.toString(16)}`)
}

const insertJpegBytes = (input: Uint8Array, offset: number, inserted: Uint8Array): Uint8Array => {
  const output = new Uint8Array(input.byteLength + inserted.byteLength)
  output.set(input.subarray(0, offset))
  output.set(inserted, offset)
  output.set(input.subarray(offset), offset + inserted.byteLength)
  return output
}

const jpegApplicationSegment = (marker: 0xe1 | 0xe2, payload: Uint8Array): Uint8Array => {
  const length = payload.byteLength + 2
  const segment = new Uint8Array(payload.byteLength + 4)
  segment.set([0xff, marker, length >>> 8, length & 0xff])
  segment.set(payload, 4)
  return segment
}

const ultraHdrXmpSegment = (): Uint8Array => {
  const header = 'http://ns.adobe.com/xap/1.0/\0'
  const xml =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" hdrgm:Version="1.0"/></rdf:RDF></x:xmpmeta>'
  return jpegApplicationSegment(0xe1, new TextEncoder().encode(header + xml))
}

const mpfSegment = (
  primaryBytes: number,
  secondaryBytes: number,
  secondaryOffset: number,
): Uint8Array => {
  const payload = new Uint8Array(86)
  const view = new DataView(payload.buffer)
  writeSignature(payload, 0, 'MPF\0')
  writeSignature(payload, 4, 'MM')
  view.setUint16(6, 42, false)
  view.setUint32(8, 8, false)
  view.setUint16(12, 3, false)
  let entry = 14
  view.setUint16(entry, 0xb000, false)
  view.setUint16(entry + 2, 7, false)
  view.setUint32(entry + 4, 4, false)
  writeSignature(payload, entry + 8, '0100')
  entry += 12
  view.setUint16(entry, 0xb001, false)
  view.setUint16(entry + 2, 4, false)
  view.setUint32(entry + 4, 1, false)
  view.setUint32(entry + 8, 2, false)
  entry += 12
  view.setUint16(entry, 0xb002, false)
  view.setUint16(entry + 2, 7, false)
  view.setUint32(entry + 4, 32, false)
  view.setUint32(entry + 8, 50, false)
  view.setUint32(50, 0, false)
  view.setUint32(54, 0x2003_0000, false)
  view.setUint32(58, primaryBytes, false)
  view.setUint32(62, 0, false)
  view.setUint32(70, 0, false)
  view.setUint32(74, secondaryBytes, false)
  view.setUint32(78, secondaryOffset, false)
  return jpegApplicationSegment(0xe2, payload)
}

const ultraHdrJpeg = (primary: Uint8Array, gainMap: Uint8Array): Uint8Array => {
  const xmp = ultraHdrXmpSegment()
  const provisionalMpf = mpfSegment(0, gainMap.byteLength, 0)
  const primaryBytes = primary.byteLength + xmp.byteLength + provisionalMpf.byteLength
  const tiffOffset = 2 + xmp.byteLength + 8
  const mpf = mpfSegment(primaryBytes, gainMap.byteLength, primaryBytes - tiffOffset)
  const output = new Uint8Array(primaryBytes + gainMap.byteLength)
  output.set(primary.subarray(0, 2))
  output.set(xmp, 2)
  output.set(mpf, 2 + xmp.byteLength)
  output.set(primary.subarray(2), 2 + xmp.byteLength + mpf.byteLength)
  output.set(gainMap, primaryBytes)
  return output
}

const expectCorruptJpegRejection = async (input: Uint8Array): Promise<void> => {
  try {
    await (await Image.open(input)).png().toBuffer()
    throw new Error('Corrupt JPEG unexpectedly decoded')
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ImageError)
    if (error instanceof ImageError) {
      expect(['INVALID_INPUT', 'TRUNCATED_INPUT']).toContain(error.code)
    }
  }
}

const collectRgb = async (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
): Promise<Uint8Array> => {
  const output = new Uint8Array(width * height * 3)
  for await (const block of blocks) {
    expect(block.format).toBe('rgb8')
    for (let y = 0; y < block.height; y += 1) {
      const source = y * block.stride
      const target = ((block.y + y) * width + block.x) * 3
      output.set(block.data.subarray(source, source + block.width * 3), target)
    }
    block.release?.()
  }
  return output
}

const decodeRgb = async (
  input: Uint8Array,
  scaleDenominator: 1 | 2 | 4 | 8,
  codec = jpegCodec,
): Promise<{ readonly width: number; readonly height: number; readonly data: Uint8Array }> => {
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  const width = Math.ceil(decoder.width / scaleDenominator)
  const height = Math.ceil(decoder.height / scaleDenominator)
  const data = await collectRgb(decoder.decode({ width, height, scaleDenominator }), width, height)
  return { width, height, data }
}

/** A gray JPEG that repeats the same coded blocks. Each string holds the bits of one block. */
const repeatedBlocksJpeg = (
  columns: number,
  rows: number,
  blocks: readonly string[],
): Uint8Array => {
  const bytes = [0xff, 0xd8]
  const segment = (marker: number, ...data: readonly number[]) =>
    bytes.push(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data)
  const [width, height] = [columns * 8, rows * 8]
  segment(0xdb, 0, ...Array<number>(64).fill(8))
  segment(0xc0, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0)
  // DC sizes: 0 is 0, 10 is 3, 110000000 is 11
  segment(0xc4, 0x00, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 3, 11)
  // AC symbols: 00 ends a block, 01 skips 16, 10 is 0/1, 110 is 0/15, 1110 is 15/1
  segment(0xc4, 0x10, 0, 3, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00, 0xf0, 0x01, 0x0f, 0xf1)
  segment(0xda, 1, 1, 0x00, 0, 63, 0)
  const count = columns * rows
  let bits = ''
  for (let i = 0; i < count; i++) {
    bits += blocks[i % blocks.length]
    if (i === count - 1) bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
    const whole = bits.length - (bits.length % 8)
    for (let at = 0; at < whole; at += 8) {
      const value = Number.parseInt(bits.slice(at, at + 8), 2)
      bytes.push(value)
      if (value === 0xff) bytes.push(0)
    }
    bits = bits.slice(whole)
  }
  return Uint8Array.from([...bytes, 0xff, 0xd9])
}

const expectProgressiveThumbnails = async (
  input: Uint8Array,
  sampling: '420' | '422' | '444',
): Promise<void> => {
  const image = await Image.open(input)
  const dense = await parseJpegCoefficientImage(
    new MemorySource(input),
    defaultImageLimits,
    1 << 20,
  )
  if (!dense) throw new Error('Missing progressive coefficients')
  for (const scale of [2, 4, 8] as const) {
    const width = dense.width / scale
    const height = dense.height / scale
    const region = { x: 0, y: 0, width, height }
    const data = await collectRgb(
      decodeJpegCoefficientImage({ ...dense, matchChroma: sampling === '420' }, region, scale),
      width,
      height,
    )
    // Only 4:2:2 still needs extra luma samples to preserve the chroma grid.
    const target = { width: sampling === '422' ? Math.floor(width / 2) : width }
    const expected =
      sampling === '422'
        ? (await Image.fromRaw(data, { width, height, format: 'rgb8' }).resize(target).toRaw()).data
        : data
    if (!(expected instanceof Uint8Array)) throw new Error('Expected an 8-bit JPEG thumbnail')
    const thumbnail = await image.resize(target).png().toBuffer()
    const actual = await sharp(thumbnail).removeAlpha().raw().toBuffer()
    expect(actual.equals(expected)).toBe(true)
  }
}

const fullResolutionResize = async (
  input: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> => {
  const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  const resize = createResizeTransform(decoder.width, decoder.height, decoder.pixelFormat, {
    width,
    height,
    fit: 'fill',
  })
  return collectRgb(resize.apply(decoder.decode()), width, height)
}

const meanAbsoluteError = (first: Uint8Array, second: Uint8Array): number => {
  expect(first.byteLength).toBe(second.byteLength)
  let error = 0
  for (let index = 0; index < first.byteLength; index += 1) {
    error += Math.abs((first[index] ?? 0) - (second[index] ?? 0))
  }
  return error / first.byteLength
}

const scaledBaselineCases = ([2, 4, 8] as const).flatMap((scaleDenominator) =>
  Object.entries(baselineJpegFixtures).map(([name, base64]) => ({
    name,
    base64,
    scaleDenominator,
  })),
)

const sourceCoordinate = (
  x: number,
  y: number,
  width: number,
  height: number,
  orientation: Orientation,
): readonly [number, number] => {
  if (orientation === 2) return [width - 1 - x, y]
  if (orientation === 3) return [width - 1 - x, height - 1 - y]
  if (orientation === 4) return [x, height - 1 - y]
  if (orientation === 5) return [y, x]
  if (orientation === 6) return [y, height - 1 - x]
  if (orientation === 7) return [width - 1 - y, height - 1 - x]
  if (orientation === 8) return [width - 1 - y, x]
  return [x, y]
}

describe('JPEG pixel pipeline', () => {
  it.each(scaledBaselineCases)(
    'decodes baseline $name with a native 1/$scaleDenominator IDCT',
    async ({ base64, scaleDenominator }) => {
      const input = Buffer.from(base64, 'base64')
      const scaled = await decodeRgb(input, scaleDenominator)
      const reference = await fullResolutionResize(input, scaled.width, scaled.height)
      expect(meanAbsoluteError(scaled.data, reference)).toBeLessThan(64)
    },
  )

  it.each([2, 4, 8] as const)(
    'decodes progressive JPEG coefficients with a native 1/%i IDCT',
    async (scaleDenominator) => {
      const scaled = await decodeRgb(progressiveJpeg, scaleDenominator)
      const reference = await fullResolutionResize(progressiveJpeg, scaled.width, scaled.height)
      expect(meanAbsoluteError(scaled.data, reference)).toBeLessThan(24)
    },
  )

  it('preserves progressive refinement zero runs across both halves of a block', async () => {
    const input = await readFile(
      'benchmark/corpus/files/jpeg-reference/generated-progressive-zrl.jpg',
    )
    await expectProgressiveThumbnails(input, '420')
  })

  it.each(['420', '422', '444'] as const)(
    'matches dense progressive decode at every thumbnail scale with %s sampling and restarts',
    async (chromaSubsampling) => {
      const pixels = Buffer.alloc(72 * 56 * 3)
      for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37) ^ ((i >> 3) * 71)
      const source = await Image.open(Buffer.concat([Buffer.from('P6\n72 56\n255\n'), pixels]))
      const input = await source
        .jpeg({ progressive: true, quality: 96, chromaSubsampling, restartInterval: 3 })
        .toBuffer()
      await expectProgressiveThumbnails(input, chromaSubsampling)
    },
  )

  it.each([false, true])(
    'preserves 4:2:2 chroma across odd crops and the padded right edge (progressive=%s)',
    async (progressive) => {
      const pixels = Buffer.alloc(35 * 19 * 3)
      for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37) ^ ((i >> 3) * 71)
      const image = await Image.open(Buffer.concat([Buffer.from('P6\n35 19\n255\n'), pixels]))
      const input = await image
        .jpeg({ quality: 93, chromaSubsampling: '422', progressive })
        .toBuffer()
      const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
      if (!decoder) throw new Error('JPEG decoder is unavailable')
      for (const [scaleDenominator, x, y, width, height, digest] of [
        [1, 1, 3, 33, 13, '3bef932b3271163de1039e0fb74f943830454ef406123c074453ddaf1ac65233'],
        [2, 0, 0, 18, 10, '5fa61eb90fc89884aa3b173e2e8dfee7d333e5a709a178a740013077361401ce'],
        [2, 1, 1, 17, 9, '7e0d480f15e564c3f2d9481715078c787f10fdc40145bf2e834af18f24e5b8fb'],
        [2, 17, 2, 1, 8, '9bc482e402ca725c9ae0b45eea007853047de64c7ba3e30914a5eb662d2c367d'],
      ] as const) {
        const rgb = await collectRgb(
          decoder.decode({ x, y, width, height, scaleDenominator }),
          width,
          height,
        )
        expect(createHash('sha256').update(rgb).digest('hex')).toBe(digest)
      }
    },
  )

  it.each([false, true])(
    'preserves full-size 4:2:0 RGB for flat and textured blocks (progressive=%s)',
    async (progressive) => {
      const pixels = Buffer.alloc(65 * 49 * 3)
      for (let y = 0; y < 49; y++) {
        for (let x = 0; x < 65; x++) {
          const i = (y * 65 + x) * 3
          pixels[i] = x < 16 ? 31 : x < 32 ? 255 : x * 67 + y * 83
          pixels[i + 1] = x < 16 ? 31 : x < 32 ? 0 : x * 11 + y * 47
          pixels[i + 2] = x < 16 ? 31 : x < 32 ? 0 : x * 43 + y * 13
        }
      }
      const image = await Image.open(Buffer.concat([Buffer.from('P6\n65 49\n255\n'), pixels]))
      const input = await image
        .jpeg({ quality: 93, chromaSubsampling: '420', progressive, restartInterval: 3 })
        .toBuffer()
      const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
      if (!decoder) throw new Error('JPEG decoder is unavailable')
      for (const [x, y, width, height, digest] of [
        [0, 0, 65, 49, '921d2a3b979cb8a17676ecbc74437aafdacc282f6c694c6b72cf8deba8a87f67'],
        [1, 3, 63, 45, '21452113a80811702fdba8181a4992c418433489e8ebcb87c0eb5032296b16c3'],
        [64, 1, 1, 47, '7a83e5445706b59683cc2dd08c529552f993b4d815bd1872d9ddfc0eb18f53d9'],
      ] as const) {
        const rgb = await collectRgb(decoder.decode({ x, y, width, height }), width, height)
        expect(createHash('sha256').update(rgb).digest('hex')).toBe(digest)
      }
    },
  )

  it('resumes progressive entropy decoding after a large comment between scans', async () => {
    const sos = Buffer.from([0xff, 0xda])
    const firstScan = progressiveJpeg.indexOf(sos)
    const secondScan = progressiveJpeg.indexOf(sos, firstScan + sos.length)
    expect(secondScan).toBeGreaterThan(firstScan)
    const comment = Buffer.alloc(65_537)
    comment.set([0xff, 0xfe, 0xff, 0xff])
    const input = Buffer.concat([
      progressiveJpeg.subarray(0, secondScan),
      comment,
      progressiveJpeg.subarray(secondScan),
    ])
    expect(await decodeRgb(input, 2)).toEqual(await decodeRgb(progressiveJpeg, 2))
  })

  it.each([
    [1, 1, 15, 11, '1838ee8b7de59f97b8948c07a0a3109003a57837ac3600bca2fa5d20b6ab6a2c'],
    [2, 0, 13, 12, '1d287bc0e26fd7ae77018f5fe40522c160c3095cb2b8c0944262643429ffc679'],
    [16, 1, 1, 12, '5edc4a6cc49a884f3779f2adbced37576845ad22978d60258c88231f63404579'],
  ] as const)(
    'preserves full-resolution baseline 4:2:0 pixels at crop (%i, %i, %i, %i)',
    async (x, y, width, height, digest) => {
      const decoder = await jpegCodec.createDecoder?.(
        new MemorySource(Buffer.from(baselineJpegFixtures['4:2:0'], 'base64')),
        defaultImageLimits,
      )
      if (!decoder) throw new Error('JPEG decoder is unavailable')
      const pixels = await collectRgb(decoder.decode({ x, y, width, height }), width, height)
      expect(createHash('sha256').update(pixels).digest('hex')).toBe(digest)
    },
  )

  it.each([
    [1, 1, 15, 11, 'a6cf7743397a911370f396e1b64d5be8043cf68a828280de7396301b416776af'],
    [2, 0, 13, 12, '73455d16dfbe397a3f4ec1d072e8769b10027323643cf828ffb0c12905aecdb5'],
    [15, 0, 1, 12, '2f4112858fe873c5250282f11d00c29a53e7b1c9a15800f5ad05055027dad32d'],
  ] as const)(
    'preserves scaled progressive 4:2:0 chroma at crop (%i, %i, %i, %i)',
    async (x, y, width, height, digest) => {
      const decoder = await jpegCodec.createDecoder?.(
        new MemorySource(progressiveJpeg),
        defaultImageLimits,
      )
      if (!decoder) throw new Error('JPEG decoder is unavailable')
      const pixels = await collectRgb(
        decoder.decode({ x, y, width, height, scaleDenominator: 2 }),
        width,
        height,
      )
      expect(createHash('sha256').update(pixels).digest('hex')).toBe(digest)
    },
  )

  it.each([
    ['4:4:4', 2, '0ab62284b96d1e8fdaa0f1e7ae146b9fbdc1d6cf2b93d47f3d053f529780d508'],
    ['4:4:4', 4, 'ec414ed13040046e20ac8eb112461241a4d92a2901b3d21d8560ca4e02c2e718'],
    ['4:4:4', 8, 'b292786ab33f921f23c529f9303949f61c663ea30a8dbedb1bc7093dcad7bdbe'],
    ['4:2:0', 2, '222da081f707eeed276111594dfb5fb691e26557c6c7d7c57fd2064254983e99'],
    ['4:2:0', 4, '2f11d3210107f1f884419d0c9838fed43ed7c0f3ef08510aa1f064c53b2a2402'],
    ['4:2:0', 8, '21b5387f6207d8442a1ee16f5c8d401d5414d2ace422af34e57412888b361015'],
    ['grayscale', 2, '69f289ee964e49d837ac958bced16e49c788c8f2090f0d22960b4082164e8af2'],
    ['grayscale', 4, '3b63f3913b72f3c795334bbd87406596a373de998bb79177ec7866bae95b2b13'],
    ['grayscale', 8, '2f2a12ed1381e2d26ad8e359bb21263d03b02f1db0d84190dc6702aef334d9c8'],
    ['restart', 2, '99e79b4bd03a15ab784374886435dadf4528918934c39e8f05d5bb8b505e973a'],
    ['restart', 4, '4ceb9473fac403daf7ffa41d2f516bcd7297d2a857978d47484624c792fbd0a7'],
    ['restart', 8, 'd51d4a9fd0e3db2c1218e9460a44fc3d8acfcd7e74b4df8b4d21e0aa7c95ed14'],
  ] as const)(
    'keeps exact scaled %s 1/%i pixels after unused-AC skip',
    async (name, scaleDenominator, digest) => {
      const scaled = await decodeRgb(
        Buffer.from(baselineJpegFixtures[name], 'base64'),
        scaleDenominator,
      )
      expect(createHash('sha256').update(scaled.data).digest('hex')).toBe(digest)
    },
  )

  it('reads a large baseline scan once when the source reuses its page', async () => {
    const file = await readFile('benchmark/agent-tasks/inputs/geyser.jpg')
    const source = reusedSource(file, new Uint8Array(262_144))
    let next = 0
    const image = await Image.open({
      size: file.length,
      async read(offset, length) {
        expect(offset).toBe(next)
        next += length
        return source.read(offset, length)
      },
    })
    const bytes = await image.resize({ width: 800 }).jpeg().toUint8Array()
    expect(next).toBe(file.length)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      'b644bf9ddbc0aaf52de66fc948a63cc075d098e911c47037b1865cb662d3aa9d',
    )
  })

  it('keeps 2x2 chroma in the fast 1/8 reader across entropy refills', async () => {
    const input = await readFile('benchmark/agent-tasks/inputs/geyser.jpg')
    const recipe = { format: 'jpeg', width: 600, quality: 80 } as const
    const plan = await explainConvert(input, recipe, { maxManagedBytes: 1 })
    expect(plan.reads.scaleDenominator).toBe(8)
    if (!plan.managedMemory?.requiredBytes) throw Error('Missing memory plan')
    const bounded = await convert(input, recipe, {
      maxManagedBytes: plan.managedMemory.requiredBytes,
    })
    const fast = await convert(input, recipe)
    expect(Buffer.from(fast.bytes).equals(bounded.bytes)).toBe(true)
  })

  it('keeps exact 1/8 baseline pixels across entropy buffer refills', async () => {
    const input = await readFile('benchmark/corpus/files/hdr-surgery-synthetic-12mp.jpg')
    const { data } = await decodeRgb(input, 8)
    expect(createHash('sha256').update(data).digest('hex')).toBe(
      'aa06bf94f3ea2839e426cb75399e4ae5fb494d7b7f550ce2f953c3dfa2c87ad2',
    )
    await expect(decodeRgb(input.subarray(0, input.length / 2), 8)).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it('matches the regular 1/8 decoder however a block ends', async () => {
    let handled = 0
    const counted: ThumbnailDecoder = async function* (...args) {
      const first = yield* decodeThumbnail(...args)
      handled += first
      return first
    }
    const one = '101'
    const blocks = [
      // 63 coefficients leave no room for an end marker
      `0${one.repeat(63)}`,
      `10111${'01'.repeat(3)}${one.repeat(15)}`,
      // The last run of zeros may go past the block
      `10000${'01'.repeat(4)}`,
      // Differences of 1500 and -1500 need more than 16 bits with their code
      '1100000001011101110000',
      `11000000001000100011110${'1'.repeat(15)}00`,
    ]
    const large = repeatedBlocksJpeg(256, 136, blocks)
    const { data } = await decodeRgb(large, 8, createJpegCodec(counted))
    expect(data).toEqual((await decodeRgb(large, 8, createJpegCodec())).data)
    expect(handled).toBeGreaterThan(30_000)

    // A coefficient cannot go past the block
    const invalid = repeatedBlocksJpeg(256, 136, [`0${'01'.repeat(3)}11101`])
    for (const codec of [jpegCodec, createJpegCodec()])
      await expect(decodeRgb(invalid, 8, codec)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    // Building the lookup tables would slow a small image down
    handled = 0
    await decodeRgb(repeatedBlocksJpeg(128, 128, blocks), 8, createJpegCodec(counted))
    expect(handled).toBe(0)
  })

  it('crops past the first restart marker without changing pixels', async () => {
    const input = encodedJpeg(48, 40, (x, y) => [x * 5, y * 6, (x + y) * 3, 255])
    const withRestarts = await (await Image.open(input))
      .jpeg({ quality: 92, chromaSubsampling: '444', restartInterval: 2 })
      .toBuffer()
    const decoder = await jpegCodec.createDecoder?.(
      new MemorySource(withRestarts),
      defaultImageLimits,
    )
    const fullDecoder = await jpegCodec.createDecoder?.(
      new MemorySource(withRestarts),
      defaultImageLimits,
    )
    if (!decoder || !fullDecoder) throw new Error('JPEG decoder is unavailable')
    const crop = { x: 8, y: 16, width: 24, height: 16 }
    const cropped = await collectRgb(decoder.decode(crop), crop.width, crop.height)
    const full = await collectRgb(fullDecoder.decode(), fullDecoder.width, fullDecoder.height)
    const expected = new Uint8Array(crop.width * crop.height * 3)
    for (let y = 0; y < crop.height; y += 1) {
      const source = ((crop.y + y) * fullDecoder.width + crop.x) * 3
      expected.set(full.subarray(source, source + crop.width * 3), y * crop.width * 3)
    }
    expect(cropped).toEqual(expected)
  })

  it('retains decoder blocks unless their typed storage is explicitly released', async () => {
    const input = encodedJpeg(32, 32, (x, y) => [x * 7, y * 5, (x + y) * 3, 255])
    const retainedDecoder = await jpegCodec.createDecoder?.(
      new MemorySource(input),
      defaultImageLimits,
    )
    if (!retainedDecoder) throw new Error('JPEG decoder is unavailable')
    const retainedBlocks: PixelBlock[] = []
    let firstSnapshot: Uint8Array | undefined
    for await (const block of retainedDecoder.decode()) {
      retainedBlocks.push(block)
      firstSnapshot ??= Uint8Array.from(block.data)
    }
    expect(retainedBlocks.length).toBeGreaterThan(1)
    expect(retainedBlocks[0]?.data).toEqual(firstSnapshot)
    expect(new Set(retainedBlocks.map((block) => block.data.buffer)).size).toBe(
      retainedBlocks.length,
    )

    const recyclingDecoder = await jpegCodec.createDecoder?.(
      new MemorySource(input),
      defaultImageLimits,
    )
    if (!recyclingDecoder) throw new Error('JPEG decoder is unavailable')
    const buffers: ArrayBufferLike[] = []
    for await (const block of recyclingDecoder.decode()) {
      buffers.push(block.data.buffer)
      expect(block.release).toBeTypeOf('function')
      block.release?.()
    }
    expect(buffers).toHaveLength(retainedBlocks.length)
    expect(new Set(buffers).size).toBe(1)
  })

  it.each(Object.entries(baselineJpegFixtures))(
    'decodes baseline %s input consistently with the development oracle',
    async (name, base64) => {
      const input = Buffer.from(base64, 'base64')
      const reference =
        name === 'cmyk' || name === 'ycck'
          ? jpeg.decode(input, {
              useTArray: true,
              formatAsRGBA: false,
              tolerantDecoding: false,
            })
          : await sharp(input)
              .removeAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true })
              .then(({ data, info }) => ({ data, width: info.width, height: info.height }))
      const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())

      expect({ width: output.width, height: output.height }).toEqual({
        width: reference.width,
        height: reference.height,
      })
      for (let pixel = 0; pixel < output.width * output.height; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          expect(
            Math.abs(
              (output.data[pixel * 4 + channel] ?? 0) - (reference.data[pixel * 3 + channel] ?? 0),
            ),
          ).toBeLessThanOrEqual(3)
        }
      }
    },
  )

  it('applies embedded RGB matrix/TRC and CMYK LUT profiles to sRGB output', async () => {
    const rgbInput = Buffer.from(baselineJpegFixtures['4:4:4'], 'base64')
    const rgbReference = PNG.sync.read(await (await Image.open(rgbInput)).png().toBuffer())
    const swapped = PNG.sync.read(
      await (await Image.open(withIccProfile(rgbInput, channelSwappingRgbProfile())))
        .png()
        .toBuffer(),
    )
    for (let pixel = 0; pixel < swapped.width * swapped.height; pixel += 1) {
      const offset = pixel * 4
      expect(
        Math.abs((swapped.data[offset] ?? 0) - (rgbReference.data[offset + 2] ?? 0)),
      ).toBeLessThanOrEqual(4)
      expect(
        Math.abs((swapped.data[offset + 1] ?? 0) - (rgbReference.data[offset + 1] ?? 0)),
      ).toBeLessThanOrEqual(4)
      expect(
        Math.abs((swapped.data[offset + 2] ?? 0) - (rgbReference.data[offset] ?? 0)),
      ).toBeLessThanOrEqual(4)
    }

    const cmykInput = Buffer.from(baselineJpegFixtures.cmyk, 'base64')
    const cmyk = PNG.sync.read(
      await (await Image.open(withIccProfile(cmykInput, constantGrayCmykProfile())))
        .png()
        .toBuffer(),
    )
    for (let pixel = 0; pixel < cmyk.width * cmyk.height; pixel += 1) {
      const offset = pixel * 4
      for (let channel = 0; channel < 3; channel += 1) {
        expect(cmyk.data[offset + channel]).toBeGreaterThanOrEqual(187)
        expect(cmyk.data[offset + channel]).toBeLessThanOrEqual(189)
      }
    }
  })

  it('applies RGB v4 mAB A2B0 LUT profiles to sRGB output', async () => {
    const input = Buffer.from(baselineJpegFixtures['4:4:4'], 'base64')
    const [reference, profiled] = await Promise.all([
      (await Image.open(input)).png().toBuffer(),
      (await Image.open(withIccProfile(input, rgbLutOnlyProfile()))).png().toBuffer(),
    ])
    const referencePixels = PNG.sync.read(reference)
    const profiledPixels = PNG.sync.read(profiled)

    expect(profiledPixels.width).toBe(referencePixels.width)
    expect(profiledPixels.height).toBe(referencePixels.height)
    expect(meanAbsoluteError(profiledPixels.data, referencePixels.data)).toBeLessThan(1)
    const offsetPixels = ([0, 1, 2] as const).map((axis) => {
      const offsets: [number, number, number] = [0, 0, 0]
      offsets[axis] = 0.01
      const pixel = Uint8Array.of(0, 0, 0)
      applyRgbIcc(pixel, parseRgbIccTransform(rgbLutOnlyProfile(offsets)))
      return Array.from(pixel)
    })
    expect(offsetPixels).toEqual([
      [71, 0, 5],
      [0, 55, 0],
      [0, 2, 47],
    ])
  })

  it.each([
    ['ycbcr', 'with', false],
    ['rgb', 'without', false],
    ['ycbcr', 'with', true],
    ['rgb', 'without', true],
  ] as const)(
    'reads %s from an Adobe RGB marker %s a JFIF marker, as libjpeg does (progressive=%s)',
    async (colorSpace, jfif, progressive) => {
      const source = progressive
        ? progressiveJpeg
        : Buffer.from(baselineJpegFixtures['4:4:4'], 'base64')
      expect(source.readUInt16BE(2)).toBe(0xffe0)
      const plain =
        jfif === 'with'
          ? source
          : Buffer.concat([source.subarray(0, 2), source.subarray(4 + source.readUInt16BE(4))])
      const input = withAdobeTransform(plain, 0)
      const reference = await sharp(input).removeAlpha().raw().toBuffer()
      expect(reference.equals(await sharp(source).removeAlpha().raw().toBuffer())).toBe(
        jfif === 'with',
      )
      const image = await Image.open(input)
      await expect(image.metadata()).resolves.toMatchObject({ colorSpace })
      const output = PNG.sync.read(await image.png().toBuffer())
      for (let pixel = 0; pixel < output.width * output.height; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          expect(
            Math.abs(
              (output.data[pixel * 4 + channel] ?? 0) - (reference[pixel * 3 + channel] ?? 0),
            ),
          ).toBeLessThanOrEqual(3)
        }
      }
    },
  )

  it('decodes a multi-scan progressive JPEG consistently with the development oracle', async () => {
    const reference = await sharp(progressiveJpeg)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
      .then(({ data, info }) => ({ data, width: info.width, height: info.height }))
    const output = PNG.sync.read(await (await Image.open(progressiveJpeg)).png().toBuffer())

    expect({ width: output.width, height: output.height }).toEqual({ width: 32, height: 24 })
    for (let pixel = 0; pixel < output.width * output.height; pixel += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        expect(
          Math.abs(
            (output.data[pixel * 4 + channel] ?? 0) - (reference.data[pixel * 3 + channel] ?? 0),
          ),
        ).toBeLessThanOrEqual(3)
      }
    }
  })

  it('executes all EXIF orientation values before encoding', async () => {
    const width = 16
    const height = 8
    const input = encodedJpeg(width, height, (x, y) => [x * 13, y * 29, x * 7 + y * 11, 255])
    const reference = jpeg.decode(input, {
      useTArray: true,
      formatAsRGBA: false,
      tolerantDecoding: false,
    })

    for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
      const output = PNG.sync.read(
        await (await Image.open(withOrientation(input, orientation))).autoOrient().png().toBuffer(),
      )
      const outputWidth = orientation >= 5 ? height : width
      const outputHeight = orientation >= 5 ? width : height
      expect({ width: output.width, height: output.height }).toEqual({
        width: outputWidth,
        height: outputHeight,
      })
      for (let y = 0; y < outputHeight; y += 1) {
        for (let x = 0; x < outputWidth; x += 1) {
          const [sourceX, sourceY] = sourceCoordinate(x, y, width, height, orientation)
          const source = (sourceY * width + sourceX) * 3
          const target = (y * outputWidth + x) * 4
          for (let channel = 0; channel < 3; channel += 1) {
            expect(
              Math.abs(
                (output.data[target + channel] ?? 0) - (reference.data[source + channel] ?? 0),
              ),
            ).toBeLessThanOrEqual(3)
          }
          expect(output.data[target + 3]).toBe(255)
        }
      }
    }
  })

  it('crops, resizes, and encodes JPEG with quality control', async () => {
    const input = encodedJpeg(64, 48, (x, y) => [x * 4, y * 5, (x + y) * 2, 255])
    const image = (await Image.open(input))
      .crop({ x: 8, y: 4, width: 48, height: 40 })
      .resize({ width: 24 })

    const low = await image.jpeg({ quality: 20 }).toBuffer()
    const high = await image.jpeg({ quality: 95 }).toBuffer()
    const decoded = jpeg.decode(high, { useTArray: true, formatAsRGBA: false })

    expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 24, height: 20 })
    expect(low.byteLength).toBeLessThan(high.byteLength)
  })

  it('encodes configurable chroma subsampling with a 4:2:0 default', async () => {
    const image = new PNG({ width: 35, height: 19 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const offset = (y * image.width + x) * 4
        image.data.set([x * 7, y * 11, (x + y) * 4, 255], offset)
      }
    }
    const input = PNG.sync.write(image)
    const opened = await Image.open(input)
    const defaultOutput = await opened.jpeg({ quality: 90 }).toBuffer()
    const output420 = await opened.jpeg({ quality: 90, chromaSubsampling: '420' }).toBuffer()
    const output422 = await opened.jpeg({ quality: 90, chromaSubsampling: '422' }).toBuffer()
    const output444 = await opened.jpeg({ quality: 90, chromaSubsampling: '444' }).toBuffer()
    const generic444 = await opened
      .encode('jpeg', { quality: 90, chromaSubsampling: '444' })
      .toBuffer()

    expect(defaultOutput).toEqual(output420)
    expect(jpegLuminanceSampling(output420)).toBe(0x22)
    expect(jpegLuminanceSampling(output422)).toBe(0x21)
    expect(jpegLuminanceSampling(output444)).toBe(0x11)
    expect(generic444).toEqual(output444)
    expect(output420.byteLength).toBeLessThan(output444.byteLength)

    for (const output of [output420, output422, output444]) {
      const decoded = jpeg.decode(output, {
        useTArray: true,
        formatAsRGBA: false,
        tolerantDecoding: false,
      })
      expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 35, height: 19 })
      for (const [x, y] of [
        [4, 4],
        [16, 8],
        [30, 15],
      ] as const) {
        const decodedOffset = (y * decoded.width + x) * 3
        const sourceOffset = (y * image.width + x) * 4
        for (let channel = 0; channel < 3; channel += 1) {
          expect(
            Math.abs(
              (decoded.data[decodedOffset + channel] ?? 0) -
                (image.data[sourceOffset + channel] ?? 0),
            ),
          ).toBeLessThanOrEqual(35)
        }
      }
    }
  })

  it.each(['420', '422', '444'] as const)(
    'encodes refinement-based progressive JPEG with %s sampling',
    async (chromaSubsampling) => {
      const image = new PNG({ width: 37, height: 23 })
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          const offset = (y * image.width + x) * 4
          image.data.set(
            [(x * 29 + y * 3) & 255, (x * 7 + y * 31) & 255, (x * 17 + y * 13) & 255, 255],
            offset,
          )
        }
      }
      const opened = await Image.open(PNG.sync.write(image))
      const baseline = await opened.jpeg({ quality: 91, chromaSubsampling }).toBuffer()
      const progressive = await opened
        .jpeg({ quality: 91, chromaSubsampling, progressive: true })
        .toBuffer()
      const structure = progressiveJpegStructure(progressive)
      const baselinePixels = await sharp(baseline).removeAlpha().raw().toBuffer()
      const independentPixels = await sharp(progressive).removeAlpha().raw().toBuffer()
      const nativePixels = PNG.sync.read(await (await Image.open(progressive)).png().toBuffer())

      expect(structure.frameMarker).toBe(0xc2)
      expect(structure.componentCount).toBe(3)
      expect(structure.huffmanTableMarkers).toBe(5)
      expect(
        structure.scans.map(
          ({ components, spectralStart, spectralEnd, successiveHigh, successiveLow }) => ({
            components,
            spectralStart,
            spectralEnd,
            successiveHigh,
            successiveLow,
          }),
        ),
      ).toEqual([
        { components: 3, spectralStart: 0, spectralEnd: 0, successiveHigh: 0, successiveLow: 1 },
        { components: 3, spectralStart: 0, spectralEnd: 0, successiveHigh: 1, successiveLow: 0 },
        { components: 1, spectralStart: 1, spectralEnd: 63, successiveHigh: 0, successiveLow: 1 },
        { components: 1, spectralStart: 1, spectralEnd: 63, successiveHigh: 0, successiveLow: 0 },
        { components: 1, spectralStart: 1, spectralEnd: 63, successiveHigh: 0, successiveLow: 0 },
        { components: 1, spectralStart: 1, spectralEnd: 63, successiveHigh: 1, successiveLow: 0 },
      ])
      expect(independentPixels).toEqual(baselinePixels)
      for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          expect(
            Math.abs(
              (nativePixels.data[pixel * 4 + channel] ?? 0) -
                (independentPixels[pixel * 3 + channel] ?? 0),
            ),
          ).toBeLessThanOrEqual(3)
        }
      }
    },
  )

  it('makes representative progressive output smaller with scan-specific Huffman tables', async () => {
    const image = new PNG({ width: 512, height: 384 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const offset = (y * image.width + x) * 4
        const texture = Math.round(18 * Math.sin(x / 13) + 12 * Math.cos(y / 9))
        image.data.set(
          [
            Math.max(0, Math.min(255, 35 + x / 3 + texture)),
            Math.max(0, Math.min(255, 25 + y / 2 + texture)),
            Math.max(0, Math.min(255, 45 + (x + y) / 5 - texture)),
            255,
          ],
          offset,
        )
      }
    }
    const opened = await Image.open(PNG.sync.write(image))
    const baseline = await opened.jpeg({ quality: 85 }).toBuffer()
    const progressive = await opened.jpeg({ quality: 85, progressive: true }).toBuffer()
    const structure = progressiveJpegStructure(progressive)

    expect(structure.huffmanTableMarkers).toBe(5)
    expect(progressive.byteLength).toBeLessThan(baseline.byteLength)
    await expect(sharp(progressive).removeAlpha().raw().toBuffer()).resolves.toEqual(
      await sharp(baseline).removeAlpha().raw().toBuffer(),
    )
  })

  it.each([-4, 4])(
    'preserves quantization at half-integers for a gray impulse of %i',
    async (delta) => {
      const x = 3
      const y = 5
      const samples = Buffer.alloc(64, 128)
      samples[y * 8 + x] = 128 + delta
      const input = Buffer.concat([Buffer.from('P5\n8 8\n255\n'), samples])
      const bytes = await (await Image.open(input)).jpeg({ quality: 100 }).toBuffer()
      const parsed = await parseJpegCoefficientImage(
        new MemorySource(bytes),
        defaultImageLimits,
        1024,
      )

      // Quantizers are all one at quality 100. Only the impulse contributes to the DCT.
      const basis = (frequency: number, position: number): number =>
        0.5 *
        (frequency === 0 ? Math.SQRT1_2 : 1) *
        Math.cos(((2 * position + 1) * frequency * Math.PI) / 16)
      const expected = Int16Array.from({ length: 64 }, (_, i) =>
        Math.round(delta * basis(i % 8, x) * basis(Math.floor(i / 8), y)),
      )
      expect(parsed?.components[0]?.coefficients.subarray(0, 64)).toEqual(expected)
    },
  )

  it('preserves baseline AC codes across qualities and restart boundaries', async () => {
    const width = 33
    const height = 17
    const pixels = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 3
        pixels[i] = (x % 8 === 0 ? 255 : x * 19 + y * 43) & 255
        pixels[i + 1] = (y % 8 === 0 ? 0 : x * 11 - y * 71) & 255
        pixels[i + 2] = ((x >> 2) + (y >> 1)) % 2 === 0 ? 240 : 23
      }
    }
    const image = await Image.open(Buffer.concat([Buffer.from('P6\n33 17\n255\n'), pixels]))
    for (const [quality, digest] of [
      [30, '2e85b158971d1b7c5f0dcea0e558ffe7457f18dd470822fc6840692972b3a316'],
      [100, 'b6d8363b7fd3972e466129bb878a3e53fae37e716892759065cbbe3e825fc4fe'],
    ] as const) {
      const encoded = await image
        .jpeg({ quality, chromaSubsampling: '444', restartInterval: 2 })
        .toBuffer()
      expect(createHash('sha256').update(encoded).digest('hex')).toBe(digest)
    }
  })

  it('encodes gray8 input as a native one-component JPEG', async () => {
    const image = new PNG({ width: 17, height: 9 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const value = x * 11 + y * 5
        image.data.set([value, value, value, 255], (y * image.width + x) * 4)
      }
    }
    const input = PNG.sync.write(image, { colorType: 0 })
    const opened = await Image.open(input)
    const output = await opened.jpeg({ quality: 95 }).toBuffer()
    const progressive = await opened.jpeg({ quality: 95, progressive: true }).toBuffer()
    const structure = jpegStructure(output)
    const progressiveStructure = progressiveJpegStructure(progressive)
    const decoded = jpeg.decode(output, {
      useTArray: true,
      formatAsRGBA: false,
      tolerantDecoding: false,
    })
    const libjpeg = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true })

    expect(structure.componentCount).toBe(1)
    expect(progressiveStructure.frameMarker).toBe(0xc2)
    expect(progressiveStructure.componentCount).toBe(1)
    expect(progressiveStructure.huffmanTableMarkers).toBe(3)
    expect(progressiveStructure.scans).toHaveLength(4)
    await expect(sharp(progressive).removeAlpha().raw().toBuffer()).resolves.toEqual(
      await sharp(output).removeAlpha().raw().toBuffer(),
    )
    expect(output.byteLength).toBeLessThan(
      (await (await Image.open(PNG.sync.write(image))).jpeg({ quality: 95 }).toBuffer()).byteLength,
    )
    expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 17, height: 9 })
    expect({ width: libjpeg.info.width, height: libjpeg.info.height }).toEqual({
      width: 17,
      height: 9,
    })
    for (let pixel = 0; pixel < decoded.width * decoded.height; pixel += 1) {
      const expected = image.data[pixel * 4] ?? 0
      for (let channel = 0; channel < 3; channel += 1) {
        expect(Math.abs((decoded.data[pixel * 3 + channel] ?? 0) - expected)).toBeLessThanOrEqual(8)
        expect(Math.abs((libjpeg.data[pixel * 3 + channel] ?? 0) - expected)).toBeLessThanOrEqual(8)
      }
    }
  })

  it('writes ordered restart markers and resets predictors at the requested interval', async () => {
    const image = new PNG({ width: 35, height: 19 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const offset = (y * image.width + x) * 4
        image.data.set([x * 7, y * 11, (x + y) * 4, 255], offset)
      }
    }
    const input = PNG.sync.write(image)
    const output = await (await Image.open(input))
      .encode('jpeg', { quality: 92, chromaSubsampling: '444', restartInterval: 3 })
      .toBuffer()
    const progressiveBaseline = await (await Image.open(input))
      .encode('jpeg', { quality: 92, chromaSubsampling: '420', restartInterval: 3 })
      .toBuffer()
    const progressive = await (await Image.open(input))
      .encode('jpeg', {
        quality: 92,
        chromaSubsampling: '420',
        restartInterval: 3,
        progressive: true,
      })
      .toBuffer()
    const structure = jpegStructure(output)
    const progressiveStructure = progressiveJpegStructure(progressive)
    const decoded = jpeg.decode(output, {
      useTArray: true,
      formatAsRGBA: false,
      tolerantDecoding: false,
    })
    const libjpeg = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true })

    expect(structure.restartInterval).toBe(3)
    expect(structure.restartMarkers).toEqual([0xd0, 0xd1, 0xd2, 0xd3])
    expect(progressiveStructure.restartInterval).toBe(3)
    expect(progressiveStructure.scans).toHaveLength(6)
    expect(progressiveStructure.scans.map(({ restartMarkers }) => restartMarkers)).toEqual([
      [0xd0],
      [0xd0],
      [0xd0, 0xd1, 0xd2, 0xd3],
      [0xd0],
      [0xd0],
      [0xd0, 0xd1, 0xd2, 0xd3],
    ])
    await expect(sharp(progressive).removeAlpha().raw().toBuffer()).resolves.toEqual(
      await sharp(progressiveBaseline).removeAlpha().raw().toBuffer(),
    )
    expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 35, height: 19 })
    expect({ width: libjpeg.info.width, height: libjpeg.info.height }).toEqual({
      width: 35,
      height: 19,
    })
  })

  it('accepts only an optional correctly sequenced terminal restart before EOI', async () => {
    expect((await verifyJpegTerminalRestart()).checks).toBe(32)
    const original = await createTerminalRestartFixture()
    const input = withJpegTerminalSuffix(original, [0xff, 0xd3, 0xff, 0xd9])
    const actual = await (await Image.open(input, { tolerantDecoding: false })).png().toBuffer()
    const expected = await (await Image.open(original, { tolerantDecoding: false }))
      .png()
      .toBuffer()
    expect(actual).toEqual(expected)
    const independent = await sharp(input).removeAlpha().raw().toBuffer()
    const reference = await sharp(original).removeAlpha().raw().toBuffer()
    expect(independent).toEqual(reference)
    // Refill through a long marker-fill suffix without retaining source-sized pixels.
    const filled = withJpegTerminalSuffix(original, [
      ...new Uint8Array(65_536).fill(0xff),
      0xd3,
      0xff,
      0xd9,
    ])
    expect(await decodeTerminalFixture(filled, false)).toEqual(
      await decodeTerminalFixture(original, false),
    )
  })

  it('stops at the declared height only with bounded, ordered restart padding in tolerant mode', async () => {
    const original = await createTerminalRestartFixture()
    const padded = paddedRestartFixture(original)
    const expected = await decodeTerminalFixture(original, false)
    const rotated = original.slice()
    for (const offset of jpegStructure(rotated).restartMarkerOffsets) {
      rotated[offset + 1] = 0xd0 + (((rotated[offset + 1] ?? 0) + 6) & 7)
    }
    for (const buffered of [false, true]) {
      for (const input of [padded, rotated]) {
        await expect(decodeTerminalFixture(input, buffered, false)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
        expect(await decodeTerminalFixture(input, buffered, true)).toEqual(expected)
      }
      for (const suffix of [
        [0xff, 0xd3, 1, 0xff, 0xd9],
        [0xff, 0xd3, 1, 0xff, 0xd4, 2, 0xff, 0xd9],
        [0xff, 0xd3, 1, 0xff, 0xda, 0xff, 0xd9],
        [0xff, 0xd3, 1, 0xff, 0xd6, 0xff, 0xd9],
        [0xff, 0xd3, 1],
        [0xff, 0xd3, ...new Uint8Array(65536), 0xff, 0xd9],
      ]) {
        await expect(
          decodeTerminalFixture(withJpegTerminalSuffix(original, suffix), buffered, true),
        ).rejects.toBeInstanceOf(ImageError)
      }
    }
  })

  it('recovers malformed restart streams by default and keeps strict decoding explicit', async () => {
    const image = new PNG({ width: 35, height: 19 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const offset = (y * image.width + x) * 4
        image.data.set([x * 7, y * 11, (x + y) * 4, 255], offset)
      }
    }
    const encoded = await (await Image.open(PNG.sync.write(image)))
      .encode('jpeg', { quality: 92, chromaSubsampling: '444', restartInterval: 3 })
      .toBuffer()
    const markerOffsets = jpegStructure(encoded).restartMarkerOffsets
    const secondMarkerOffset = markerOffsets[1]
    if (secondMarkerOffset === undefined) throw new Error('JPEG restart fixture is incomplete')

    const wrongSequence = Uint8Array.from(encoded)
    wrongSequence[secondMarkerOffset + 1] = 0xd7
    const extraBytes = Buffer.concat([
      encoded.subarray(0, secondMarkerOffset),
      Uint8Array.of(0x12, 0x34, 0x56),
      encoded.subarray(secondMarkerOffset),
    ])
    const prematureEnd = encoded.slice()
    prematureEnd[secondMarkerOffset + 1] = 0xd9

    await expect(
      (await Image.open(wrongSequence, { tolerantDecoding: false })).png().toBuffer(),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('Expected JPEG restart marker 1'),
    })
    await expect(
      (await Image.open(extraBytes, { tolerantDecoding: false })).png().toBuffer(),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('Expected JPEG restart marker 1'),
    })

    const recovered = await Promise.all(
      [wrongSequence, extraBytes, prematureEnd].map(async (input) =>
        PNG.sync.read(await (await Image.open(input)).png().toBuffer()),
      ),
    )
    expect(recovered.map(({ width, height }) => ({ width, height }))).toEqual([
      { width: 35, height: 19 },
      { width: 35, height: 19 },
      { width: 35, height: 19 },
    ])
  })

  it('matches precomposited RGB at every 8-bit alpha on a colored JPEG background', async () => {
    const width = 17
    const height = 16
    const rgba = new PNG({ width, height })
    const rgb = Buffer.alloc(width * height * 3)
    const background = [37, 130, 241]
    for (let i = 0; i < width * height; i += 1) {
      const alpha = i & 255
      rgba.data[i * 4 + 3] = alpha
      for (const [channel, matte] of background.entries()) {
        const value = (i * 59 + channel * 77) & 255
        rgba.data[i * 4 + channel] = value
        rgb[i * 3 + channel] = Math.round((value * alpha + matte * (255 - alpha)) / 255)
      }
    }
    const reference = await Image.open(Buffer.concat([Buffer.from('P6\n17 16\n255\n'), rgb]))
    const image = await Image.open(PNG.sync.write(rgba))
    expect(await image.jpeg({ quality: 97, background: '#2582f1' }).toBuffer()).toEqual(
      await reference.jpeg({ quality: 97 }).toBuffer(),
    )
  })

  it('flattens transparent PNG input onto the requested JPEG background', async () => {
    const image = new PNG({ width: 64, height: 32 })
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const offset = (y * image.width + x) * 4
        image.data.set(x < 32 ? [255, 0, 0, 0] : [0, 0, 255, 255], offset)
      }
    }
    const input = PNG.sync.write(image)
    const opened = await Image.open(input)
    const encoded = await opened.jpeg({ quality: 100, background: '#ffffff' }).toBuffer()
    const progressive = await opened
      .jpeg({ quality: 100, background: '#ffffff', progressive: true })
      .toBuffer()
    const output = jpeg.decode(encoded, { useTArray: true, formatAsRGBA: false })
    await expect(sharp(progressive).removeAlpha().raw().toBuffer()).resolves.toEqual(
      await sharp(encoded).removeAlpha().raw().toBuffer(),
    )

    expect(output.data[0]).toBeGreaterThan(245)
    expect(output.data[1]).toBeGreaterThan(245)
    expect(output.data[2]).toBeGreaterThan(245)
    const blue = (16 * output.width + 56) * 3
    expect(output.data[blue]).toBeLessThan(15)
    expect(output.data[blue + 1]).toBeLessThan(15)
    expect(output.data[blue + 2]).toBeGreaterThan(240)
  })

  it('accepts marker fill bytes and ignores trailing bytes after the end marker', async () => {
    const input = encodedJpeg(17, 13, (x, y) => [x * 11, y * 17, (x + y) * 7, 255])
    const reference = PNG.sync.read(await (await Image.open(input)).png().toBuffer())
    const applicationMarker = jpegMarkerOffset(input, 0xe0)
    const withFillBytes = insertJpegBytes(input, applicationMarker + 1, Uint8Array.of(0xff, 0xff))
    const withTrailingBytes = insertJpegBytes(
      input,
      input.byteLength,
      Uint8Array.of(0xde, 0xad, 0xbe, 0xef),
    )

    for (const compatible of [withFillBytes, withTrailingBytes]) {
      const output = PNG.sync.read(await (await Image.open(compatible)).png().toBuffer())
      expect({ width: output.width, height: output.height }).toEqual({ width: 17, height: 13 })
      expect(output.data).toEqual(reference.data)
    }
  })

  it('decodes the SDR primary from an Ultra HDR-shaped MPF JPEG', async () => {
    const primary = encodedJpeg(17, 13, (x, y) => [x * 11, y * 17, (x + y) * 7, 255])
    const gainMap = encodedJpeg(5, 3, (x, y) => {
      const gain = 32 + x * 40 + y * 12
      return [gain, gain, gain, 255]
    })
    const input = ultraHdrJpeg(primary, gainMap)
    const secondaryOffset = input.byteLength - gainMap.byteLength

    expect(input.subarray(secondaryOffset, secondaryOffset + 2)).toEqual(Uint8Array.of(0xff, 0xd8))
    // Only the primary can be opened, so the gain map is not a frame.
    const image = await Image.open(input)
    await expect(image.metadata()).resolves.toMatchObject({
      format: 'jpeg',
      width: 17,
      height: 13,
      frames: 1,
      auxiliaryImages: 1,
    })
    await expect(Image.open(input, { frame: 1 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect((await Image.open(primary)).metadata()).resolves.not.toHaveProperty(
      'auxiliaryImages',
    )
    const { changes } = await convert(input, { format: 'webp' })
    expect(changes).toEqual([
      {
        code: 'PICTURES_DROPPED',
        message:
          'The file holds 1 more picture, such as a gain map or a second view. The output leaves it out.',
      },
      { code: 'METADATA_DROPPED', message: 'Left out XMP.' },
    ])
    expect((await explainConvert(input, { format: 'webp' })).changes).toEqual(changes)
    // One component goes another way through convert.
    const red = await convert(input, { format: 'png', component: 0 })
    expect(red.changes).toContainEqual(changes[0])
    expect((await convert(primary, { format: 'webp' })).changes).toEqual([])
    // The written file has no second picture.
    const written = image.jpeg()
    await expect(written.metadata()).resolves.not.toHaveProperty('auxiliaryImages')
    await expect(
      (await Image.open(await written.toBuffer())).metadata(),
    ).resolves.not.toHaveProperty('auxiliaryImages')

    const reference = PNG.sync.read(await (await Image.open(primary)).png().toBuffer())
    const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())
    expect({ width: output.width, height: output.height }).toEqual({ width: 17, height: 13 })
    expect(output.data).toEqual(reference.data)
  })

  it('applies image limits to hostile JPEG dimensions before pixel decoding', async () => {
    const input = encodedJpeg(8, 8, () => [20, 40, 60, 255])
    const oversized = Uint8Array.from(input)
    const frame = jpegMarkerOffset(oversized, 0xc0)
    oversized.set([0xff, 0xff, 0xff, 0xff], frame + 5)

    await expect(
      (await Image.open(oversized, { limits: { maxWidth: 1_024, maxHeight: 1_024 } }))
        .png()
        .toBuffer(),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('limits progressive coefficient storage without restricting baseline streaming encode', async () => {
    const limits = { ...defaultImageLimits, maxDecodedBytes: 20_000 }
    await expect(
      jpegCodec.createEncoder?.(new Uint8ArraySink(), {
        width: 64,
        height: 64,
        pixelFormat: 'rgb8',
        options: { chromaSubsampling: '444', progressive: true },
        limits,
      }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('coefficient storage'),
    })

    const baseline = await jpegCodec.createEncoder?.(new Uint8ArraySink(), {
      width: 64,
      height: 64,
      pixelFormat: 'rgb8',
      options: { chromaSubsampling: '444' },
      limits,
    })
    expect(baseline).toBeDefined()
    await baseline?.abort?.(new Error('test complete'))
  })

  it.each([
    {
      name: 'a marker length below two bytes',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xe0)
        data.set([0, 1], marker + 2)
      },
    },
    {
      name: 'an invalid quantization-table precision',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xdb)
        data[marker + 4] = ((data[marker + 4] ?? 0) & 0x0f) | 0x20
      },
    },
    {
      name: 'an oversubscribed Huffman table',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xc4)
        data[marker + 5] = 3
      },
    },
    {
      name: 'a zero component sampling factor',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xc0)
        data[marker + 11] = 0x01
      },
    },
    {
      name: 'sampling factors above ten blocks per MCU',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xc0)
        data[marker + 11] = 0x44
      },
    },
    {
      name: 'a scan selector for an unknown component',
      mutate: (data: Uint8Array): void => {
        const marker = jpegMarkerOffset(data, 0xda)
        data[marker + 5] = 0x7f
      },
    },
  ])('rejects $name with a typed input error', async ({ mutate }) => {
    const malformed = Uint8Array.from(encodedJpeg(8, 8, () => [20, 40, 60, 255]))
    mutate(malformed)

    await expect((await Image.open(malformed)).png().toBuffer()).rejects.toMatchObject({
      name: 'ImageError',
      code: 'INVALID_INPUT',
    })
  })

  it('rejects JPEG truncation at marker, segment, frame, scan, entropy, and EOI boundaries', async () => {
    const input = encodedJpeg(16, 16, (x, y) => [x * 13, y * 7, (x + y) * 5, 255])
    const applicationMarker = jpegMarkerOffset(input, 0xe0)
    const frameMarker = jpegMarkerOffset(input, 0xc0)
    const scanMarker = jpegMarkerOffset(input, 0xda)
    const endMarker = jpegMarkerOffset(input, 0xd9)
    const cutOffsets = [
      3,
      applicationMarker + 3,
      frameMarker + 8,
      scanMarker + 6,
      Math.min(scanMarker + 16, endMarker - 1),
      endMarker,
    ]

    for (const offset of cutOffsets) {
      await expectCorruptJpegRejection(input.subarray(0, offset))
    }
  })

  it('rejects invalid output options and malformed input cleanly', async () => {
    const input = encodedJpeg(8, 8, () => [20, 40, 60, 255])
    const opened = await Image.open(input)
    const incompleteIcc = withIccProfile(input, channelSwappingRgbProfile())
    incompleteIcc[18] = 2
    incompleteIcc[19] = 2

    expect(() => opened.jpeg({ restartInterval: -1 })).toThrow(
      'JPEG restartInterval must be an integer from 0 to 65535',
    )
    await expect(
      jpegCodec.createEncoder?.(new Uint8ArraySink(), {
        width: 8,
        height: 8,
        pixelFormat: 'rgb8',
        options: { progressive: 'yes' },
      }),
    ).rejects.toThrow('JPEG progressive must be a boolean')
    expect(() => opened.jpeg({ restartInterval: 65_536 })).toThrow(
      'JPEG restartInterval must be an integer from 0 to 65535',
    )
    await expect(
      (await Image.open(withProgressiveFrameMarker(input))).png().toBuffer(),
    ).rejects.toThrow('Progressive JPEG DC scan')
    await expect(
      (await Image.open(input.subarray(0, input.byteLength - 20))).toBuffer(),
    ).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
    await expect((await Image.open(incompleteIcc)).png().toBuffer()).rejects.toThrow(
      'ICC profile chunks are incomplete',
    )
  })
})
