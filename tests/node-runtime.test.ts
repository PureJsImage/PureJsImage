import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay, setImmediate } from 'node:timers/promises'
import { deflateSync } from 'node:zlib'

import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'

import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { createNodeRuntime, NodeTemporaryStore } from '../src/node-runtime.ts'

const roots: string[] = []
const originalTemporaryDirectory = process.env.TMPDIR

const temporaryRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'purejsimage-node-runtime-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  if (originalTemporaryDirectory === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = originalTemporaryDirectory
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Node deflate', () => {
  it('gives zlib output that later calls and shared buffers do not touch', async () => {
    const runtime = createNodeRuntime()
    const shared = Buffer.from('shared bytes')
    const inputs = [10, 3000, 70_000, 600_000].flatMap((length) => [
      Uint8Array.from({ length }, (_, i) => (i * i) >> 3),
      Uint8Array.from({ length }, (_, i) => Math.imul(i + 7, 0x9e3779b1) >>> 13),
    ])
    for (const level of [0, 1, 6, 9]) {
      const outputs = []
      for (const input of inputs)
        outputs.push(await runtime.deflate(input, { level, strategy: 'default' }))
      for (const [i, output] of outputs.entries())
        expect(Buffer.compare(output, deflateSync(inputs[i] ?? '', { level }))).toBe(0)
    }
    expect(shared.toString()).toBe('shared bytes')
    expect(Buffer.from('new').toString()).toBe('new')
  })
})

describe('Node PNG output', () => {
  it('handles cancellation while deflate is producing output during a later input read', async () => {
    const images = createNodeImageLibrary([pngCodec, netpbmCodec])
    const bytes = Buffer.concat([Buffer.from('P6\n549 500\n255\n'), Buffer.alloc(549 * 500 * 3)])
    const controller = new AbortController()
    const image = await images.open({
      size: bytes.length,
      async read(offset, length) {
        if (offset > 0) {
          controller.abort()
          // Let zlib deliver its pending output before this read settles.
          await delay(50)
        }
        return bytes.subarray(offset, offset + length)
      },
    })
    await expect(
      image.png({ palette: false, compressionLevel: 0 }).toBuffer({ signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('splits its output the same way whether or not the last input is still waiting', async () => {
    let state = 1
    const inputs = Array.from({ length: 2 }, () =>
      Uint8Array.from({ length: 24_000 }, () => {
        state = (state * 48_271) % 2_147_483_647
        return state & 63
      }),
    )
    const split = async (wait: boolean): Promise<number[]> => {
      const lengths: number[] = []
      const encoder = createNodeRuntime().createDeflateEncoder(
        { level: 6, strategy: 'default' },
        async (chunk) => {
          lengths.push(chunk.length)
        },
        64 * 1024,
      )
      const writes = inputs.map((input) => encoder.write(input))
      if (wait) await delay(50)
      await Promise.all([...writes, encoder.finish()])
      return lengths
    }
    const waited = await split(true)
    expect(waited.length).toBeGreaterThan(2)
    expect(await split(false)).toEqual(waited)
  })

  it('reports an asynchronous sink failure on the next write without waiting for drain', async () => {
    const failure = new Error('Destination disconnected')
    const failed = Promise.withResolvers<void>()
    const encoder = createNodeRuntime().createDeflateEncoder(
      { level: 0, strategy: 'default' },
      async () => {
        failed.resolve()
        throw failure
      },
      64 * 1024,
    )
    await encoder.write(new Uint8Array(32 * 1024))
    await failed.promise
    await setImmediate()
    await expect(encoder.write(Uint8Array.of(1))).rejects.toBe(failure)
    await encoder.abort(failure)
  })
})

describe.sequential('Node temporary storage', () => {
  it('uses memory by default without touching the filesystem', async () => {
    const root = await temporaryRoot()
    process.env.TMPDIR = root
    const store = await createNodeRuntime().createTemporaryStore({
      expectedBytes: 4,
      prefix: 'default-memory-',
    })
    await store.write(0, Uint8Array.of(1, 2, 3, 4))
    const result = new Uint8Array(4)
    await store.read(0, result)

    expect([...result]).toEqual([1, 2, 3, 4])
    expect(await readdir(root)).toEqual([])
    await store.close()
  })

  it('probes a temporary file when filesystem storage is explicitly enabled', async () => {
    const root = await temporaryRoot()
    process.env.TMPDIR = root
    const store = await createNodeRuntime({ temporaryFiles: true }).createTemporaryStore({
      expectedBytes: 4,
      prefix: 'probe-',
      // Nothing fits in memory, so the store must use its file.
      maxMemoryBytes: 0,
    })

    // The file has no name any more, so a process that ends early leaves nothing behind.
    expect(await readdir(root)).toHaveLength(process.platform === 'win32' ? 1 : 0)
    await store.write(0, Uint8Array.of(1, 2, 3, 4))
    const result = new Uint8Array(4)
    await store.read(0, result)
    expect([...result]).toEqual([1, 2, 3, 4])

    await store.close()
    expect(await readdir(root)).toEqual([])
  })

  it('retries handle cleanup when closing an opt-in temporary file fails', async () => {
    const root = await temporaryRoot()
    const directory = join(root, 'close-retry')
    await mkdir(directory)
    let closeCalls = 0
    const file = {
      async close(): Promise<void> {
        closeCalls += 1
        if (closeCalls === 1) throw new Error('simulated close failure')
      },
      async read(): Promise<{ readonly bytesRead: number }> {
        return { bytesRead: 0 }
      },
      async truncate(): Promise<void> {},
      async write(): Promise<{ readonly bytesWritten: number }> {
        return { bytesWritten: 0 }
      },
    }
    const store = new NodeTemporaryStore(directory, file, 4)

    await expect(store.close()).rejects.toThrow('simulated close failure')
    await expect(store.close()).resolves.toBeUndefined()
    expect(closeCalls).toBe(2)
    expect(await readdir(root)).toEqual([])
  })

  it('falls back to memory when opt-in temporary files are unavailable', async () => {
    const root = await temporaryRoot()
    const unavailable = join(root, 'not-a-directory')
    await writeFile(unavailable, 'blocked')
    process.env.TMPDIR = unavailable

    const expectedBytes = 64 * 1024 * 1024 + 1
    const store = await createNodeRuntime({ temporaryFiles: true }).createTemporaryStore({
      expectedBytes,
      prefix: 'fallback-',
    })
    await store.write(expectedBytes - 4, Uint8Array.of(5, 6, 7, 8))
    const result = new Uint8Array(4)
    await store.read(expectedBytes - 4, result)

    expect([...result]).toEqual([5, 6, 7, 8])
    await store.close()
  })

  it('finishes an opt-in public transform when temporary-file setup fails', async () => {
    const root = await temporaryRoot()
    const unavailable = join(root, 'not-a-directory')
    await writeFile(unavailable, 'blocked')
    process.env.TMPDIR = unavailable
    const images = createNodeImageLibrary([pngCodec], { temporaryFiles: true })
    const input = PNG.sync.write(new PNG({ width: 3, height: 2 }))

    const output = await (await images.open(input)).rotate(90).png().toBuffer()

    expect(PNG.sync.read(output)).toMatchObject({ width: 2, height: 3 })
  })

  it('keeps the public image pipeline off the filesystem by default', async () => {
    const root = await temporaryRoot()
    process.env.TMPDIR = root
    const images = createNodeImageLibrary([pngCodec])
    const input = PNG.sync.write(new PNG({ width: 3, height: 2 }))

    const output = await (await images.open(input)).rotate(90).png().toBuffer()

    expect(PNG.sync.read(output)).toMatchObject({ width: 2, height: 3 })
    expect(await readdir(root)).toEqual([])
  })

  it('rejects an invalid temporary-files configuration', () => {
    expect(() => createNodeImageLibrary([pngCodec], { temporaryFiles: 'yes' as never })).toThrow(
      'temporaryFiles must be a boolean',
    )
  })
})
