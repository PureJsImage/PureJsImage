import { readFileSync } from 'node:fs'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import type { ImageCodec, ImageDecoder } from '../src/codec.ts'
import { bmpCodec } from '../src/codecs/bmp.ts'
import { hdrCodec } from '../src/codecs/hdr.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { jpeg2000Codec } from '../src/codecs/jpeg2000.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { pngRasterInput } from '../src/codecs/png-input.ts'
import { qoiCodec } from '../src/codecs/qoi.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { convert } from '../src/convert/node.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { type PixelBlock, pixelBytesPerPixel } from '../src/pixel.ts'
import { type RasterBlock, rasterSampleBytes } from '../src/raster.ts'
import {
  createImageCodecScientificReader,
  getScientificDatasetIdentity,
  type ScientificDataset,
  type ScientificReaderDescriptor,
  ScientificReaderRegistry,
} from '../src/scientific/index.ts'
import { bmpReader } from '../src/scientific/readers/bmp.ts'
import { jp2Reader } from '../src/scientific/readers/jp2.ts'
import { jpegReader } from '../src/scientific/readers/jpeg.ts'
import { pngReader } from '../src/scientific/readers/png.ts'
import { webpReader } from '../src/scientific/readers/webp.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { MemorySource } from '../src/source.ts'
import { readNpy } from './support/programs/read-values.ts'

const rgbaPixels = Uint8Array.of(
  5,
  15,
  25,
  35,
  45,
  55,
  65,
  75,
  85,
  95,
  105,
  115,
  125,
  135,
  145,
  155,
  165,
  175,
  185,
  195,
  205,
  215,
  225,
  235,
)

const pngFixture = (): Uint8Array => {
  const image = new PNG({ width: 3, height: 2 })
  image.data.set(rgbaPixels)
  return PNG.sync.write(image, { colorType: 6, inputColorType: 6, bitDepth: 8 })
}

const grayscalePngFixture = (): Uint8Array => {
  const image = new PNG({ width: 2, height: 1 })
  image.data.set([17, 17, 17, 255, 231, 231, 231, 255])
  return PNG.sync.write(image, { colorType: 0, inputColorType: 6, bitDepth: 8 })
}

const jpegFixture = (): Uint8Array =>
  jpeg.encode({ width: 3, height: 2, data: rgbaPixels }, 92).data

const webpFixture = (): Uint8Array =>
  Uint8Array.from(
    Buffer.from(
      'UklGRlIAAABXRUJQVlA4TEUAAAAvAAEwEM1lRP9jASSE//eVGOj+p7SBmbZtWv7ge20WEBT6P5pAIMUrLFBOQCqev1xBHf/xH//xH//xH//xH//xH/+9cAAA',
      'base64',
    ),
  )

const bmpFixture = (): Uint8Array => {
  const output = new Uint8Array(58)
  const view = new DataView(output.buffer)
  output.set([0x42, 0x4d])
  view.setUint32(2, output.byteLength, true)
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, 1, true)
  view.setInt32(22, 1, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  view.setUint32(34, 4, true)
  output.set([25, 15, 5, 0], 54)
  return output
}

const jp2Fixture = (): Uint8Array =>
  Uint8Array.from(readFileSync('benchmark/corpus/files/jp2/openjpeg-lossless-rgb16.jp2'))

const visibleBytes = (block: PixelBlock | RasterBlock, channels: number): number[] => {
  const output: number[] = []
  for (let row = 0; row < block.height; row += 1) {
    output.push(
      ...block.data.subarray(row * block.stride, row * block.stride + block.width * channels),
    )
  }
  return output
}

const collectCodec = async (codec: ImageCodec, bytes: Uint8Array): Promise<number[]> => {
  const decoder = await codec.createDecoder?.(
    new MemorySource(bytes),
    defaultImageLimits,
    codec.format === 'jp2' ? { colorOutput: 'preserve' } : {},
  )
  if (decoder === undefined) throw new Error('Test codec has no decoder')
  const channels = pixelBytesPerPixel(decoder.pixelFormat)
  const output: number[] = []
  for await (const block of decoder.decode()) {
    output.push(...visibleBytes(block, channels))
    block.release?.()
  }
  return output
}

const collectDataset = async (dataset: ScientificDataset): Promise<number[]> => {
  const output: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
  })) {
    output.push(
      ...visibleBytes(block, block.format.channels * rasterSampleBytes(block.format.sampleType)),
    )
    block.release?.()
  }
  return output
}

describe('image-codec scientific readers', () => {
  it('locates a GMLJP2 grid by pixel corners and checks its dimensions', async () => {
    const box = (type: string, ...parts: Uint8Array[]) => {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(8 + parts.reduce((n, a) => n + a.length, 0))
      header.write(type, 4)
      return Buffer.concat([header, ...parts])
    }
    for (const high of [17, 18]) {
      const xml =
        '<gml:RectifiedGrid dimension="2"><gml:limits><gml:GridEnvelope><gml:low>1 1</gml:low><gml:high>' +
        high +
        ' 13</gml:high></gml:GridEnvelope></gml:limits><gml:origin><gml:Point srsName="urn:ogc:def:crs:EPSG::32610"><gml:pos>505 995</gml:pos></gml:Point></gml:origin><gml:offsetVector>10 0</gml:offsetVector><gml:offsetVector>0 -10</gml:offsetVector></gml:RectifiedGrid>'
      const assoc = box(
        'asoc',
        box('lbl ', Buffer.from('gml.data')),
        box('asoc', box('lbl ', Buffer.from('gml.root-instance')), box('xml ', Buffer.from(xml))),
      )
      const file = jp2Fixture()
      const bytes = Buffer.concat([file.subarray(0, 77), assoc, file.subarray(77)])
      const source = new MemorySource(bytes)
      const doc = await jp2Reader.open({ primary: { id: 'grid', source } })
      const ref = doc.datasets[0]?.descriptor.spatialReference
      if (high === 17)
        expect(ref).toMatchObject({
          crs: { code: 32610 },
          pixelToModel: [10, 0, 500, 0, -10, 1000],
        })
      else expect(ref?.pixelToModel).toBeUndefined()
      const output = await convert(bytes, { format: 'tiff' })
      expect(output.changes.some((c) => c.code === 'POSITION_DROPPED')).toBe(high !== 17)
      await doc.close?.()
    }
  })

  it('keeps all three OpenJPEG components in regions and conversions', async () => {
    const input = readFileSync('benchmark/corpus/files/jp2/openjpeg-reversible-rgb16.jp2')
    const region = { x: 1, y: 0, width: 2, height: 1 }
    const image = await openImage(input, { region }).pixels()
    expect(image.sampleType).toBe('uint16')
    // Rasterio, in pixel order.
    const values = [43163, 12631, 44167, 34750, 17878, 43446]
    expect(Array.from(image.data, Number)).toEqual(values)
    const { bytes } = await convert(input, { format: 'npy', region })
    expect(Array.from(readNpy(bytes).data, Number)).toEqual(values)
  })

  it.each([
    { name: 'PNG', bytes: pngFixture, codec: pngCodec, reader: pngReader, extension: 'sample.png' },
    {
      name: 'JPEG',
      bytes: jpegFixture,
      codec: jpegCodec,
      reader: jpegReader,
      extension: 'sample.jpg',
    },
    {
      name: 'WebP',
      bytes: webpFixture,
      codec: webpCodec,
      reader: webpReader,
      extension: 'sample.webp',
    },
    {
      name: 'BMP',
      bytes: bmpFixture,
      codec: bmpCodec,
      reader: bmpReader,
      extension: 'sample.bmp',
    },
    {
      name: 'JP2',
      bytes: jp2Fixture,
      codec: jpeg2000Codec,
      reader: jp2Reader,
      extension: 'sample.jp2',
    },
  ])('opens $name through registry detection with exact codec pixels', async (fixture) => {
    const bytes = fixture.bytes()
    const digest = fixture.codec.format === 'png' ? 'a'.repeat(64) : 'b'.repeat(64)
    const source = new MemorySource(bytes, {
      identity: {
        kind: 'content',
        strength: 'strong',
        stability: 'content-addressed',
        algorithm: 'sha256',
        digest,
        size: bytes.byteLength,
      },
    })
    const registry = new ScientificReaderRegistry([
      pngReader,
      jpegReader,
      webpReader,
      bmpReader,
      jp2Reader,
    ])
    const document = await registry.open({
      primary: { id: 'primary', name: fixture.extension, source },
    })

    expect(document.reader.id).toBe(fixture.reader.descriptor.id)
    expect(document.datasets).toHaveLength(1)
    expect(document.datasets[0]?.id).toBe('image')
    expect(document.datasets[0]?.identity.resources).toEqual([
      {
        id: 'primary',
        identity: {
          kind: 'content',
          strength: 'strong',
          stability: 'content-addressed',
          algorithm: 'sha256',
          digest,
          size: bytes.byteLength,
        },
      },
    ])
    const dataset = await document.openDataset('image')
    expect(getScientificDatasetIdentity(dataset)).toBe(document.datasets[0]?.identity)
    expect(await collectDataset(dataset)).toEqual(await collectCodec(fixture.codec, bytes))
  })

  it('keeps metadata-only PNG/JPEG frame counts out of the selectable dataset shape', async () => {
    for (const [reader, bytes] of [
      [pngReader, pngFixture()],
      [jpegReader, jpegFixture()],
    ] as const) {
      const originalMetadata = reader === pngReader ? pngRasterInput.metadata : jpegCodec.metadata
      const codec = reader === pngReader ? pngRasterInput : jpegCodec
      const metadataOnlyCodec: ImageCodec = {
        ...codec,
        metadata: async (source, limits, options) => ({
          ...(await originalMetadata(source, limits, options)),
          frames: 4,
          resolutionLevels: 3,
        }),
      }
      const adapted = createImageCodecScientificReader({
        descriptor: reader.descriptor,
        codec: metadataOnlyCodec,
      })
      const document = await new ScientificReaderRegistry([adapted]).open({
        primary: { id: 'image', source: new MemorySource(bytes) },
        readerId: adapted.descriptor.id,
      })
      expect(document.datasets.map(({ id }) => id)).toEqual(['image'])
      expect(document.datasets[0]?.descriptor.levels).toHaveLength(1)
    }
  })

  it('keeps a separate APNG poster as the scientific PNG dataset', async () => {
    const bytes = readFileSync(
      new URL('./fixtures/apng/valid/default_separate.png', import.meta.url),
    )
    const document = await new ScientificReaderRegistry([pngReader]).open({
      primary: { id: 'preview', name: 'preview.png', source: new MemorySource(bytes) },
    })
    expect(document.datasets.map(({ id }) => id)).toEqual(['image'])
    expect((await collectDataset(await document.openDataset('image'))).slice(0, 4)).toEqual([
      128, 128, 128, 255,
    ])
  })

  it('preserves grayscale intensity semantics', async () => {
    const document = await new ScientificReaderRegistry([pngReader]).open({
      primary: { id: 'gray', name: 'gray.png', source: new MemorySource(grayscalePngFixture()) },
    })
    expect(document.datasets[0]?.descriptor.components).toEqual([
      { id: 'grayscale', name: 'Grayscale intensity', kind: 'intensity' },
    ])
    expect(await collectDataset(await document.openDataset('image'))).toEqual([17, 231])
  })

  it('rebases codec-relative region blocks to scientific dataset coordinates', async () => {
    const document = await new ScientificReaderRegistry([pngReader]).open({
      primary: { id: 'png', name: 'sample.png', source: new MemorySource(pngFixture()) },
    })
    const dataset = await document.openDataset('image')
    const iterator = dataset
      .readPlane({ displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 1, width: 1, height: 1 })
      [Symbol.asyncIterator]()
    const result = await iterator.next()
    expect(result).toMatchObject({
      done: false,
      value: { x: 1, y: 1, width: 1, height: 1, data: Uint8Array.of(165, 175, 185, 195) },
    })
    if (result.done === false) result.value.release?.()
    await iterator.return?.()
  })

  it('uses one dataset per selectable frame and levels within each dataset', async () => {
    const descriptor: ScientificReaderDescriptor = {
      id: 'test/selectable',
      version: '1.0.0',
      format: 'Selectable test image',
      extensions: ['selectable'],
      mediaTypes: ['image/x-selectable'],
      capabilities: {},
    }
    const codec: ImageCodec = {
      format: 'selectable',
      mimeTypes: ['image/x-selectable'],
      minimumBytes: 1,
      selection: { frames: true, resolutionLevels: true },
      detect: (header) => header[0] === 99,
      metadata: async () => ({
        width: 8,
        height: 6,
        format: 'selectable',
        mimeType: 'image/x-selectable',
        hasAlpha: false,
        frames: 2,
        resolutionLevels: 2,
      }),
      createDecoder: async (_source, _limits, options = {}) => {
        const divisor = options.resolutionLevel === 1 ? 2 : 1
        return {
          width: 8 / divisor,
          height: 6 / divisor,
          pixelFormat: 'rgb8',
          capabilities: {
            sequential: true,
            regionDecode: true,
            scaledDecode: false,
            progressive: false,
          },
          async *decode(request = {}) {
            const width = request.width ?? 8 / divisor
            const height = request.height ?? 6 / divisor
            yield {
              x: 0,
              y: 0,
              width,
              height,
              stride: width * 3,
              format: 'rgb8',
              data: new Uint8Array(width * height * 3).fill(options.frame ?? 0),
            }
          },
        }
      },
    }
    const reader = createImageCodecScientificReader({ descriptor, codec })
    const document = await new ScientificReaderRegistry([reader]).open({
      primary: { id: 'selectable', source: new MemorySource(Uint8Array.of(99)) },
    })

    expect(document.datasets.map(({ id }) => id)).toEqual(['frame-0', 'frame-1'])
    expect(document.datasets[0]?.descriptor.levels).toEqual([
      {
        level: 0,
        axisLengths: [
          { axisId: 'x', length: 8 },
          { axisId: 'y', length: 6 },
        ],
      },
      {
        level: 1,
        axisLengths: [
          { axisId: 'x', length: 4 },
          { axisId: 'y', length: 3 },
        ],
      },
    ])
    const frame = await document.openDataset('frame-1')
    const iterator = frame
      .readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        resolutionLevel: 1,
        width: 1,
        height: 1,
      })
      [Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toMatchObject({
      done: false,
      value: { width: 1, height: 1, data: Uint8Array.of(1, 1, 1) },
    })
    await iterator.return?.()
  })

  it('keeps codec adapters below specialized-reader confidence', async () => {
    const fallback = await pngReader.probe({
      primary: { id: 'png', name: 'sample.png', source: new MemorySource(pngFixture()) },
    })
    expect(fallback.confidence).toBe(0.6)
    const specialized = {
      descriptor: {
        ...pngReader.descriptor,
        id: 'test/specialized-png',
      },
      probe: async () => ({ confidence: 0.99, reason: 'specialized metadata matched' }),
      open: pngReader.open,
    }
    const detection = await new ScientificReaderRegistry([pngReader, specialized]).detect({
      primary: { id: 'png', name: 'sample.png', source: new MemorySource(pngFixture()) },
    })
    expect(detection.reader.id).toBe('test/specialized-png')
  })

  it('does not decode during open and transfers block data and release ownership zero-copy', async () => {
    const data = Uint8Array.of(10, 20, 30, 40)
    let decodeCalls = 0
    let releases = 0
    const decoder = (): ImageDecoder => ({
      width: 2,
      height: 2,
      pixelFormat: 'rgba8',
      capabilities: {
        sequential: true,
        regionDecode: true,
        scaledDecode: false,
        progressive: false,
      },
      async *decode(request = {}) {
        decodeCalls += 1
        yield {
          x: 0,
          y: 0,
          width: request.width ?? 2,
          height: request.height ?? 2,
          stride: (request.width ?? 2) * 4,
          format: 'rgba8',
          data,
          release: () => {
            releases += 1
          },
        }
      },
    })
    const codec: ImageCodec = {
      format: 'test-rgba',
      mimeTypes: ['image/x-test-rgba'],
      minimumBytes: 1,
      detect: (header) => header[0] === 42,
      metadata: async () => ({
        width: 2,
        height: 2,
        format: 'test-rgba',
        mimeType: 'image/x-test-rgba',
        hasAlpha: true,
      }),
      createDecoder: async () => decoder(),
    }
    const descriptor: ScientificReaderDescriptor = {
      id: 'test/rgba',
      version: '1.0.0',
      format: 'Test RGBA',
      extensions: ['rgba'],
      mediaTypes: ['image/x-test-rgba'],
      capabilities: {},
    }
    const reader = createImageCodecScientificReader({ descriptor, codec })
    const document = await new ScientificReaderRegistry([reader]).open({
      primary: { id: 'test', source: new MemorySource(Uint8Array.of(42)) },
    })
    expect(decodeCalls).toBe(0)
    expect(document.datasets[0]?.descriptor.components.map(({ kind }) => kind)).toEqual([
      'red',
      'green',
      'blue',
      'alpha',
    ])

    const dataset = await document.openDataset('image')
    const iterator = dataset
      .readPlane({ displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 1, width: 1, height: 1 })
      [Symbol.asyncIterator]()
    const result = await iterator.next()
    expect(result.done).toBe(false)
    if (result.done === true) throw new Error('Expected a scientific raster block')
    expect(result.value.data).toBe(data)
    expect(result.value).toMatchObject({ x: 1, y: 1, width: 1, height: 1, stride: 4 })
    expect(releases).toBe(0)
    result.value.release?.()
    expect(releases).toBe(1)
    await iterator.return?.()
  })

  it('observes cancellation after a document is opened without decoding another block', async () => {
    const controller = new AbortController()
    const document = await new ScientificReaderRegistry([pngReader]).open({
      primary: { id: 'png', name: 'sample.png', source: new MemorySource(pngFixture()) },
    })
    const dataset = await document.openDataset('image')
    controller.abort(new DOMException('cancel image read', 'AbortError'))
    const iterator = dataset
      .readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        signal: controller.signal,
      })
      [Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
  })
})

it('reads native grayscale PNG16 without rounding low bits or applying the gamma tag', async () => {
  const image = new PNG({ width: 3, height: 1 })
  image.gamma = 1
  image.data = Buffer.from(Uint16Array.of(1, 0x1234, 65535).buffer)
  const bytes = PNG.sync.write(image, { colorType: 0, inputColorType: 0, bitDepth: 16 })
  const doc = await pngReader.open({ primary: { id: 'gray.png', source: new MemorySource(bytes) } })
  const dataset = await doc.openDataset('image')
  expect(dataset.descriptor.sampleType).toBe('uint16')
  const output: number[] = []
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    output.push(...block.data.subarray(0, 6))
    block.release?.()
  }
  expect(output).toEqual([0, 1, 18, 52, 255, 255])
})

it.each([2, 6] as const)('preserves PNG16 color samples for color type %i', async (colorType) => {
  const image = new PNG({ width: 1, height: 1 })
  const values = Uint16Array.of(1, 0x1234, 65535, 0x8001).slice(0, colorType === 2 ? 3 : 4)
  image.data = Buffer.from(values.buffer)
  const bytes = PNG.sync.write(image, {
    colorType,
    inputColorType: colorType,
    bitDepth: 16,
    inputHasAlpha: colorType === 6,
  })
  const doc = await pngReader.open({
    primary: { id: 'color.png', source: new MemorySource(bytes) },
  })
  const dataset = await doc.openDataset('image')
  expect(dataset.descriptor.sampleType).toBe('uint16')
  expect(dataset.descriptor.components).toHaveLength(values.length)
  const output: number[] = []
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    output.push(...block.data.subarray(0, values.byteLength))
    block.release?.()
  }
  expect(output).toEqual([0, 1, 18, 52, 255, 255, 128, 1].slice(0, values.byteLength))
})

const codecDataset = async (codec: ImageCodec, bytes: Uint8Array): Promise<ScientificDataset> => {
  const doc = await createImageCodecScientificReader({
    codec,
    descriptor: {
      id: `tests/${codec.format}`,
      version: '1',
      format: codec.format,
      extensions: [],
      mediaTypes: [],
      capabilities: {},
    },
  }).open({ primary: { id: `photo.${codec.format}`, source: new MemorySource(bytes) } })
  return doc.openDataset('image')
}

const regionSamples = async (
  dataset: ScientificDataset,
  region: Readonly<Record<'x' | 'y' | 'width' | 'height', number>>,
): Promise<number[]> => {
  const { sampleType, components } = dataset.descriptor
  const output = new Array<number>(region.width * region.height * components.length)
  const bytes = rasterSampleBytes(sampleType)
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    ...region,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const values = block.width * components.length
    for (let row = 0; row < block.height; row += 1)
      for (let index = 0; index < values; index += 1)
        output[(block.y - region.y + row) * values + index] = readRasterSample(
          block.data,
          view,
          row * block.stride + index * bytes,
          sampleType,
        )
    block.release?.()
  }
  return output
}

describe('codecs without a bundled scientific reader', () => {
  it('reads HDR radiance as float32 components without clipping', async () => {
    // Uncompressed RGBE pixels. An exponent byte of 136 scales mantissas by 1.
    const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 2\n'
    const pixels = [1, 2, 3, 136, 200, 0, 4, 136, 5, 6, 7, 137, 8, 9, 10, 135]
    const dataset = await codecDataset(
      hdrCodec,
      Uint8Array.from([...new TextEncoder().encode(header), ...pixels]),
    )
    expect(dataset.descriptor.sampleType).toBe('float32')
    expect(dataset.descriptor.components.map(({ id }) => id)).toEqual(['red', 'green', 'blue'])
    expect(await regionSamples(dataset, { x: 0, y: 0, width: 2, height: 2 })).toEqual([
      1.5, 2.5, 3.5, 200.5, 0.5, 4.5, 11, 13, 15, 4.25, 4.75, 5.25,
    ])
    expect(await regionSamples(dataset, { x: 1, y: 1, width: 1, height: 1 })).toEqual([
      4.25, 4.75, 5.25,
    ])
  })

  it('reads a region of a sequential QOI image', async () => {
    const width = 5
    const height = 70
    const pixels = Array.from({ length: width * height }, (_, index) => [
      index & 0xff,
      (index * 7) & 0xff,
      (index * 11) & 0xff,
    ])
    const dataset = await codecDataset(
      qoiCodec,
      Uint8Array.from([
        ...[0x71, 0x6f, 0x69, 0x66, 0, 0, 0, width, 0, 0, 0, height, 3, 0],
        ...pixels.flatMap((pixel) => [0xfe, ...pixel]),
        ...[0, 0, 0, 0, 0, 0, 0, 1],
      ]),
    )
    for (const region of [
      { x: 0, y: 0, width, height },
      { x: 2, y: 0, width: 3, height: 1 },
      { x: 1, y: 30, width: 2, height: 36 },
      { x: 4, y: 69, width: 1, height: 1 },
    ]) {
      const expected = Array.from({ length: region.height }, (_, row) => {
        const start = (region.y + row) * width + region.x
        return pixels.slice(start, start + region.width).flat()
      }).flat()
      expect(await regionSamples(dataset, region)).toEqual(expected)
    }
  })
})
