import { deflateRawSync, deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { openZipArchive } from '../src/archive/zip.ts'
import { MemorySource } from '../src/source.ts'
import { cancelReader } from '../src/stream-cancel.ts'
import { drainStream, inflateBytes } from '../src/stream-inflate.ts'
import { streamSource } from '../src/streams.ts'

const packed = deflateSync(new Uint8Array(3_000_000))
const zeros = () => {
  let at = 0
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull(controller) {
        if (at >= packed.length) return controller.close()
        controller.enqueue(Uint8Array.from(packed.subarray(at, at + 512)))
        at += 512
      },
    },
    { highWaterMark: 0 },
  )
  return source.pipeThrough(new DecompressionStream('deflate'))
}

// Node reports a cancelled stream that still had output as an uncaught exception, which fails the
// whole test run. It depends on timing, so each way to stop runs many times.
it('stops a decompression stream early without an error outside of the call', async () => {
  const stop = new Error('stop')
  for (let round = 0; round < 60; round += 1) {
    let chunks = 0
    const last = 1 + (round % 5)
    const count = async () => {
      chunks += 1
      if (chunks === last) throw stop
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await expect(drainStream(zeros(), count)).rejects.toBe(stop)
    expect(chunks).toBe(last)
    const controller = new AbortController()
    await expect(
      drainStream(zeros(), () => controller.abort(stop), controller.signal),
    ).rejects.toBe(stop)
    await expect(streamSource(zeros(), { maxInputBytes: 40_000 * last })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
})

it('stops at once when the source does not answer', async () => {
  const stop = new Error('stop')
  const controller = new AbortController()
  const silent = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) })
  setTimeout(() => controller.abort(stop), 10)
  await expect(drainStream(silent, () => {}, controller.signal)).rejects.toBe(stop)
})

it('inflates the same bytes whether the expected size is right, too small or too large', async () => {
  const data = Uint8Array.from({ length: 300_000 }, (_, index) => (index * index) >>> 7)
  const encoded = deflateSync(data)
  for (const expected of [undefined, 0, 1, 100_000, data.length, 400_000]) {
    const output = await inflateBytes(encoded, 'deflate', 400_000, 'Test', undefined, expected)
    expect(output.length).toBe(data.length)
    expect(Buffer.compare(output, data)).toBe(0)
  }
  await expect(inflateBytes(encoded, 'deflate', 299_999, 'Test')).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

it('lets waiting output through before it cancels, and keeps the first error', async () => {
  const order: string[] = []
  setTimeout(() => order.push('output'), 0)
  await cancelReader({
    async cancel() {
      order.push('cancel')
      throw new Error('late')
    },
  })
  expect(order).toEqual(['output', 'cancel'])
  await cancelReader(undefined)
})

it('reports damaged Deflate data in a ZIP member as invalid input', async () => {
  const data = deflateRawSync(new Uint8Array(100).map((_, index) => index))
  data[0] = 0xff
  const name = new TextEncoder().encode('a')
  const file = new Uint8Array(30 + 1 + data.length + 46 + 1 + 22)
  const view = new DataView(file.buffer)
  const sizes = (at: number) => {
    view.setUint32(at, data.length, true)
    view.setUint32(at + 4, 100, true)
    view.setUint16(at + 8, 1, true)
  }
  view.setUint32(0, 0x04034b50, true)
  view.setUint16(8, 8, true)
  sizes(18)
  file.set(name, 30)
  file.set(data, 31)
  const directory = 31 + data.length
  view.setUint32(directory, 0x02014b50, true)
  view.setUint16(directory + 10, 8, true)
  sizes(directory + 20)
  file.set(name, directory + 46)
  view.setUint32(directory + 47, 0x06054b50, true)
  view.setUint16(directory + 55, 1, true)
  view.setUint16(directory + 57, 1, true)
  view.setUint32(directory + 59, 47, true)
  view.setUint32(directory + 63, directory, true)
  const archive = await openZipArchive(new MemorySource(file))
  await expect(archive.read('a')).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: 'ZIP member stream is invalid',
  })
})
