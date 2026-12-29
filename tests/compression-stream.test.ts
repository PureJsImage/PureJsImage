import {
  constants,
  crc32,
  deflateRawSync,
  deflateSync,
  gzipSync,
  inflateRawSync,
  inflateSync,
} from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { browserRuntime } from '../src/browser-runtime.ts'
import { inflateWebPng } from '../src/codecs/png-inflate.ts'
import { zlibDeflate } from '../src/compression/deflate.ts'
import { createDeflateEncoder } from '../src/compression/deflate-stream.ts'
import { inflateChunks } from '../src/compression/inflate.ts'
import { enableCompression } from '../src/compression/portable.ts'
import { ImageError } from '../src/errors.ts'
import { portable } from '../src/host-globals.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { inflate } from '../src/readers/pdf/filters.ts'
import { openPagedGzip } from '../src/scientific/formats/paged-gzip.ts'
import { MemorySource } from '../src/source.ts'
import { inflateBytes } from '../src/stream-inflate.ts'

async function* parts<T extends ArrayBufferLike>(data: Uint8Array<T>, step = 997) {
  for (let offset = 0; offset < data.length; offset += step)
    yield data.subarray(offset, offset + step)
}
async function read(source: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of source) chunks.push(chunk)
  return Buffer.concat(chunks)
}
function unpack(
  data: Uint8Array,
  format: CompressionFormat = 'deflate',
  step = 997,
  maximum = 200000,
) {
  return read(inflateChunks(parts(data, step), format, maximum, 'test'))
}

function random(n: number) {
  let state = 42
  return Buffer.from(
    Uint8Array.from({ length: n }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state >>> 24
    }),
  )
}

it('reads stored, fixed and dynamic codes and writes a zlib stream across blocks', async () => {
  for (const input of [
    Buffer.alloc(0),
    random(17),
    random(32768),
    random(135000),
    Buffer.alloc(131073, 97),
    Buffer.from('test1234'.repeat(16000)),
  ]) {
    const step = input.length < 100 ? 1 : 997
    const output: Uint8Array[] = []
    const encoder = createDeflateEncoder(async (block) => {
      output.push(block)
    })
    for await (const block of parts(input, step)) await encoder.write(block)
    await encoder.finish()
    expect(inflateSync(Buffer.concat(output)).equals(input)).toBe(true)
    expect(inflateSync(zlibDeflate(input)).equals(input)).toBe(true)
    for (const data of [
      deflateSync(input, { level: 0 }),
      deflateSync(input, { strategy: constants.Z_FIXED }),
      deflateSync(input),
      Buffer.concat(output),
    ]) {
      expect((await unpack(data, 'deflate', step, input.length)).equals(input)).toBe(true)
    }
    expect((await unpack(gzipSync(input), 'gzip', step)).equals(input)).toBe(true)
    expect((await unpack(deflateRawSync(input), 'deflate-raw', step)).equals(input)).toBe(true)
  }
})

it('changes between fixed, dynamic and stored blocks in one stream', async () => {
  const flush = { finishFlush: constants.Z_SYNC_FLUSH }
  const fixed = { ...flush, strategy: constants.Z_FIXED }
  const input = [1, 2, 3, 4, 5].map((n) => Buffer.from(random(400 * n).toString('hex')))
  const raw = Buffer.concat([
    ...input.map((part, i) => deflateRawSync(part, i === 2 ? flush : fixed)),
    deflateRawSync('end', { strategy: constants.Z_FIXED }),
  ])
  const output = Buffer.concat([...input, Buffer.from('end')])
  expect(inflateRawSync(raw).equals(output)).toBe(true)
  expect((await unpack(raw, 'deflate-raw')).equals(output)).toBe(true)
})

// First store 32 KiB, then issue a length-three match at each possible distance.
it('copies every distance across the window edge like zlib', async () => {
  const bytes = Buffer.alloc(150000)
  bytes.set([0, 0, 128, 255, 127])
  bytes.set(random(32768), 5)
  let at = (5 + 32768) * 8
  function bit(value: number) {
    const i = at >>> 3
    bytes[i] = (bytes[i] ?? 0) | ((value & 1) << (at++ & 7))
  }
  function code(value: number, n: number) {
    while (n) bit(value >>> --n)
  }
  code(6, 3)
  let distance = 1
  for (let d = 0; d < 30; d++) {
    const extra = Math.max(0, (d >> 1) - 1)
    for (let v = 0; v < 1 << extra; v++) {
      code(1, 7)
      code(d, 5)
      for (let i = 0; i < extra; i++) bit(v >>> i)
      distance++
    }
  }
  code(0, 7)
  expect(distance).toBe(32769)
  const raw = bytes.subarray(0, Math.ceil(at / 8))
  expect((await unpack(raw, 'deflate-raw', 71)).equals(inflateRawSync(raw))).toBe(true)
})

async function platform(bytes: Uint8Array, format: CompressionFormat) {
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream(format))
  return new Response(stream).arrayBuffer()
}
it('checks gzip fields, header CRC, payload checksum, size and trailing bytes', async () => {
  const gzip = gzipSync('hello')
  const header = Buffer.concat([gzip.subarray(0, 10), Buffer.from([2, 0, 3, 4, 65, 0, 66, 0])])
  header[3] = 30
  const h = crc32(header)
  const full = Buffer.concat([header, Buffer.of(h, h >>> 8), gzip.subarray(10)])
  expect((await unpack(full, 'gzip', 1)).toString()).toBe('hello')
  for (const i of [0, 2, 6, full.length - 8, full.length - 1]) {
    const broken = Buffer.from(full)
    broken[i] = (full[i] ?? 0) ^ 1
    await expect(platform(broken, 'gzip')).rejects.toThrow()
    await expect(unpack(broken, 'gzip', 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
})
const nodeMajor = Number(process.versions.node.split('.')[0])
it('rejects the same invalid streams as DecompressionStream', async () => {
  // Reserved block, invalid stored length, distance before start, oversubscribed and incomplete code lengths.
  for (const raw of [
    Buffer.of(7),
    Buffer.of(1, 1, 0, 0, 0, 5),
    Buffer.of(3, 2, 0),
    Buffer.of(5, 0, 146, 4),
    Buffer.of(5, 0, 4, 0),
  ]) {
    await expect(platform(raw, 'deflate-raw')).rejects.toThrow()
    await expect(unpack(raw, 'deflate-raw', 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  for (const [format, data] of [
    ['deflate', deflateSync('hey')],
    ['gzip', gzipSync('hey')],
    ['deflate-raw', deflateRawSync('hey')],
  ] as const) {
    for (const broken of [
      data.subarray(0, -1),
      Buffer.concat([data, Buffer.of(1)]),
      Buffer.concat([data, data]),
    ]) {
      // The standard rejects extra data. Some versions of Node.js 22 and 24 accept it.
      if (broken.length < data.length || nodeMajor >= 26)
        await expect(platform(broken, format)).rejects.toThrow()
      await expect(unpack(broken, format, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  }
  const damaged = deflateSync('hello')
  damaged[damaged.length - 1] = (damaged[damaged.length - 1] ?? 0) ^ 1
  await expect(unpack(damaged)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})
it('hands out every byte before the damage, then the error', async () => {
  const input = Buffer.from(random(30000).toString('hex'))
  const take = async (data: Uint8Array, format: CompressionFormat, maximum = 70000) => {
    const sizes: number[] = []
    const chunks: Uint8Array[] = []
    let code: unknown
    try {
      for await (const chunk of inflateChunks(parts(data), format, maximum, 'test')) {
        sizes.push(chunk.length)
        chunks.push(chunk)
      }
    } catch (error) {
      code = error instanceof ImageError ? error.code : error
    }
    return { sizes, output: Buffer.concat(chunks), code }
  }
  for (const [format, data] of [
    ['deflate', deflateSync(input)],
    ['gzip', gzipSync(input)],
    ['deflate-raw', deflateRawSync(input)],
  ] as const) {
    // A hex digit needs four or five bits here, so the cut leaves about the same part of the text.
    for (const part of [0.1, 0.5, 0.9]) {
      const { output, code } = await take(data.subarray(0, data.length * part), format)
      expect(code).toBe('INVALID_INPUT')
      expect(output.equals(input.subarray(0, output.length))).toBe(true)
      expect(output.length / input.length).toBeCloseTo(part, 1)
    }
    if (format === 'deflate-raw') continue
    // The last chunk goes out before the checksum. It must not go out twice.
    const broken = Buffer.from(data)
    broken[data.length - 1] = (data.at(-1) ?? 0) ^ 1
    const { sizes, code } = await take(broken, format)
    expect({ sizes, code }).toEqual({ sizes: [32768, 27232], code: 'INVALID_INPUT' })
  }
  // A limit is no damage.
  expect(await take(deflateSync(input), 'deflate', 40000)).toMatchObject({
    sizes: [32768],
    code: 'LIMIT_EXCEEDED',
  })
})
it('bounds output before copying matches, stops the feed and preserves cancellation', async () => {
  const data = deflateSync(Buffer.alloc(80000))
  let closed = false
  async function* source() {
    try {
      yield data
    } finally {
      closed = true
    }
  }
  await expect(read(inflateChunks(source(), 'deflate', 32767, 'test'))).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  expect(closed).toBe(true)
  const stop = new AbortController()
  const chunks = inflateChunks(source(), 'deflate', 80000, 'test', stop.signal)
  await chunks.next()
  stop.abort(Error('stop'))
  await expect(chunks.next()).rejects.toBe(stop.signal.reason)
  await expect(inflateBytes(data, 'deflate', 1, 'test', undefined, 2 ** 40)).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})
it('keeps the inflate error if closing the input fails', async () => {
  async function* source() {
    try {
      yield Uint8Array.of(255, 255)
    } finally {
      await Promise.reject(new Error('cleanup'))
    }
  }
  await expect(read(inflateChunks(source(), 'deflate', 100, 'test'))).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})

it('sends no partial bytes when the signal carries an invalid input error', async () => {
  const data = deflateSync(Buffer.alloc(100), { level: 0 })
  const stop = new AbortController()
  const reason = new ImageError('INVALID_INPUT', 'stop')
  async function* source() {
    yield data.subarray(0, 50)
    stop.abort(reason)
    yield data.subarray(50)
  }
  await expect(inflateChunks(source(), 'deflate', 100, 'test', stop.signal).next()).rejects.toBe(
    reason,
  )
})

it('gives timers a turn and stops at once after an abort', async () => {
  const size = 9 * 2 ** 20
  const data = deflateSync(Buffer.alloc(size))
  const stop = new AbortController()
  const reason = Error('stop')
  setTimeout(() => stop.abort(reason), 0)
  let sent = 0
  const decode = async () => {
    for await (const chunk of inflateChunks(parts(data), 'deflate', size, 'test', stop.signal))
      sent += chunk.length
  }
  await expect(decode()).rejects.toBe(reason)
  // The abort came in the turn after 8 MiB. The chunk that waited for the turn stays inside.
  expect(sent).toBe(2 ** 23 - 2 ** 15)
  // Like a generator, this source closes only after its open read.
  const late = Promise.withResolvers<IteratorResult<Uint8Array>>()
  const close = vi.fn(() => late.promise)
  const source = { [Symbol.asyncIterator]: () => ({ next: () => late.promise, return: close }) }
  const waiting = new AbortController()
  const first = inflateChunks(source, 'deflate', size, 'test', waiting.signal).next()
  waiting.abort(reason)
  await expect(first).rejects.toBe(reason)
  expect(close).toHaveBeenCalledOnce()
  late.reject(Error('A late failure goes nowhere'))
  vi.stubGlobal('setTimeout', undefined)
  try {
    expect((await unpack(data, 'deflate', 997, size)).length).toBe(size)
  } finally {
    vi.unstubAllGlobals()
  }
})
it('uses the portable streams for TIFF, PDF and PNG output without web APIs', async () => {
  const previous = portable.inflate
  enableCompression()
  vi.stubGlobal('Blob', undefined)
  try {
    const data = deflateSync('hello')
    expect(Buffer.from(await inflateBytes(data, 'deflate', 5, 'test')).toString()).toBe('hello')
    vi.stubGlobal('ReadableStream', undefined)
    const pages = await openPagedGzip(new MemorySource(gzipSync('hello')), defaultImageLimits)
    expect(Buffer.from(await pages.read(1, 4)).toString()).toBe('ello')
    vi.stubGlobal('DecompressionStream', undefined)
    vi.stubGlobal('CompressionStream', undefined)
    expect(Buffer.from(await inflateBytes(data, 'deflate', 5, 'test')).toString()).toBe('hello')
    expect((await read(inflate(Buffer.concat([data, Buffer.of(10)]), 5))).toString()).toBe('hello')
    const reason = Error('sink')
    const encoder = browserRuntime.createDeflateEncoder(
      { level: 6, strategy: 'default' },
      async () => {
        throw reason
      },
    )
    await expect(encoder.write(new Uint8Array(50000))).rejects.toBe(reason)
    await encoder.abort(reason)
    await expect(encoder.finish()).rejects.toThrow()
  } finally {
    portable.inflate = previous
    delete portable.deflate
    delete portable.png
    vi.unstubAllGlobals()
  }
})

it('keeps an allocation failure in the platform stream and makes no second attempt', async () => {
  const failure = new RangeError('Array buffer allocation failed')
  let calls = 0
  vi.stubGlobal(
    'DecompressionStream',
    class {
      constructor() {
        calls++
        throw failure
      }
    },
  )
  try {
    const packed = deflateSync('hello')
    await expect(inflateBytes(packed, 'deflate', 5, 'test')).rejects.toBe(failure)
    await expect(read(inflate(Buffer.concat([packed, Buffer.of(10)]), 5))).rejects.toBe(failure)
    expect(calls).toBe(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('names the missing stream when only the reader or codec is loaded', async () => {
  vi.stubGlobal('DecompressionStream', undefined)
  vi.stubGlobal('CompressionStream', undefined)
  try {
    const data = deflateSync('hello')
    const error = {
      name: 'ImageError',
      code: 'UNSUPPORTED_OPERATION',
      details: { missing: 'DecompressionStream' },
    }
    await expect(inflateBytes(data, 'deflate', 5, 'test')).rejects.toMatchObject(error)
    await expect(read(inflateWebPng(parts(data), 5))).rejects.toMatchObject(error)
    await expect(read(inflate(data, 5))).rejects.toMatchObject(error)
    expect(() =>
      browserRuntime.createDeflateEncoder({ level: 6, strategy: 'default' }, async () => {}),
    ).toThrow(expect.objectContaining({ ...error, details: { missing: 'CompressionStream' } }))
  } finally {
    vi.unstubAllGlobals()
  }
})

it('does not retry a platform stream in JavaScript after a failed checksum', async () => {
  const fallback = vi.spyOn(portable, 'inflate')
  try {
    const bytes = deflateSync(random(65536))
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1
    let sent = 0
    const decode = async () => {
      for await (const part of inflateWebPng(parts(bytes, 2048), 65536)) sent += part.length
    }
    await expect(decode()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(sent).toBeGreaterThan(0)
    await expect(inflateBytes(bytes, 'deflate', 65536, 'test')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(fallback).not.toHaveBeenCalled()
  } finally {
    fallback.mockRestore()
  }
})
