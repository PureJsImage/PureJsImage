import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { thumbnail, recipe as uploadRecipe } from '../examples/image-memory/thumbnail.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import * as portable from '../src/convert/index.ts'
import { jpegHeaders } from '../src/convert/managed.ts'
import { type ConvertRecipe, convert, explainConvert } from '../src/convert/node.ts'
import { ImageError } from '../src/errors.ts'
import { explainImage } from '../src/evidence.ts'
import { explainJpegTrials } from '../src/explain.ts'
import { createImageLibrary } from '../src/index.ts'
import { imageLimits, inspectionLimits } from '../src/inspect/limits.ts'
import { planPasses, requireMemory } from '../src/pass-memory.ts'
import { pngWorkingMemory } from '../src/png-working-memory.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource, sourceSessionEnd, sourceSessionStart } from '../src/source.ts'
import { encodeWithBudget, explainVariants, variants } from '../src/variants.ts'

import { encoderStorage, jpegConversionMemory } from '../src/working-memory.ts'
import { jpegWithExifOrientation } from './helpers/jpegxl-untagged-input.ts'

import {
  adobeRgbProfile,
  displayP3RgbProfile,
  grayGammaProfile,
  rgbLegacyLutProfile,
  rgbLutOnlyProfile,
  sampledSrgbProfile,
} from './icc-fixtures.ts'

const images = createImageLibrary([jpegCodec, pngCodec])
const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
const fixture = (progressive = false) =>
  sharp(
    Uint8Array.from({ length: 320 * 240 * 3 }, (_, i) => (i * 17) ^ (i >>> 5)),
    { raw: { width: 320, height: 240, channels: 3 } },
  )
    .jpeg({ progressive })
    .toBuffer()

it('keeps the published 0.33.0 charges for each stage', async () => {
  for (const format of ['jpeg', 'png'] as const) {
    const input = await sharp({
      create: { width: 145, height: 103, channels: 3, background: 'blue' },
    })
      .toFormat(format)
      .toBuffer()
    const { managedMemory } = await explainConvert(
      input,
      { width: 51, format },
      { maxManagedBytes: 1 },
    )
    // The PNG header and decoder each reserve six pages capped by file length.
    const pageBytes = 6 * input.length
    const bytes =
      format === 'jpeg'
        ? [1579109, 2097152, 29230, 21236, 550379, 170816, 33632]
        : [131072 + pageBytes, 393216 + pageBytes, 28712, 545556, 23262, 95472, 49338]
    expect(managedMemory?.buffers.map((b) => b.bytes)).toEqual(bytes)
    expect(managedMemory?.requiredBytes).toBe(bytes.reduce((a, b) => a + b))
  }
})

describe('JPEG working memory', () => {
  it('counts the ICC profile under decoder for both images and variants', async () => {
    const input = await sharp(await fixture())
      .withIccProfile('srgb')
      .jpeg()
      .toBuffer()
    const image = await images.open(input)
    const output = { width: 80, format: 'jpeg' } as const
    const [pass] = await explainVariants(image, { photo: output }, budget)
    const { managedMemory } = await explainConvert(input, output, { maxManagedBytes: 1 })
    const decoder = managedMemory?.buffers.find((b) => b.kind === 'decoder')
    const icc = managedMemory?.buffers.find((b) => b.kind === 'icc')
    if (!decoder || !icc || !pass?.workingMemory) throw Error('Missing JPEG memory plan')
    const { workingMemory } = await explainImage(
      image.resize({ width: output.width }).jpeg(),
      budget,
    )
    if (!workingMemory) throw Error('Missing image memory plan')
    expect(jpegConversionMemory(workingMemory, jpegHeaders)).toEqual({
      buffers: managedMemory?.buffers,
      requiredBytes: managedMemory?.requiredBytes,
    })
    for (const { buffers, requiredBytes } of [workingMemory, pass.workingMemory]) {
      expect(buffers.map((b) => b.kind)).not.toContain('icc')
      expect(buffers.find((b) => b.kind === 'decoder')?.bytes).toBe(decoder.bytes + icc.bytes)
      expect(buffers.reduce((sum, b) => sum + b.bytes, 0)).toBe(requiredBytes)
    }
  })

  it.each([1, 50, 80, 95, 100])('bounds stuffed JPEG scans at quality %i', async (quality) => {
    const width = 97
    const height = 49
    // Full DC swings, alternating signs at the highest frequency, and
    // saturated colors. The last strip and the right edge need padding.
    const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      const pixel = Math.floor(i / 3)
      const x = pixel % width
      const y = Math.floor(pixel / width)
      if (y < 16) return x & 8 ? 0 : 255
      if (y < 32) return (x + y) & 1 ? 255 : 0
      return ((i * 977) ^ (i >> 2)) & 128 ? 255 : 0
    })
    const image = images.fromRaw(pixels, { width, height, format: 'rgb8' })
    for (const chromaSubsampling of ['420', '422', '444'] as const) {
      for (const optimize of [false, true]) {
        for (const progressive of [false, true]) {
          const options = { quality, chromaSubsampling, optimize, progressive, restartInterval: 1 }
          const bytes = await image.jpeg(options).toBuffer()
          const { file } = encoderStorage({ width, height, options })
          expect(bytes.length).toBeLessThanOrEqual(file)
          expect(Buffer.from(bytes).indexOf(Buffer.from([255, 208]))).toBeGreaterThan(0)
          const blocks =
            Math.ceil(width / (chromaSubsampling === '444' ? 8 : 16)) *
            Math.ceil(height / (chromaSubsampling === '420' ? 16 : 8)) *
            (chromaSubsampling === '444' ? 3 : chromaSubsampling === '422' ? 4 : 6)
          expect(file).toBeLessThan(4096 + blocks * (progressive ? 1024 : 512))
        }
      }
    }
  })

  it.each([false, true])(
    'plans and enforces the exact pass boundary, progressive=%s',
    async (progressive) => {
      const image = await images.open(await fixture(progressive))
      const request = image.resize({ width: 80 }).jpeg()
      const plan = await explainImage(request, budget)
      const memory = plan.workingMemory
      if (!memory) throw new Error('missing budget')
      expect(memory.fits).toBe(true)
      expect(memory.requiredBytes).toBe(memory.buffers.reduce((n, b) => n + b.bytes, 0))
      expect(memory.buffers.some((b) => b.kind === 'coefficients')).toBe(progressive)
      expect((await explainImage(request)).workingMemory).toBeUndefined()
      const exact = { maxWorkingBytes: memory.requiredBytes }
      expect(await encodeWithBudget(request, exact)).toEqual(await request.toBuffer())
      const short = { maxWorkingBytes: memory.requiredBytes - 1 }
      expect((await explainImage(request, short)).workingMemory?.fits).toBe(false)
      await expect(encodeWithBudget(request, short)).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      const sink = new Uint8ArraySink()
      const streamed = await explainImage(request, { ...short, destination: 'sink' })
      expect(streamed.workingMemory?.fits).toBe(true)
      expect(streamed.workingMemory?.buffers.some((b) => b.kind === 'collection')).toBe(false)
      expect(await encodeWithBudget(request, { ...short, sink })).toBeUndefined()
      expect(Buffer.from(sink.toUint8Array())).toEqual(await request.toBuffer())
    },
  )

  it.each([false, true])('counts both chroma grids at 1/8, progressive=%s', async (progressive) => {
    const image = await images.open(await fixture(progressive))
    const requests = {
      tiny: { format: 'jpeg', width: 16 },
      larger: { format: 'jpeg', width: 32 },
    } as const
    const [pass] = await explainVariants(image, requests, budget)
    const memory = pass?.workingMemory
    if (!memory) throw Error('Missing memory plan')
    expect(memory.buffers.filter((b) => b.kind === 'decode-bands')).toHaveLength(2)
    const outputs = await variants(image, requests, { maxWorkingBytes: memory.requiredBytes })
    expect(outputs.tiny).toEqual(await image.resize({ width: 16 }).jpeg().toBuffer())
    expect(outputs.larger).toEqual(await image.resize({ width: 32 }).jpeg().toBuffer())
  })

  it('counts a shared resize and decoder once, then splits and retains earlier results', async () => {
    const image = await images.open(await fixture(true))
    const requests = {
      a: { format: 'jpeg', width: 160 },
      b: { format: 'jpeg', width: 160, options: { quality: 93 } },
    } as const
    const shared = await explainVariants(image, requests, budget)
    expect(shared).toHaveLength(1)
    const memory = shared[0]?.workingMemory
    if (!memory) throw new Error('missing budget')
    for (const kind of ['decoder', 'coefficients', 'decode-bands', 'filters', 'queued-rows']) {
      expect(memory.buffers.filter((b) => b.kind === kind)).toEqual([
        expect.objectContaining({ outputs: ['a', 'b'] }),
      ])
    }
    expect(memory.buffers.filter((b) => b.kind === 'encoder')).toHaveLength(2)
    const tight = { maxWorkingBytes: memory.requiredBytes - 1 }
    const split = await explainVariants(image, requests, tight)
    expect(split.map((p) => p.reason)).toEqual(['initial', 'working-memory'])
    expect(split.every((p) => p.workingMemory?.fits)).toBe(true)
    expect(split[1]?.workingMemory?.buffers.some((b) => b.kind === 'previous-outputs')).toBe(true)
    expect(await variants(image, requests, tight)).toEqual(await variants(image, requests))
  })

  it('names the limit when the budget is too small for the header', async () => {
    const image = await images.open(await fixture())
    const maxWorkingBytes = 1024 * 1024
    const request = image.resize({ width: 80 }).jpeg()
    const error: unknown = await encodeWithBudget(request, { maxWorkingBytes }).catch(
      (reason: unknown) => reason,
    )
    if (!(error instanceof ImageError)) throw error
    expect(error.code).toBe('LIMIT_EXCEEDED')
    expect(error.details).toEqual({
      stage: 'plan',
      limit: 'maxWorkingBytes',
      unit: 'bytes',
      allowed: maxWorkingBytes,
      bytesWritten: 0,
    })
  })

  it('rejects an impossible later pass before opening an earlier sink', async () => {
    const image = await images.open(await fixture())
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    const close = vi.spyOn(sink, 'close')
    const abort = vi.spyOn(sink, 'abort')
    const requests = {
      small: { width: 80, format: 'jpeg', sink },
      large: { width: 3000, format: 'jpeg' },
    } as const
    const tight = { maxWorkingBytes: 32 * 1024 * 1024 }
    const plan = await explainVariants(image, requests, tight)
    expect(plan.map((pass) => pass.workingMemory?.fits)).toEqual([true, false])
    await expect(variants(image, requests, tight)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: {
        stage: 'plan',
        limit: 'maxWorkingBytes',
        unit: 'bytes',
        allowed: tight.maxWorkingBytes,
        required: plan[1]?.workingMemory?.requiredBytes,
        bytesWritten: 0,
      },
    })
    expect(write).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
  })

  it('inspects progressive headers without decoding unsupported or truncated scan data', async () => {
    const bytes = await fixture(true)
    const frame = bytes.indexOf(Buffer.from([255, 194]))
    expect(frame).toBeGreaterThan(1)
    const input = bytes.subarray(0, frame + 2 + bytes.readUInt16BE(frame + 2))
    const image = await images.open(input)
    const request = image.resize({ width: 160 }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.io.pixelDecode).toBe(false)
    expect(plan.workingMemory?.buffers.some((b) => b.kind === 'coefficients')).toBe(true)
    await expect(
      encodeWithBudget(request, { maxWorkingBytes: 2 * 1024 * 1024 }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it('declines a large progressive frame at 64 MiB before reading entropy', async () => {
    const bytes = await fixture(true)
    const frame = bytes.indexOf(Buffer.from([255, 194]))
    expect(frame).toBeGreaterThan(1)
    const input = bytes.subarray(0, frame + 2 + bytes.readUInt16BE(frame + 2))
    input.writeUInt16BE(10000, frame + 5)
    input.writeUInt16BE(10000, frame + 7)
    const source = await images.open(input)
    const request = source.resize({ width: 64, kernel: 'nearest' }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.workingMemory?.fits).toBe(false)
    expect(plan.memoryEstimate.decoderWorkingBytes).toBeGreaterThan(budget.maxWorkingBytes)
    await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })

  it('accounts for the oriented frame and optimized progressive output', async () => {
    const input = jpegWithExifOrientation(await fixture(), 6)
    const image = (await images.open(input)).autoOrient()
    const request = image
      .resize({ width: 80, height: 75, fit: 'contain' })
      .jpeg({ progressive: true, optimize: true })
    const plan = await explainImage(request, budget)
    expect(plan.orientation).toBe(6)
    expect(
      plan.workingMemory?.buffers.find((b) => b.kind === 'orientation')?.bytes,
    ).toBeGreaterThanOrEqual(320 * 240 * 3)
    expect(await encodeWithBudget(request, budget)).toEqual(await request.toBuffer())
  })

  it('reserves the enlarged orientation store before opening a JPEG sink', async () => {
    const bytes = await images.create({ width: 16, height: 16 }).jpeg().toBuffer()
    const image = (await images.open(jpegWithExifOrientation(bytes, 6))).autoOrient()
    const resize = { width: 1920, height: 1920, fit: 'fill', kernel: 'bilinear' } as const
    const request = image.resize(resize).jpeg()
    const tight = { maxWorkingBytes: 6 * 1024 * 1024 }
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    const plan = await explainImage(request, { ...tight, destination: 'sink' })
    const memory = plan.workingMemory
    expect(memory?.fits).toBe(false)
    expect(memory?.buffers.find((b) => b.kind === 'orientation')?.bytes).toBeGreaterThanOrEqual(
      resize.width * resize.height * 3,
    )
    const requests = { large: { ...resize, format: 'jpeg', sink } } as const
    const passes = await explainVariants(image, requests, tight)
    expect(passes[0]?.workingMemory?.requiredBytes).toBe(memory?.requiredBytes)
    await expect(encodeWithBudget(request, { ...tight, sink })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(variants(image, requests, tight)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(write).not.toHaveBeenCalled()
  })

  it('budgets a transposed resize before orientation using the resized axes', async () => {
    const image = (await images.open(jpegWithExifOrientation(await fixture(), 6))).autoOrient()
    const request = image.resize({ width: 40, height: 300, fit: 'fill', kernel: 'bilinear' }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.remainingStages).toEqual(['resize', 'autoOrient'])
    const memory = plan.workingMemory
    expect(memory?.buffers.find((b) => b.kind === 'orientation')?.bytes).toBe(
      40 * 300 * 3 + 512 * 1024 + 2 * 40 * 32 * 3,
    )
    expect(await encodeWithBudget(request, budget)).toEqual(await request.toBuffer())
  })

  it('budgets paired RGB filters for each wide resize kernel', async () => {
    const image = await images.open(await fixture())
    const requests = {
      lanczos: { width: 640, format: 'jpeg' },
      cubic: { width: 640, format: 'jpeg', kernel: 'cubic' },
      mitchell: { width: 640, format: 'jpeg', kernel: 'mitchell' },
      lanczos2: { width: 640, format: 'jpeg', kernel: 'lanczos2' },
    } as const
    const [pass] = await explainVariants(image, requests, budget)
    const rows = pass?.workingMemory?.buffers.filter((b) => b.kind === 'queued-rows')
    expect(rows).toHaveLength(4)
    expect(new Set(rows?.map((b) => b.bytes)).size).toBe(1)
  })

  it('fails closed for unknown allocations and invalid limits', async () => {
    const bytes = await fixture()
    const image = await images.open(bytes)
    const custom = await createImageLibrary([{ ...jpegCodec }]).open(bytes)
    const png = await images.open(await sharp(bytes).png().toBuffer())
    for (const source of [image.keepExif(), image.grayscale(), custom, png]) {
      const request = source.resize({ width: 40 }).jpeg()
      await expect(explainImage(request, budget)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    await expect(
      variants(image, { file: { format: 'png', width: 80 } }, budget),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const maxWorkingBytes of [0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        explainVariants(image, { a: { width: 16, format: 'jpeg' } }, { maxWorkingBytes }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

const upload = (format: 'jpeg' | 'png' = 'jpeg') =>
  sharp({
    create: { width: 960, height: 48, channels: 3, background: 'orange' },
  })
    .toFormat(format)
    .toBuffer()

it.each([uploadRecipe, { format: 'png', width: 480 } as const])(
  'saves the same $format upload once and stops when even a sink is over budget',
  async (recipe) => {
    const input = await upload(recipe.format)
    const ordinary = await convert(input, recipe)
    const { managedMemory } = await explainConvert(input, recipe, {
      maxManagedBytes: 1,
      destination: 'sink',
    })
    const required = managedMemory?.requiredBytes
    if (!required) throw new Error('Missing sink bound')
    for (const limit of [undefined, required]) {
      const output = new Uint8ArraySink()
      const close = vi.spyOn(output, 'close')
      const result = await thumbnail(input, output, limit, recipe)
      expect(close).toHaveBeenCalledOnce()
      expect({ ...result, bytes: output.toUint8Array() }).toEqual(ordinary)
    }
    const output = new Uint8ArraySink()
    const write = vi.spyOn(output, 'write')
    const abort = vi.spyOn(output, 'abort')
    await expect(thumbnail(input, output, required - 1, recipe)).rejects.toMatchObject({
      details: { required, bytesWritten: 0 },
    })
    expect(write).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledOnce()
  },
)

it('aborts a failed upload write without retrying', async () => {
  const output = new Uint8ArraySink()
  const failure = new Error('Storage is full')
  const write = vi.spyOn(output, 'write').mockRejectedValue(failure)
  const abort = vi.spyOn(output, 'abort')
  await expect(thumbnail(await upload(), output)).rejects.toBe(failure)
  expect(write).toHaveBeenCalledOnce()
  expect(abort).toHaveBeenCalledWith(failure)
})

it('plans the same JPEG resize for a sink and for collection', async () => {
  const input = await fixture()
  const recipe = { format: 'jpeg', width: 80, quality: 80 } as const
  const maxManagedBytes = 8 * 1024 * 1024
  const plan = await explainConvert(input, recipe, { maxManagedBytes, destination: 'sink' })
  expect(plan.managedMemory).toMatchObject({
    status: 'fits',
    destination: 'sink',
    maxBytes: maxManagedBytes,
  })
  const sink = new Uint8ArraySink()
  await convert(input, recipe, { maxManagedBytes, sink })
  const result = await convert(input, recipe, { maxManagedBytes })
  expect(sink.toUint8Array()).toEqual(result.bytes)
})

describe('managed conversion', () => {
  const recipe = { format: 'jpeg', width: 128, quality: 87 } as const
  const maxManagedBytes = 16 * 1024 * 1024
  const destinationSink = () => ({
    write: vi.fn(async (_chunk: Uint8Array) => {}),
    abort: vi.fn(async (_error: unknown) => {}),
    close: vi.fn(async () => {}),
  })

  it.each([false, true])('enforces both exact boundaries, progressive=%s', async (progressive) => {
    const input = jpegWithExifOrientation(await fixture(progressive), 6)
    const ordinary = await convert(input, recipe, { limits: { maxWorkingBytes: 1 } })
    expect((await explainConvert(input, recipe)).managedMemory).toBeUndefined()
    const required = async (destination: 'collect' | 'sink') => {
      const { managedMemory: plan } = await explainConvert(input, recipe, {
        maxManagedBytes: 1,
        destination,
      })
      if (!plan?.requiredBytes) throw new Error(plan?.reason)
      expect(plan.status).toBe('over')
      expect(plan.buffers.reduce((total, buffer) => total + buffer.bytes, 0)).toBe(
        plan.requiredBytes,
      )
      const kinds = plan.buffers.map((b) => b.kind)
      expect(kinds).toEqual(
        expect.arrayContaining(['headers', 'orientation', 'decoder', 'encoder']),
      )
      expect(kinds.includes('coefficients')).toBe(progressive)
      expect(kinds.includes('collection')).toBe(destination === 'collect')
      return plan.requiredBytes
    }
    const collect = await required('collect')
    const stream = await required('sink')
    expect(stream).toBeLessThan(collect)
    expect(await convert(input, recipe, { maxManagedBytes: collect })).toEqual(ordinary)
    await expect(convert(input, recipe, { maxManagedBytes: collect - 1 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: {
        stage: 'plan',
        limit: 'maxManagedBytes',
        unit: 'bytes',
        required: collect,
        allowed: collect - 1,
        bytesWritten: 0,
        alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: stream }],
      },
    })
    const sink = destinationSink()
    await expect(
      convert(input, recipe, { sink, maxManagedBytes: stream - 1 }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { required: stream, bytesWritten: 0 },
    })
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.close).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalledTimes(1)
    const exact = new Uint8ArraySink()
    await convert(input, recipe, { sink: exact, maxManagedBytes: stream })
    expect(exact.toUint8Array()).toEqual(ordinary.bytes)
  })

  it('offers a sink only when its whole pass fits', async () => {
    const input = await fixture()
    const { managedMemory } = await explainConvert(input, recipe, {
      maxManagedBytes,
      destination: 'sink',
    })
    const sink = managedMemory?.requiredBytes
    if (!sink) throw new Error('Missing sink bound')
    const collect = await explainConvert(input, recipe, { maxManagedBytes: sink - 1 })
    expect(collect.managedMemory?.requiredBytes).toBeGreaterThan(sink)
    const refused = convert(input, recipe, { maxManagedBytes: sink - 1 })
    await expect(refused).rejects.toMatchObject({
      message: expect.stringContaining(`A sink needs ${sink} bytes`),
      details: { required: sink, allowed: sink - 1 },
    })
    await expect(refused).rejects.not.toHaveProperty('details.alternatives')
    await expect(convert(input, recipe, { maxManagedBytes: sink })).rejects.toMatchObject({
      details: { alternatives: [{ change: 'sink', sameOutput: true, requiredBytes: sink }] },
    })
  })

  it('counts the coefficient planes and both copies of the collected output', async () => {
    const input = await fixture(true)
    const { managedMemory } = await explainConvert(input, recipe, { maxManagedBytes })
    if (!managedMemory?.requiredBytes) throw new Error('Missing progressive bound')
    // Keep every new backing store for this small fixture. This overcounts live storage.
    const allocations = new Set<ArrayBufferLike>([input.buffer])
    const writes = vi.spyOn(Uint8ArraySink.prototype, 'write')
    const types = [
      Uint8Array,
      Uint8ClampedArray,
      Uint16Array,
      Uint32Array,
      Int8Array,
      Int16Array,
      Int32Array,
      Float32Array,
      Float64Array,
    ]
    try {
      for (const type of types) {
        vi.stubGlobal(
          type.name,
          new Proxy(type, {
            construct(target, args) {
              const view: unknown = Reflect.construct(target, args)
              if (!ArrayBuffer.isView(view)) throw new Error('Expected a typed array')
              allocations.add(view.buffer)
              return view
            },
          }),
        )
      }
      const result = await convert(input, recipe, { maxManagedBytes })
      allocations.delete(input.buffer)
      expect(allocations.has(result.bytes.buffer)).toBe(true)
      const sizes = Array.from(allocations, (buffer) => buffer.byteLength)
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(
        managedMemory.requiredBytes,
      )
      // 4x4 luma and 8x8 chroma each cover 160x120 samples.
      expect(sizes.filter((size) => size === 160 * 120 * 2)).toHaveLength(3)
      expect(sizes).not.toContain(320 * 240 * 2)
      expect(managedMemory.buffers.find((b) => b.kind === 'coefficients')?.bytes).toBe(
        3 * 160 * 120 * 2 + 40 * 30 * 16,
      )
      const chunks = writes.mock.calls.map(([chunk]) => chunk.byteLength)
      expect(chunks.reduce((sum, size) => sum + size, 0)).toBe(result.size)
      // Each sink write copies its chunk before the final contiguous allocation.
      for (const n of chunks) {
        expect(sizes).toContain(n)
        sizes.splice(sizes.indexOf(n), 1)
      }
      expect(sizes).toContain(result.size)
      const collection = managedMemory.buffers.find((buffer) => buffer.kind === 'collection')
      expect(collection?.bytes).toBeGreaterThanOrEqual(2 * result.size)
    } finally {
      writes.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('refuses an ICC profile between progressive scans without suggesting partial decoding', async () => {
    const jpeg = await fixture(true)
    const scan = Buffer.from([255, 218])
    const second = jpeg.indexOf(scan, jpeg.indexOf(scan) + 2)
    expect(second).toBeGreaterThan(0)
    const profile = displayP3RgbProfile()
    const length = profile.length + 16
    const input = Buffer.concat([
      jpeg.subarray(0, second),
      Buffer.from([255, 226, length >> 8, length & 255]),
      Buffer.from('ICC_PROFILE\0\x01\x01'),
      profile,
      jpeg.subarray(second),
    ])
    expect((await convert(input, recipe)).size).toBeGreaterThan(0)
    const { managedMemory } = await explainConvert(input, recipe, {
      destination: 'sink',
      maxManagedBytes,
    })
    const allowed = managedMemory?.requiredBytes
    if (!allowed) throw new Error(managedMemory?.reason)
    for (const tolerantDecoding of [false, 'partial'] as const) {
      const sink = destinationSink()
      const result = convert(
        input,
        { ...recipe, tolerantDecoding },
        { sink, maxManagedBytes: allowed },
      )
      await expect(result).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        message: expect.stringContaining('ICC profile'),
        details: { stage: 'plan', limit: 'maxManagedBytes', allowed, bytesWritten: 0 },
      })
      await expect(result).rejects.not.toThrow(/partial|tolerantDecoding/)
      expect(sink.write).not.toHaveBeenCalled()
      expect(sink.abort).toHaveBeenCalledTimes(1)
    }
  })

  it('uses one source session and reads only headers for a progressive plan', async () => {
    const input = await fixture(true)
    const frame = input.indexOf(Buffer.from([255, 194]))
    const bytes = input.subarray(0, frame + 2 + input.readUInt16BE(frame + 2))
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        return bytes.subarray(offset, offset + length)
      },
      [sourceSessionStart]: vi.fn(),
      [sourceSessionEnd]: vi.fn(async () => {}),
    }
    const plan = await portable.explainConvert(source, recipe, { maxManagedBytes })
    expect(plan.managedMemory?.status).toBe('fits')
    expect(source[sourceSessionStart]).toHaveBeenCalledTimes(1)
    expect(source[sourceSessionEnd]).toHaveBeenCalledTimes(1)
    await expect(portable.convert(bytes, recipe, { maxManagedBytes })).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it('keeps pixels and reports for every turn, grayscale, CMYK and color JPEGs', async () => {
    const rgb = await fixture()
    const inputs = [
      rgb,
      await sharp(rgb).toColourspace('b-w').jpeg().toBuffer(),
      await sharp(rgb).toColourspace('cmyk').jpeg().toBuffer(),
      await sharp(rgb).jpeg({ progressive: true, chromaSubsampling: '4:4:4' }).toBuffer(),
    ]
    for (let turn = 1; turn <= 8; turn++) {
      const input = jpegWithExifOrientation(inputs[turn % 4] ?? rgb, turn)
      const result = await portable.convert(input, recipe, { maxManagedBytes })
      expect(result).toEqual(await convert(input, recipe))
      const metadata = await sharp(result.bytes).metadata()
      expect([metadata.width, metadata.height]).toEqual([result.width, result.height])
    }
  })

  it.each(['maxBytes', 'maxBase64Bytes'] as const)(
    'bounds fixed-size trials with %s',
    async (field) => {
      const input = await fixture()
      const fixed = { ...recipe, width: 64, height: 48, fit: 'fill' } as const
      const low = await convert(input, { ...fixed, quality: 52 })
      const limit = Math.ceil(low.size / 3)
      const request = { ...fixed, [field]: limit * (field === 'maxBytes' ? 3 : 4) }
      const ordinary = await convert(input, request)
      expect(ordinary.recipe.quality).toBeLessThan(recipe.quality)
      const { managedMemory } = await explainConvert(input, request, { maxManagedBytes: 1 })
      const required = managedMemory?.requiredBytes
      if (!required) throw new Error(managedMemory?.reason)
      expect(managedMemory?.buffers.find((b) => b.kind === 'trials')?.bytes).toBe(
        2 * limit * 3 + 101,
      )
      expect(await convert(input, request, { maxManagedBytes: required })).toEqual(ordinary)
      const sink = new Uint8ArraySink()
      await convert(input, request, { maxManagedBytes: required, sink })
      expect(sink.toUint8Array()).toEqual(ordinary.bytes)
      const short = destinationSink()
      await expect(
        convert(input, request, { maxManagedBytes: required - 1, sink: short }),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: { required, bytesWritten: 0 },
      })
      expect(short.write).not.toHaveBeenCalled()
      expect(short.abort).toHaveBeenCalledTimes(1)
    },
  )

  it('declines unknown paths without publishing any bytes', async () => {
    const input = await fixture()
    for (const request of [
      { format: 'avif', width: 16 },
      { format: 'gif', width: 12 },
      { accept: ['webp', 'avif'], width: 16 },
    ] as const) {
      const { managedMemory: plan } = await explainConvert(input, request, { maxManagedBytes })
      expect(plan?.status).toBe('unknown')
      expect(plan?.requiredBytes).toBeUndefined()
      const sink = destinationSink()
      await expect(convert(input, request, { maxManagedBytes, sink })).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        message: plan?.reason,
        details: {
          stage: 'plan',
          limit: 'maxManagedBytes',
          allowed: maxManagedBytes,
          bytesWritten: 0,
        },
      })
      expect(sink.abort).toHaveBeenCalledTimes(1)
      expect(sink.write).not.toHaveBeenCalled()
      expect(sink.close).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['Display P3', displayP3RgbProfile()],
    ['sRGB', sampledSrgbProfile()],
    ['Adobe RGB', adobeRgbProfile()],
    ['gray', grayGammaProfile('XYZ ', 2.2)],
    ['mft1', rgbLegacyLutProfile(1)],
    ['mft2', rgbLegacyLutProfile(2)],
    ['mAB', rgbLutOnlyProfile()],
  ] as const)('reserves the %s profile before decoding', async (name, profile) => {
    const jpeg =
      name === 'gray'
        ? await sharp(await fixture())
            .toColourspace('b-w')
            .jpeg()
            .toBuffer()
        : await fixture(name === 'Adobe RGB')
    const length = profile.length + 16
    const input = Buffer.concat([
      jpeg.subarray(0, 2),
      Buffer.from([255, 226, length >> 8, length & 255]),
      Buffer.from('ICC_PROFILE\0\x01\x01'),
      profile,
      jpeg.subarray(2),
    ])
    const { managedMemory } = await explainConvert(input, recipe, { maxManagedBytes: 1 })
    const required = managedMemory?.requiredBytes
    if (!required) throw new Error(managedMemory?.reason)
    expect(managedMemory?.buffers.find((b) => b.kind === 'icc')?.bytes).toBeGreaterThan(
      2 * profile.length,
    )
    const exact = await convert(input, recipe, { maxManagedBytes: required })
    expect(exact).toEqual(await convert(input, recipe))
    await expect(convert(input, recipe, { maxManagedBytes: required - 1 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { required, bytesWritten: 0 },
    })
  })

  it('rejects bad budgets and stops before reading under a tiny budget', async () => {
    const read = vi.fn(async () => new Uint8Array())
    const source = { size: 9999, read }
    for (const n of [0, -1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(convert(source, recipe, { maxManagedBytes: n })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
      await expect(explainConvert(source, recipe, { maxManagedBytes: n })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    await expect(convert(source, recipe, { maxManagedBytes: 1 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(read).not.toHaveBeenCalled()
  })

  it.each(['before', 'during', 'failure', 'slow'])(
    'awaits each sink write and ends once for %s',
    async (mode) => {
      const input = await fixture()
      const sink = destinationSink()
      const controller = new AbortController()
      const error = new Error(mode)
      if (mode === 'before') controller.abort(error)
      let active = 0
      let bytes = 0
      sink.write.mockImplementation(async (chunk) => {
        expect(++active).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 1))
        if (bytes && mode === 'during') controller.abort(error)
        if (bytes && mode === 'failure') throw error
        bytes += chunk.length
        active--
      })
      const operation = convert(input, recipe, { maxManagedBytes, sink, signal: controller.signal })
      if (mode === 'slow') {
        const result = await operation
        expect(result.size).toBe(bytes)
        expect(sink.write.mock.calls.length).toBeGreaterThan(1)
        expect(sink.close).toHaveBeenCalledTimes(1)
        expect(sink.abort).not.toHaveBeenCalled()
      } else {
        await expect(operation).rejects.toBe(error)
        expect(sink.write).toHaveBeenCalledTimes(mode === 'before' ? 0 : 2)
        expect(sink.close).not.toHaveBeenCalled()
        expect(sink.abort).toHaveBeenCalledTimes(1)
        expect(sink.abort).toHaveBeenCalledWith(error)
      }
    },
  )
})

it.each([
  ['gray', 0],
  ['palette', 3],
  ['rgb', 2],
  ['rgba', 6],
] as const)('bounds %s PNG resized to JPEG with a filled background', async (kind, colorType) => {
  const raw = sharp({ create: { width: 73, height: 45, channels: 4, background: '#b9465875' } })
  if (kind === 'gray') raw.removeAlpha().toColourspace('b-w')
  if (kind === 'rgb') raw.removeAlpha()
  const input = await raw.png(kind === 'palette' ? { palette: true, colours: 4 } : {}).toBuffer()
  expect(input[25]).toBe(colorType)
  const source = new MemorySource(input)
  const limits = inspectionLimits({})
  const metadata = await pngCodec.metadata(source, imageLimits(limits, pngCodec))
  const recipe = { format: 'jpeg', width: 37, quality: 91, background: '#123456' } as const
  const plan = await pngWorkingMemory(
    { source, codec: pngCodec, limits, metadata },
    recipe,
    'sink',
    jpegCodec,
  )
  if (!plan.requiredBytes || !plan.codec) throw Error(plan.reason)
  const { requiredBytes, codec } = plan
  const sink = new Uint8ArraySink()
  const write = vi.spyOn(sink, 'write')
  const run = async (limit: number) => {
    requireMemory(requiredBytes, limit)
    const image = await createImageLibrary([codec, jpegCodec]).open(source, {
      colorOutput: 'srgb',
    })
    await image
      .autoOrient()
      .resize({ width: 37, withoutEnlargement: true })
      .jpeg({ quality: 91, background: recipe.background })
      .toSink(sink)
  }
  await expect(run(requiredBytes - 1)).rejects.toMatchObject({
    details: { required: requiredBytes, bytesWritten: 0 },
  })
  expect(write).not.toHaveBeenCalled()
  await run(requiredBytes)
  expect(sink.toUint8Array()).toEqual((await convert(input, recipe)).bytes)
})

it('checks the JPEG trial with the largest pass even when it is smaller than the first', async () => {
  const input = await sharp({
    create: { width: 320, height: 160, channels: 3, background: 'blue' },
  })
    .jpeg({ progressive: true })
    .toBuffer()
  const image = (await images.open(input)).autoOrient()
  const { largest, trialBytes, requiredBytes, explained } = await explainJpegTrials(
    image.resize({ width: 241 }).jpeg(),
    1100,
  )
  expect(trialBytes).toBe(2301)
  const converted = jpegConversionMemory(largest.pass, jpegHeaders, trialBytes)
  expect(converted.requiredBytes).toBe(requiredBytes + jpegHeaders)
  expect(converted.buffers.at(-1)).toEqual({ kind: 'trials', bytes: 2301, outputs: ['output'] })
  expect(largest.pass.requiredBytes).toBeGreaterThan(
    explained.workingMemory?.requiredBytes ?? Infinity,
  )
  const { width, height } = largest
  const trial = image.resize({ width, height, fit: 'fill' }).jpeg()
  const sink = new Uint8ArraySink()
  const write = vi.spyOn(sink, 'write')
  const run = async (limit: number) => {
    requireMemory(requiredBytes, limit)
    await encodeWithBudget(trial, { maxWorkingBytes: limit - trialBytes, sink })
  }
  await expect(run(requiredBytes - 1)).rejects.toMatchObject({ details: { bytesWritten: 0 } })
  expect(write).not.toHaveBeenCalled()
  await run(requiredBytes)
  expect(Buffer.from(sink.toUint8Array())).toEqual(await trial.toBuffer())
})

it('covers height-first JPEG trials and caps the number of sizes checked', async () => {
  const image = (await images.open(await fixture(true))).autoOrient()
  const narrow = image.resize({ width: 1, height: 65, fit: 'fill' }).jpeg()
  const plan = await explainJpegTrials(narrow, 1000000)
  for (const height of [64, 57, 32]) {
    const trial = await explainImage(image.resize({ width: 1, height, fit: 'fill' }).jpeg(), {
      ...budget,
      destination: 'sink',
    })
    expect(trial.workingMemory?.requiredBytes).toBeLessThanOrEqual(plan.largest.pass.requiredBytes)
  }
  expect(plan.trialBytes).toBe(101 + 2 * encoderStorage({ width: 1, height: 65, options: {} }).file)
  await expect(
    explainJpegTrials(image.resize({ width: 8192, height: 1, fit: 'fill' }).jpeg(), 1000),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('selects the fewest ordered passes, then the lowest peak including earlier files', () => {
  const reader = {}
  const decoder = { kind: 'decoder', bytes: 100 } as const
  const output = (name: string, bytes: number) => ({
    name,
    reader,
    batchBytes: 1,
    destination: 'collect' as const,
    retainedBytes: 5,
    buffers: [
      decoder,
      { kind: 'encoder' as const, bytes },
      { kind: 'collection' as const, bytes: 10 },
    ],
  })
  const items = [output('a', 50), output('b', 30), output('c', 10)]
  expect(planPasses(items, 220).passes).toHaveLength(1)
  // [a,b] [c] fits at 200. [a] [b,c] only needs 165.
  const split = planPasses(items, 200)
  expect(split.passes.map((p) => p.outputs)).toEqual([['a'], ['b', 'c']])
  expect(split.peak).toBe(165)
  expect(split.passes[1]?.buffers[0]).toEqual({ kind: 'previous-outputs', bytes: 5, outputs: [] })
  expect(planPasses(items, 160)).toMatchObject({
    peak: 160,
    fits: true,
    passes: [{ outputs: ['a'] }, { outputs: ['b'] }, { outputs: ['c'] }],
  })
  expect(planPasses(items, 159)).toMatchObject({ peak: 160, fits: false })
  expect(planPasses(items, 220, 1).passes).toHaveLength(3)
})

it('keeps incompatible readers apart and each writer private', () => {
  const reader = {}
  const buffers = [
    { kind: 'decoder', bytes: 60 },
    { kind: 'encoder', bytes: 10 },
  ] as const
  const output = {
    name: 'a',
    reader,
    batchBytes: 1,
    destination: 'sink',
    retainedBytes: 0,
    buffers,
  } as const
  const plan = planPasses(
    [
      output,
      { ...output, name: 'b' },
      { ...output, name: 'c', reader: {} },
      { ...output, name: 'd' },
    ],
    100,
  )
  expect(plan.passes.map((p) => p.requiredBytes)).toEqual([80, 70, 70])
  expect(
    planPasses(
      Array.from({ length: 9 }, (_, i) => ({ ...output, name: String(i) })),
      200,
    ).passes.map((p) => p.outputs.length),
  ).toEqual([5, 4])
  const cached = planPasses(
    [
      { ...output, retainedFilters: 11 },
      { ...output, name: 'b', reader: {} },
    ],
    80,
  )
  expect(cached).toMatchObject({ peak: 81, fits: false })
  expect(cached.passes[1]?.buffers[0]).toEqual({ kind: 'previous-filters', bytes: 11, outputs: [] })
  expect(() => planPasses([{ ...output, buffers: [] }], 100)).toThrow()
})

it.each(['jpeg', 'png'] as const)('bounds shrinking %s trials through convert', async (format) => {
  const raw = sharp(
    Uint8Array.from({ length: 157 * 127 * 4 }, (_, i) => (i * 17) ^ (i >>> 6)),
    { raw: { width: 157, height: 127, channels: 4 } },
  )
  const input = await raw.toFormat(format).toBuffer()
  for (const cap of [{ maxBytes: 1200 }, { maxBase64Bytes: 1600 }]) {
    const recipe = { format: 'jpeg', width: 128, fit: 'inside', ...cap } as const
    const ordinary = await convert(input, recipe)
    expect(ordinary.width).toBeLessThan(128)
    const { managedMemory } = await explainConvert(input, recipe, { maxManagedBytes: 1 })
    const required = managedMemory?.requiredBytes
    if (!required) throw Error(managedMemory?.reason)
    expect(await convert(input, recipe, { maxManagedBytes: required })).toEqual(ordinary)
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    await expect(
      convert(input, recipe, { maxManagedBytes: required - 1, sink }),
    ).rejects.toMatchObject({ details: { required, bytesWritten: 0 } })
    expect(write).not.toHaveBeenCalled()
  }
})

it('fills PNG alpha at the exact JPEG sink limit', async () => {
  const input = await sharp({
    create: { width: 57, height: 49, channels: 4, background: '#af181880' },
  })
    .png()
    .toBuffer()
  const request = { format: 'jpeg', width: 30, background: '#070918' } as const
  const ordinary = await convert(input, request)
  const { managedMemory } = await explainConvert(input, request, {
    destination: 'sink',
    maxManagedBytes: 1,
  })
  const required = managedMemory?.requiredBytes
  if (!required) throw Error(managedMemory?.reason)
  const sink = new Uint8ArraySink()
  const write = vi.spyOn(sink, 'write')
  await expect(
    convert(input, request, { maxManagedBytes: required - 1, sink }),
  ).rejects.toMatchObject({ details: { required, bytesWritten: 0 } })
  expect(write).not.toHaveBeenCalled()
  const exact = new Uint8ArraySink()
  await convert(input, request, { maxManagedBytes: required, sink: exact })
  expect(exact.toUint8Array()).toEqual(ordinary.bytes)
})

it('distinguishes unsupported output, verification and insufficient header space', async () => {
  const input = await fixture()
  const maxManagedBytes = 16 << 20
  await expect(
    portable.convertMany(input, { poster: { format: 'avif' } }, { maxManagedBytes }),
  ).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    details: { alternatives: [{ change: 'format', sameOutput: false }] },
  })
  const sink = new Uint8ArraySink()
  await expect(
    convert(new MemorySource(input), { format: 'jpeg' }, { sink, maxManagedBytes, verify: true }),
  ).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    details: { alternatives: [{ change: 'collect', sameOutput: true }] },
  })
  await expect(
    convert(new Blob([Uint8Array.from(input)]), { format: 'jpeg' }, { maxManagedBytes: 1 }),
  ).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
    details: {
      allowed: 1,
      alternatives: [{ change: 'explainConvert', sameOutput: false }],
      bytesWritten: 0,
    },
  })
})

it('refuses impossible jobs while the entire shared limit is in use', async () => {
  const input = await fixture()
  const recipe = { format: 'jpeg', width: 29 } as const
  const { managedMemory } = await explainConvert(input, recipe, {
    destination: 'sink',
    maxManagedBytes: 1,
  })
  const cap = managedMemory?.requiredBytes
  if (!cap) throw Error(managedMemory?.reason)
  const memoryBudget = new portable.MemoryBudget(cap)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const sink = { write: vi.fn(async () => {}), async close() {}, abort: vi.fn(async () => {}) }
  const held = convert(input, recipe, {
    memoryBudget,
    sink: {
      ...sink,
      async write() {
        entered.resolve()
        await release.promise
      },
    },
  })
  await entered.promise
  const next = new Uint8ArraySink()
  const waiting = convert(input, recipe, { memoryBudget, sink: next })
  try {
    const options = { memoryBudget, sink }
    await expect(convert(input, { ...recipe, width: 211 }, options)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { allowed: cap, bytesWritten: 0 },
    })
    await expect(
      convert(input, recipe, { ...options, maxManagedBytes: cap - 1 }),
    ).rejects.toMatchObject({ details: { allowed: cap - 1, required: cap } })
    await expect(
      portable.convertMany(input, { a: recipe }, { memoryBudget }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    // A repeatable source fits the early inspection without filling the
    // inner read-ahead cache. The ordinary pass still uses the cache.
    await expect(
      convert(new MemorySource(input), { ...recipe, width: 211 }, options),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { allowed: cap },
    })
    const gray = await uploadImage().toColourspace('grey16').png().toBuffer()
    await expect(convert(gray, recipe, options)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    // A view with an offset and a trailing unknown chunk. A full copy
    // would exceed the unused pages of the running conversion.
    const webp = await uploadImage().webp().toBuffer()
    const extra = Buffer.alloc(2 << 20)
    extra.write('JUNK')
    extra.writeUInt32LE(extra.length - 8, 4)
    const file = Buffer.concat([Buffer.alloc(17), webp, extra]).subarray(17)
    file.writeUInt32LE(file.length - 8, 4)
    await expect(convert(file, recipe, options)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining('extra chunks'),
    })
    expect(memoryBudget.usedBytes).toBe(cap)
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalledTimes(5)
  } finally {
    release.resolve()
    await held
    await waiting
  }
  expect(next.toUint8Array()).toEqual((await convert(input, recipe)).bytes)
  expect(memoryBudget.usedBytes).toBe(0)
})

it('can reject a gray PNG beside a tiny upload or a Blob', async () => {
  const gray = await uploadImage().toColourspace('grey16').png().toBuffer()
  const tiny = sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
  const blob = new Blob([Uint8Array.from(await fixture()), new Uint8Array(262144)])
  const recipe = { format: 'jpeg', width: 29 } as const
  for (const file of [blob, await tiny.clone().png().toBuffer(), await tiny.webp().toBuffer()]) {
    const { managedMemory } = await explainConvert(file, recipe, {
      destination: 'sink',
      maxManagedBytes: 1,
    })
    if (!managedMemory?.requiredBytes) throw Error(managedMemory?.reason)
    const memoryBudget = new portable.MemoryBudget(managedMemory.requiredBytes)
    const ordinary = await convert(file, recipe)
    const sink = new Uint8ArraySink()
    const close = sink.close.bind(sink)
    sink.close = async () => {
      await expect(
        convert(gray, recipe, { memoryBudget, signal: AbortSignal.timeout(2000) }),
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        details: { bytesWritten: 0 },
      })
      await close()
    }
    await convert(file, recipe, { memoryBudget, sink })
    expect(sink.toUint8Array()).toEqual(ordinary.bytes)
    expect(memoryBudget.usedBytes).toBe(0)
  }
})

it('shares a FIFO limit across 50 jobs, including cancelled waiters and failing sinks', async () => {
  const { MemoryBudget } = portable
  const bytes = await fixture()
  const sizes = await Promise.all(
    [17, 29, 45].map(async (width) => {
      const recipe = { format: 'jpeg', width } as const
      const { managedMemory } = await portable.explainConvert(bytes, recipe, {
        maxManagedBytes: 1,
        destination: 'sink',
      })
      if (!managedMemory?.requiredBytes) throw Error(managedMemory?.reason)
      return { recipe, cost: managedMemory.requiredBytes }
    }),
  )
  const memoryBudget = new MemoryBudget(2 * Math.max(...sizes.map((s) => s.cost)))
  const started: number[] = []
  const expected: number[] = []
  let active = 0,
    peak = 0,
    seed = 393
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const held = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const controllers = Array.from({ length: 50 }, () => new AbortController())
  const aborts = new Set<number>()
  const jobs = controllers.map(async (controller, i) => {
    const size = sizes[random() % sizes.length]
    if (!size) throw Error()
    if (i > 2 && random() % 4 === 1) aborts.add(i)
    else expected.push(i)
    let live = false
    const release = () => {
      if (live) active -= size.cost
      live = false
    }
    const sink = {
      async write() {
        if (live) return
        live = true
        active += size.cost
        peak = Math.max(peak, active)
        started.push(i)
        expect(memoryBudget.usedBytes).toBeGreaterThanOrEqual(active)
        expect(memoryBudget.usedBytes).toBeLessThanOrEqual(memoryBudget.maxBytes)
        if (!i) {
          entered.resolve()
          await held.promise
        }
        await new Promise((resolve) => setTimeout(resolve, 2))
        if (i % 11 === 7) throw Error('sink failure')
      },
      async close() {
        release()
      },
      async abort() {
        release()
      },
    }
    return portable.convert(bytes, size.recipe, { signal: controller.signal, sink, memoryBudget })
  })
  const done = Promise.allSettled(jobs)
  await entered.promise
  for (const i of aborts) controllers[i]?.abort()
  await expect(
    portable.convert(bytes, { format: 'avif', width: 16 }, { memoryBudget }),
  ).rejects.toThrow('no bound')
  held.resolve()
  const results = await done
  for (const [i, result] of results.entries())
    expect(result.status).toBe(aborts.has(i) || i % 11 === 7 ? 'rejected' : 'fulfilled')
  expect(started).toEqual(expected)
  expect(active).toBe(0)
  expect(peak).toBeLessThanOrEqual(memoryBudget.maxBytes)
  expect(peak).toBeGreaterThan(memoryBudget.maxBytes / 2)
  expect(memoryBudget.usedBytes).toBe(0)
})

it('chooses the fewest JPEG passes that fit and charges earlier files', async () => {
  const input = await fixture(true)
  const recipes = {
    large: { format: 'jpeg', width: 149 },
    medium: { format: 'jpeg', width: 87 },
    small: { format: 'jpeg', width: 37 },
  } as const
  const expected = await portable.convertMany(input, recipes)
  const whole = await portable.explainConvertMany(input, recipes)
  expect(whole.strategy.passes.map((p) => p.outputs)).toEqual([Object.keys(recipes)])
  const minimum = await portable.explainConvertMany(input, recipes, { maxManagedBytes: 1 })
  const required = minimum.managedMemory.requiredBytes
  if (!required) throw Error(minimum.managedMemory.reason)
  const memoryBudget = new portable.MemoryBudget(required)
  const plan = await portable.explainConvertMany(input, recipes, { memoryBudget })
  expect(plan.strategy.passes.length).toBeGreaterThan(1)
  expect(plan.strategy.passes.flatMap((p) => p.outputs)).toEqual(Object.keys(recipes))
  expect(plan.strategy.passes[1]?.retained.some((b) => b.kind === 'previous-outputs')).toBe(true)
  expect(await portable.convertMany(input, recipes, { memoryBudget })).toEqual(expected)
  expect(memoryBudget.usedBytes).toBe(0)
  await expect(
    portable.convertMany(input, recipes, { maxManagedBytes: required - 1 }),
  ).rejects.toMatchObject({ details: { required, bytesWritten: 0 } })
})

it('separates different damage policies and counts repeated searches in the plan', async () => {
  const input = await fixture()
  const recipes = {
    a: { format: 'jpeg', width: 101 },
    b: { format: 'jpeg', width: 77, tolerantDecoding: false },
    c: { format: 'jpeg', width: 89, maxBytes: 1200 },
  } as const
  const plan = await portable.explainConvertMany(input, recipes)
  expect(plan.strategy.repeat).toBe('quality-and-size')
  expect(plan.outputs.c?.strategy?.repeat).toBe('quality-and-size')
  expect(plan.strategy.passes.map((p) => p.outputs)).toEqual([['a'], ['b'], ['c']])
  const maxManagedBytes = plan.managedMemory.requiredBytes
  if (!maxManagedBytes) throw Error(plan.managedMemory.reason)
  expect(await portable.convertMany(input, recipes, { maxManagedBytes })).toEqual(
    await portable.convertMany(input, recipes),
  )
})

it('reserves PNG filters and collected files across passes', async () => {
  const input = await sharp(await fixture())
    .ensureAlpha(0.5)
    .png()
    .toBuffer()
  const recipes = {
    png: { format: 'png', width: 107 },
    jpeg: { format: 'jpeg', width: 79, background: '#ffff00' },
  } as const
  const plan = await portable.explainConvertMany(input, recipes)
  expect(plan.strategy.passes[1]?.retained.map((b) => b.kind)).toEqual([
    'previous-outputs',
    'previous-filters',
  ])
  const maxManagedBytes = plan.managedMemory.requiredBytes
  if (!maxManagedBytes) throw Error(plan.managedMemory.reason)
  expect(await portable.convertMany(input, recipes, { maxManagedBytes })).toEqual(
    await portable.convertMany(input, recipes),
  )
  await expect(
    portable.convertMany(input, recipes, { maxManagedBytes: maxManagedBytes - 1 }),
  ).rejects.toMatchObject({ details: { required: maxManagedBytes, bytesWritten: 0 } })
})

it('checks a screenshot file limit even without a starting width', async () => {
  const png = await sharp(await fixture())
    .ensureAlpha(0.5)
    .png()
    .toBuffer()
  const recipe = { format: 'jpeg', maxBytes: 200000, background: '#ffffff' } as const
  const expected = await convert(png, recipe)
  const { managedMemory } = await explainConvert(png, recipe, { maxManagedBytes: 1 })
  const maxManagedBytes = managedMemory?.requiredBytes
  if (!maxManagedBytes) throw Error(managedMemory?.reason)
  expect(await convert(png, recipe, { maxManagedBytes })).toEqual(expected)
  await expect(
    convert(png, recipe, { maxManagedBytes: maxManagedBytes - 1 }),
  ).rejects.toMatchObject({ details: { required: maxManagedBytes, bytesWritten: 0 } })
})

describe('managed WebP pictures', () => {
  const samples = () =>
    sharp(
      Uint8Array.from({ length: 67 * 51 * 4 }, (_, i) => (i * 37) ^ (i >>> 4)),
      { raw: { width: 67, height: 51, channels: 4 } },
    )
  it('runs each reader and writer at the exact reservation and refuses one byte less', async () => {
    const png = await samples().png().toBuffer()
    const alpha = await samples().webp().toBuffer()
    const lossless = await samples().webp({ lossless: true }).toBuffer()
    const opaque = await samples().removeAlpha().webp().toBuffer()
    for (const [input, recipe] of [
      [png, { format: 'webp', width: 45, maxBytes: 1500 }],
      [png, { format: 'webp', width: 45, lossless: true }],
      [alpha, { format: 'webp', width: 45 }],
      [lossless, { format: 'png', width: 45 }],
      [alpha, { format: 'png', width: 59, maxBytes: 3800 }],
      [opaque, { format: 'jpeg', width: 45 }],
      [alpha, { format: 'jpeg', width: 45, maxBytes: 1000, background: '#123456' }],
      [await fixture(), { format: 'webp', width: 53, maxBytes: 750 }],
    ] as const) {
      const { managedMemory } = await explainConvert(input, recipe, { maxManagedBytes: 1 })
      const maxManagedBytes = managedMemory?.requiredBytes
      if (!maxManagedBytes) throw Error(managedMemory?.reason)
      expect(await convert(input, recipe, { maxManagedBytes })).toEqual(
        await convert(input, recipe),
      )
      await expect(
        convert(input, recipe, { maxManagedBytes: maxManagedBytes - 1 }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { bytesWritten: 0 } })
    }
  })
  it('reserves each mixed output and the files kept between passes', async () => {
    const input = await fixture()
    const recipes = {
      small: { format: 'webp', width: 32 },
      medium: { format: 'webp', width: 64, lossless: true },
      large: { format: 'webp', width: 119, quality: 100 },
      copy: { format: 'jpeg', width: 75 },
    } as const
    const plan = await portable.explainConvertMany(input, recipes)
    const max = plan.managedMemory.requiredBytes
    if (!max) throw Error(plan.managedMemory.reason)
    const memoryBudget = new portable.MemoryBudget(max)
    expect(await portable.convertMany(input, recipes, { memoryBudget })).toEqual(
      await portable.convertMany(input, recipes),
    )
    expect(memoryBudget.usedBytes).toBe(0)
    await expect(
      portable.convertMany(input, recipes, { maxManagedBytes: max - 1 }),
    ).rejects.toMatchObject({ details: { bytesWritten: 0 } })
  })
  it('writes WebP from a baseline JPEG or a still WebP stream', async () => {
    for (const input of [await fixture(), await samples().webp().toBuffer()]) {
      const stream = () =>
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(input)
            c.close()
          },
        })
      const recipe = { format: 'webp', width: 45 } as const
      const inputBytes = input.length
      const { managedMemory } = await portable.explainConvert(stream(), recipe, {
        inputBytes,
        maxManagedBytes: 1,
      })
      const maxManagedBytes = managedMemory?.requiredBytes
      if (!maxManagedBytes) throw Error(managedMemory?.reason)
      expect(await portable.convert(stream(), recipe, { inputBytes, maxManagedBytes })).toEqual(
        await portable.convert(input, recipe),
      )
    }
  })
})

describe('managed upload checks', () => {
  const make = () =>
    sharp({ create: { width: 57, height: 45, channels: 4, background: '#99665577' } })
      .withExif({
        IFD0: { Make: 'Camera', Artist: 'Owner' },
      })
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:p="http://ns.adobe.com/photoshop/1.0/" p:Credit="Studio"/></rdf:RDF></x:xmpmeta>',
      )
  it('charges nothing for spelling out the defaults and explains profile preservation', async () => {
    const file = await fixture()
    const options = { maxManagedBytes: 1e8 }
    const recipe = { format: 'webp', width: 117 } as const
    const defaults = { ...recipe, color: 'srgb', metadata: 'none' } as const
    expect((await explainConvert(file, defaults, options)).managedMemory).toEqual(
      (await explainConvert(file, recipe, options)).managedMemory,
    )
    expect((await convert(file, defaults, options)).bytes).toEqual(
      (await convert(file, recipe)).bytes,
    )
    expect(
      (await explainConvert(file, { ...recipe, color: 'keep' }, options)).managedMemory,
    ).toEqual((await explainConvert(file, recipe, options)).managedMemory)
  })
  it('checks the final bytes with the saved camera tags on all three inputs', async () => {
    const jpeg = await make().jpeg().toBuffer()
    const png = await make().png().toBuffer()
    const webp = await make().webp().toBuffer()
    const options = { describe: true, verify: true }
    for (const [input, choice] of [
      [jpeg, { format: 'jpeg' }],
      [jpeg, { format: 'webp', maxBytes: 1200 }],
      [png, { format: 'jpeg', background: '#ff0000' }],
      [png, { format: 'png' }],
      [png, { format: 'webp' }],
      [webp, { format: 'webp', lossless: true }],
      [webp, { format: 'png' }],
    ] as const) {
      const recipe = { ...choice, width: 35, metadata: 'basic', color: 'srgb' } as const
      const expected = await convert(input, recipe, options)
      const { managedMemory } = await explainConvert(input, recipe, {
        ...options,
        maxManagedBytes: 1,
      })
      const max = managedMemory?.requiredBytes
      if (!max) throw Error(managedMemory?.reason)
      const memoryBudget = new portable.MemoryBudget(max)
      const output = await convert(input, recipe, { ...options, memoryBudget })
      expect(output).toEqual(expected)
      expect((await sharp(output.bytes).metadata()).exif?.includes('Camera')).toBe(true)
      expect(Buffer.from(output.bytes).includes('Studio')).toBe(true)
      expect(memoryBudget.usedBytes).toBe(0)
      await expect(
        convert(input, recipe, { ...options, maxManagedBytes: max - 1 }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { bytesWritten: 0 } })
    }
  })
  it('verifies a mixed batch under one reservation', async () => {
    const input = await make().jpeg().toBuffer()
    const recipes = {
      photo: { format: 'jpeg', width: 33 },
      small: { format: 'webp', lossless: true, width: 21, metadata: 'basic' },
    } as const
    const options = { verify: true, describe: true }
    const plan = await portable.explainConvertMany(input, recipes, options)
    const maxManagedBytes = plan.managedMemory.requiredBytes
    if (!maxManagedBytes) throw Error(plan.managedMemory.reason)
    expect(await portable.convertMany(input, recipes, { ...options, maxManagedBytes })).toEqual(
      await portable.convertMany(input, recipes, options),
    )
  })
})

it('checks a streamed JPEG before releasing its WebP reservation', async () => {
  const bytes = await fixture()
  const stream = () => new Blob([Uint8Array.from(bytes)]).stream()
  const options = { inputBytes: bytes.length, describe: true, verify: true, maxManagedBytes: 1 }
  const recipe = { format: 'webp', width: 93, metadata: 'basic', color: 'srgb' } as const
  const { managedMemory } = await portable.explainConvert(stream(), recipe, options)
  const maxManagedBytes = managedMemory?.requiredBytes
  if (!maxManagedBytes) throw Error(managedMemory?.reason)
  const actual = await portable.convert(stream(), recipe, { ...options, maxManagedBytes })
  expect(actual.bytes).toEqual((await portable.convert(bytes, recipe)).bytes)
  expect(actual.checks?.length).toBeGreaterThan(0)
})

it('keeps the WebP writer pages until the final copy and reserves the whole file in the next pass', async () => {
  const input = await fixture()
  const first = { format: 'webp', width: 117, quality: 100 } as const
  const recipes = { a: first, b: { format: 'jpeg', width: 113 } } as const
  const plan = await portable.explainConvertMany(input, recipes, { maxManagedBytes: 1e8 })
  const bytes = plan.outputs.a?.managedMemory?.buffers.find((b) => b.kind === 'collection')?.bytes
  if (!bytes) throw Error('Missing collected file')
  expect(plan.strategy.passes[1]?.retained.find((b) => b.kind === 'previous-outputs')?.bytes).toBe(
    bytes,
  )
  const writes = vi.spyOn(Uint8ArraySink.prototype, 'write')
  try {
    const result = await portable.convert(input, first, { maxManagedBytes: 1e8 })
    expect(writes).not.toHaveBeenCalled()
    expect(result.bytes.buffer.byteLength).toBe(result.bytes.length)
    expect(result.bytes).toEqual((await portable.convert(input, first)).bytes)
  } finally {
    writes.mockRestore()
  }
})

const uploadImage = () =>
  sharp({ create: { width: 73, height: 47, channels: 4, background: '#a0406077' } })

async function exactUpload(input: Uint8Array, recipe: ConvertRecipe) {
  const options = { describe: true, verify: true }
  const plan = await explainConvert(input, recipe, { ...options, maxManagedBytes: 1 })
  const maxManagedBytes = plan.managedMemory?.requiredBytes
  if (!maxManagedBytes) throw Error(plan.managedMemory?.reason)
  const memoryBudget = new portable.MemoryBudget(maxManagedBytes)
  expect(await convert(input, recipe, { ...options, memoryBudget })).toEqual(
    await convert(input, recipe, options),
  )
  expect(memoryBudget.usedBytes).toBe(0)
  await expect(
    convert(input, recipe, { ...options, maxManagedBytes: maxManagedBytes - 1 }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { bytesWritten: 0 } })
  return plan.managedMemory?.buffers
}

it('reserves the PNG profile before converting to sRGB', async () => {
  await exactUpload(await uploadImage().withIccProfile('p3').png().toBuffer(), {
    format: 'jpeg',
    width: 23,
    metadata: 'basic',
  })
})

it('uses the pinned WebP color transform on the bounded decoder', async () => {
  await exactUpload(await uploadImage().withIccProfile('p3').webp().toBuffer(), {
    format: 'png',
    width: 32,
    metadata: 'basic',
  })
})

it.each(['png', 'webp'] as const)(
  'charges the oriented %s store and transposes the resize',
  async (format) => {
    const input = await uploadImage().withMetadata({ orientation: 6 }).toFormat(format).toBuffer()
    const buffers = await exactUpload(input, { format: 'webp', width: 21, maxBytes: 5000 })
    expect(buffers?.find((b) => b.kind === 'orientation')?.bytes).toBeGreaterThanOrEqual(
      21 * 33 * 4,
    )
  },
)

async function threeWidths(input: Uint8Array, format: 'jpeg' | 'png', metadata: 'basic' | 'none') {
  const output = { format, metadata, color: 'srgb' } as const
  const recipes = {
    small: { ...output, width: 320 },
    medium: { ...output, width: 800 },
    large: { ...output, width: 1600 },
  }
  const plan = await portable.explainConvertMany(input, recipes, { maxManagedBytes: 1 })
  const maxManagedBytes = plan.managedMemory.requiredBytes
  if (!maxManagedBytes) throw Error(plan.managedMemory.reason)
  expect(await portable.convertMany(input, recipes, { maxManagedBytes })).toEqual(
    await portable.convertMany(input, recipes),
  )
  await expect(
    portable.convertMany(input, recipes, { maxManagedBytes: maxManagedBytes - 1 }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { bytesWritten: 0 } })
}
it('keeps the original JPEG size for two outputs', async () => {
  const input = await sharp({
    create: { width: 500, height: 37, channels: 3, background: 'purple' },
  })
    .jpeg()
    .toBuffer()
  await exactUpload(input, { format: 'jpeg' })
  await threeWidths(input, 'jpeg', 'none')
})

it.each(['png', 'jpeg'] as const)(
  'bounds original PNG size for %s and shared basic tags',
  async (format) => {
    const input = await sharp({
      create: { width: 500, height: 37, channels: 4, background: '#a0222277' },
    })
      .png()
      .toBuffer()
    await exactUpload(input, { format, width: 800 })
    await threeWidths(input, format, 'basic')
  },
)

it.each(['jpeg', 'png', 'webp'] as const)(
  'bounds a turned %s region and a centered cover crop',
  async (format) => {
    const input = await uploadImage().withMetadata({ orientation: 6 }).toFormat(format).toBuffer()
    const recipe = { format: 'webp', width: 19, height: 19, fit: 'cover' } as const
    await exactUpload(input, recipe)
    const region = { x: 1, y: 2, width: 41, height: 59 }
    await exactUpload(input, { ...recipe, region, metadata: 'basic' })
    await exactUpload(input, { format: 'jpeg', region, width: 33, maxBytes: 4096 })
  },
)
it('charges all progressive coefficients for an unaligned crop', async () => {
  const buffers = await exactUpload(await fixture(true), {
    format: 'jpeg',
    region: { x: 5, y: 7, width: 201, height: 129 },
    width: 32,
  })
  expect(buffers?.some((b) => b.kind === 'coefficients')).toBe(true)
})

it.each(['jpeg', 'webp', 'png'] as const)(
  'keeps the native 16-bit resize before %s encoding',
  async (format) => {
    const input = await uploadImage().toColourspace('rgb16').png().toBuffer()
    expect(input[24]).toBe(16)
    await exactUpload(input, { format, width: 27, height: 29, fit: 'cover' })
  },
)

it('counts the packed even rows of an odd Adam7 PNG', async () => {
  const input = await uploadImage().toColourspace('rgb16').png({ progressive: true }).toBuffer()
  expect(input[28]).toBe(1)
  const buffers = await exactUpload(input, { format: 'png', width: 27 })
  const row = 73 * 8
  expect(buffers?.find((b) => b.kind === 'decode-bands')?.bytes).toBe(
    row * 24 + 4 * (row + 1) + 2 * row * 32,
  )
})

it('asks for the HEIC import before explaining the unbounded reader', async () => {
  const file = Buffer.from(
    '000000206674797068656963000000006d6966316d696166686569636d736631',
    'hex',
  )
  const recipe = { format: 'jpeg' } as const
  const recipes = { preview: recipe }
  const memoryBudget = new portable.MemoryBudget(16 << 20)
  const options = { memoryBudget }
  const refusal = {
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringMatching(
      /Import experimentalHeicCodec.*HEIC reader has no managed memory bound.*limits.maxPixels/u,
    ),
    details: { limit: 'maxManagedBytes', bytesWritten: 0 },
  }
  for (const run of [
    () => convert(file, recipe, options),
    () => explainConvert(file, recipe, options),
    () => portable.convertMany(file, recipes, options),
    () => portable.explainConvertMany(file, recipes, options),
  ]) {
    await expect(run()).rejects.toMatchObject(refusal)
    expect(memoryBudget.usedBytes).toBe(0)
  }
  const { experimentalHeicCodec } = await import('../src/codec-entries/experimental/heic.ts')
  const optedIn = convert(file, recipe, { memoryBudget, codecs: [experimentalHeicCodec] })
  await expect(optedIn).rejects.toThrow('reader has no managed memory bound')
  await expect(optedIn).rejects.not.toThrow('Import')
  expect(memoryBudget.usedBytes).toBe(0)
})

it.each(['avif', 'heic'] as const)(
  'names the %s reader and a usable pixel limit',
  async (format) => {
    const input = Buffer.concat([
      Buffer.from(
        '0000001866747970' +
          Buffer.from(format).toString('hex') +
          '00000000' +
          Buffer.from(format).toString('hex'),
        'hex',
      ),
      Buffer.alloc(64),
    ])
    const sink = new Uint8ArraySink()
    await expect(
      convert(input, { format: 'jpeg', width: 32 }, { maxManagedBytes: 1e8, sink }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringMatching(new RegExp(`${format}.*reader.*limits[.]maxPixels`, 'iu')),
      details: { bytesWritten: 0 },
    })
  },
)

it('explains the input reader before suggesting a writer', async () => {
  const input = await uploadImage().avif().toBuffer()
  const { managedMemory } = await explainConvert(
    input,
    { format: 'jpeg' },
    { maxManagedBytes: 1e8 },
  )
  expect(managedMemory?.reason).toMatch(/AVIF reader.*limits[.]maxPixels/u)
})

it('checks JPEG scan markers beyond the first page of a byte array', async () => {
  const input = Buffer.concat([await fixture(), Buffer.alloc(262144)])
  await exactUpload(input, { format: 'jpeg', width: 32, metadata: 'basic' })
})

it('names the data reader for 16-bit gray PNG in both plans', async () => {
  const input = await uploadImage().removeAlpha().toColourspace('grey16').png().toBuffer()
  const request = { format: 'png', width: 23 } as const
  const options = { maxManagedBytes: 1e8 }
  const reason = /16-bit gray.*PNG.*limits[.]maxPixels/u
  const plan = await explainConvert(input, request, options)
  expect(plan.managedMemory?.reason).toMatch(reason)
  await expect(portable.explainConvertMany(input, { a: request }, options)).rejects.toThrow(reason)
  await expect(portable.convertMany(input, { a: request }, options)).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    details: { bytesWritten: 0 },
  })
})

it('describes an unchanged JPEG and a kept PNG profile exactly as single outputs', async () => {
  const options = { describe: true, verify: true }
  for (const [input, a] of [
    [await fixture(), { accept: ['jpeg'] }],
    [await uploadImage().withIccProfile('p3').png().toBuffer(), { format: 'png', color: 'keep' }],
  ] as const) {
    const one = await portable.explainConvert(input, a, options)
    const group = await portable.explainConvertMany(input, { a }, options)
    const result = await portable.convertMany(input, { a }, options)
    expect(group.outputs.a).toEqual(one)
    expect(one.unchanged).toBe(result.a.unchanged)
    expect(one.recipe).toEqual(result.a.recipe)
  }
})

it('plans named data outputs without promising a memory bound', async () => {
  const input = await uploadImage().removeAlpha().toColourspace('grey16').png().toBuffer()
  const a = { format: 'png', width: 23 } as const
  const plan = await portable.explainConvertMany(input, { a })
  expect(plan.outputs.a).toEqual(await portable.explainConvert(input, a))
  expect(plan.managedMemory.status).toBe('unknown')
  expect(plan.managedMemory.reason).toMatch(/16-bit gray.*PNG/u)
  const result = await portable.convertMany(input, { a })
  expect(plan.outputs.a?.width).toBe(result.a.width)
})

it('prices the padded canvas and the filled rows for each still writer', async () => {
  const recipe = { fit: 'contain', width: 55, height: 55, background: '#125678' } as const
  for (const kind of ['jpeg', 'png', 'webp'] as const) {
    const input = await uploadImage().toFormat(kind).toBuffer()
    for (const format of ['jpeg', 'png', 'webp'] as const)
      await exactUpload(input, { ...recipe, format })
  }
})

it('prices the new alpha channel on a clear canvas, including verification', async () => {
  const recipe = { fit: 'contain', width: 37, height: 37, background: 'transparent' } as const
  for (const kind of ['jpeg', 'png', 'webp'] as const) {
    const input = await uploadImage().removeAlpha().toFormat(kind).toBuffer()
    for (const format of ['webp', 'png'] as const) await exactUpload(input, { ...recipe, format })
  }
  const deep = await uploadImage().removeAlpha().toColourspace('rgb16').png().toBuffer()
  await exactUpload(deep, { ...recipe, format: 'png' })
})

it('keeps the input RGB profile with each bounded still writer', async () => {
  for (const kind of ['jpeg', 'png', 'webp'] as const) {
    const input = await uploadImage().withIccProfile('p3').toFormat(kind).toBuffer()
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      await exactUpload(input, { format, width: 31, color: 'keep', metadata: 'basic' })
    }
  }
})

it('uses the ordinary format search and original file under one limit', async () => {
  const jpg = await fixture()
  await exactUpload(jpg, { accept: ['jpeg'] })
  expect(
    (await explainConvert(jpg, { accept: ['jpeg'] }, { maxManagedBytes: 1e8 })).unchanged,
  ).toBe(true)
  for (const input of [
    jpg,
    await uploadImage().png().toBuffer(),
    await uploadImage().webp().toBuffer(),
  ])
    await exactUpload(input, { accept: ['webp', 'jpeg'], width: 43, maxBytes: 1400 })
  const plan = await explainConvert(jpg, { accept: ['webp', 'avif'] }, { maxManagedBytes: 1 })
  expect(plan.managedMemory?.reason).toContain('AVIF')
})

it('bounds PNG trials from JPEG and deep PNG through the final size', async () => {
  const photo = await fixture()
  const png = await sharp(photo).toColourspace('rgb16').png().toBuffer()
  for (const input of [photo, png]) {
    await exactUpload(input, { format: 'png', width: 57, maxBytes: 5800 })
    await exactUpload(input, { accept: ['png', 'webp', 'jpeg'], width: 39, maxBytes: 3000 })
  }
  await exactUpload(photo, { format: 'png', width: 33 })
})

it('releases JPEG filters when a kept profile falls back to sRGB in a group', async () => {
  const input = await sharp(await fixture())
    .toColourspace('cmyk')
    .jpeg()
    .toBuffer()
  const recipes = {
    a: { format: 'jpeg', width: 43, color: 'keep' },
    b: { accept: ['webp', 'jpeg'], width: 59, maxBytes: 200000 },
  } as const
  const options = { verify: true, describe: true }
  const plan = await portable.explainConvertMany(input, recipes, { ...options, maxManagedBytes: 1 })
  const maxManagedBytes = plan.managedMemory.requiredBytes
  if (!maxManagedBytes) throw Error(plan.managedMemory.reason)
  expect(plan.outputs.a?.recipe.color).toBe('srgb')
  expect(await portable.convertMany(input, recipes, { ...options, maxManagedBytes })).toEqual(
    await portable.convertMany(input, recipes, options),
  )
  await expect(
    portable.convertMany(input, recipes, { ...options, maxManagedBytes: maxManagedBytes - 1 }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { bytesWritten: 0 } })
})
