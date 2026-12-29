import { getEventListeners } from 'node:events'
import { globSync, readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { describe, expect, it, vi } from 'vitest'

import { createImageLibrary } from '../src/browser.ts'
import { browserRuntime } from '../src/browser-runtime.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { serveImageWorker } from '../src/worker.ts'
import { failPngOutput } from './helpers/browser-png-output.ts'

const inputPng = (): Uint8Array => {
  const image = new PNG({ width: 3, height: 2 })
  image.data.set([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255, 255, 0, 255, 255, 0, 255, 255,
    255,
  ])
  return PNG.sync.write(image)
}

describe('browser image library', () => {
  const images = createImageLibrary([pngCodec, jpegCodec])

  it('reports pixel limits from a browser input', async () => {
    const image = await images.open(inputPng(), { limits: { maxPixels: 5 } })
    await expect(image.metadata()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { limit: 'maxPixels', unit: 'pixels', allowed: 5, required: 6 },
    })
  })

  it('releases the old message listener when a worker module runs again', () => {
    const worker = new EventTarget()
    vi.stubGlobal(Symbol.for('purejsimage.worker'), undefined)
    vi.stubGlobal('postMessage', vi.fn())
    vi.stubGlobal('addEventListener', worker.addEventListener.bind(worker))
    vi.stubGlobal('removeEventListener', worker.removeEventListener.bind(worker))
    try {
      serveImageWorker(images)
      const [first] = getEventListeners(worker, 'message')
      expect(first).toBeDefined()
      serveImageWorker(createImageLibrary([jpegCodec]))
      const listeners = getEventListeners(worker, 'message')
      expect(listeners).toHaveLength(1)
      expect(listeners).not.toContain(first)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('accepts Blob input and returns Uint8Array and Blob output', async () => {
    const image = await images.open(new Blob([Uint8Array.from(inputPng())]))
    await expect(image.metadata()).resolves.toMatchObject({ width: 3, height: 2, format: 'png' })

    const jpeg = await image.jpeg({ quality: 80 }).toUint8Array()
    expect(jpeg).toBeInstanceOf(Uint8Array)
    expect([...jpeg.subarray(0, 2)]).toEqual([0xff, 0xd8])

    const blob = await image.jpeg({ quality: 80 }).toBlob()
    expect(blob.type).toBe('image/jpeg')
    expect(blob.size).toBeGreaterThan(100)
  })

  it('encodes PNG with CompressionStream and keeps output decodable', async () => {
    const output = await (await images.open(inputPng())).png().toUint8Array()
    const decoded = PNG.sync.read(Buffer.from(output))

    expect(decoded.width).toBe(3)
    expect(decoded.height).toBe(2)
    expect([...decoded.data.subarray(0, 4)]).toEqual([255, 0, 0, 255])
  })

  it('stops compression and reports a sink failure while sending PNG data', async () => {
    expect(await failPngOutput()).toEqual({ reported: true, aborted: true })
  })

  it('uses the same PNG stream on multi-core browsers when threads are requested', async () => {
    vi.stubGlobal('Worker', class {})
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
    try {
      expect(browserRuntime.availableParallelism?.()).toBe(8)
      const bytes = PNG.sync.write(new PNG({ width: 517, height: 385, fill: true }))
      const sequential = await (await images.open(bytes)).png().toUint8Array()
      const parallel = await (await images.open(bytes, { threads: 4 })).png().toUint8Array()
      expect(parallel).toEqual(sequential)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses bounded browser temporary storage for rotation', async () => {
    const output = await (await images.open(inputPng())).rotate(90).png().toUint8Array()
    const decoded = PNG.sync.read(Buffer.from(output))

    expect(decoded.width).toBe(2)
    expect(decoded.height).toBe(3)
  })

  it('keeps a normal 12-megapixel photo within the memory fallback', async () => {
    const expectedBytes = Math.ceil(4032 / 32) * Math.ceil(3024 / 32) * 32 * 32 * 4
    expect(expectedBytes).toBe(49_029_120)
    const store = await browserRuntime.createTemporaryStore({
      expectedBytes,
      prefix: 'purejsimage-browser-test-',
    })
    await store.write(expectedBytes - 4, Uint8Array.of(1, 2, 3, 4))
    const output = new Uint8Array(4)
    await store.read(expectedBytes - 4, output)
    expect(output).toEqual(Uint8Array.of(1, 2, 3, 4))
    await store.close()
  })

  it('still refuses oversized heap storage when persistent browser storage is unavailable', async () => {
    await expect(
      browserRuntime.createTemporaryStore({
        expectedBytes: 65 * 1024 * 1024,
        prefix: 'purejsimage-browser-test-',
      }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining('exceeds the 64 MiB memory fallback'),
    })
  })

  it('rejects levels that browser CompressionStream cannot honor', async () => {
    await expect(
      (await images.open(inputPng())).png({ compressionLevel: 9 }).toUint8Array(),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: 'Browser Deflate compression supports the default compressionLevel (6) only',
    })
  })
})

// Safari sometimes freezes a whole worker inside this call, also on a stream that is at its end. A
// stream that our code made is dropped after the last read, so nobody needs the lock. A test in
// Safari would find the freeze only in some of its runs.
it('never releases the lock of a reader that the library made', () => {
  const released = globSync('src/**/*.ts').filter((file) =>
    /reader\??\.releaseLock\(/iu.test(readFileSync(file, 'utf8')),
  )
  // Here the stream belongs to the caller.
  expect(released).toEqual(['src/streams.ts'])
})
