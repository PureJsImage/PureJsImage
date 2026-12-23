import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readRasterInput } from '../scripts/real-demos/raster-input.ts'

const header = await readFile('docs-astro/public/demo-data/scientific/apple/square.hdr')
let cache: string

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), 'purejsimage-rasters-'))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(cache, { recursive: true, force: true })
})

it('publishes one verified header for two concurrent rebuilds and reuses it offline', async () => {
  const ready = Promise.withResolvers<void>()
  let requests = 0
  vi.stubGlobal('fetch', async () => {
    if (++requests === 2) ready.resolve()
    await ready.promise
    return new Response(header)
  })
  const read = () => readRasterInput(cache, 'square.hdr')
  const both = await Promise.all([read(), read()])
  for (const bytes of [...both, await read()]) expect(bytes).toEqual(new Uint8Array(header))
  expect(requests).toBe(2)
  expect(await readdir(cache)).toEqual(['square.hdr'])
})

it('checks a competing cache entry without overwriting it', async () => {
  const path = join(cache, 'square.hdr')
  const changed = new Uint8Array(header.length)
  vi.stubGlobal('fetch', async () => {
    await writeFile(path, changed)
    return new Response(header)
  })
  await expect(readRasterInput(cache, 'square.hdr')).rejects.toThrow('Checksum mismatch')
  expect(new Uint8Array(await readFile(path))).toEqual(changed)
  expect(await readdir(cache)).toEqual(['square.hdr'])
})

it('rejects a changed download without leaving an entry in the cache', async () => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(header.length)))
  await expect(readRasterInput(cache, 'square.hdr')).rejects.toThrow('checksum mismatch')
  expect(await readdir(cache)).toEqual([])
})

it.each([200, 206])(
  'rejects a HeLa response with the wrong byte range (HTTP %i)',
  async (status) => {
    const response = new Response('unexpected', {
      status,
      headers: { 'content-range': 'bytes 0-9/10' },
    })
    const request = vi.fn(async () => response)
    vi.stubGlobal('fetch', request)
    await expect(readRasterInput(cache, 'hela-record.bin')).rejects.toThrow(
      'Unexpected download range',
    )
    expect(request).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: expect.objectContaining({
          range: 'bytes=226757905-227004965',
          'accept-encoding': 'identity',
        }),
        redirect: 'manual',
      }),
    )
    expect(response.bodyUsed).toBe(true)
    expect(await readdir(cache)).toEqual([])
  },
)
