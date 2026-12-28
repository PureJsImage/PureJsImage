import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import * as portable from '../src/inspect/index.ts'
import * as node from '../src/inspect/node.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

const text = (value: string) => new TextEncoder().encode(value)
const grid = text('ncols 2\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\n1 2\n3 4\n')
const header = text(
  'ENVI\nsamples = 2\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 2\ninterleave = bsq\nbyte order = 0\n',
)
const image = { dimensions: [2, 2], values: new Uint8Array(4) }
const fits = await encodeFits({ ...image, extensions: [image] })
const surface = encodeGsf({ width: 512, height: 256, values: new Float32Array(512 * 256) })
const requests: { path: string; range: string | undefined }[] = []
let failNextRange = false
const pending = Promise.withResolvers<void>()
const server = createServer((request, response) => {
  const path = request.url ?? ''
  const range = request.headers.range
  requests.push({ path, range })
  if (path.startsWith('/redirect')) return response.writeHead(302, { location: '/grid' }).end()
  if (path.startsWith('/404')) return response.writeHead(404).end()
  if (path.startsWith('/disconnect')) return response.destroy()
  if (path.startsWith('/no-range')) {
    response.writeHead(200, { 'Content-Length': 100_000_000 })
    response.write('ignored')
    return
  }
  if (path === '/wait') return pending.resolve()
  if (failNextRange || (path === '/probe.asc' && range !== 'bytes=0-0')) {
    failNextRange = false
    return response.writeHead(503).end()
  }
  if (path.startsWith('/hidden') && request.method === 'HEAD') {
    if (path === '/hidden-failed.asc') return response.writeHead(405).end()
    return response.writeHead(200, { 'Content-Length': grid.length }).end()
  }
  const match = range?.match(/^bytes=(\d+)-(\d+)$/u)
  if (!match) return response.writeHead(400).end()
  const start = Number(match[1])
  const end = Number(match[2])
  const data = path.startsWith('/pair')
    ? header
    : path.startsWith('/two')
      ? fits
      : path.includes('gsf')
        ? surface
        : grid
  const changed = start > 0 && path.startsWith('/changed')
  const size =
    data.length + (changed && path.includes('size') ? (path.includes('smaller') ? -1 : 1) : 0)
  const last = Math.min(end, size - 1)
  const validator = path.includes('last-modified')
    ? 'Last-Modified'
    : path.includes('version')
      ? 'x-amz-version-id'
      : 'ETag'
  response
    .writeHead(206, {
      ...(path.startsWith('/hidden') ? {} : { 'Content-Range': `bytes ${start}-${last}/${size}` }),
      [validator]:
        (changed && !path.includes('size')) || (path.startsWith('/stale') && end > 0)
          ? '"v2"'
          : '"v1"',
    })
    .end(data.subarray(start, last + 1))
})
let origin: string
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing HTTP listener')
  origin = `http://127.0.0.1:${address.port}`
})
beforeEach(() => {
  requests.length = 0
  failNextRange = false
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const url = (path: string) => new URL(path, origin)
const signed = '/private/a%20grid%2Easc?token=secret.tif#fragment'
const sensitive = /127\.0\.0\.1|secret|private|fragment|password/u
const point = { x: 1, y: 0 }
const cli = (...args: string[]) =>
  promisify(execFile)(process.execPath, ['src/analysis/measurements/cli.ts', ...args], {
    timeout: 10000,
  })

for (const api of [node, portable]) {
  it(`uses a decoded basename and bounded reads in the ${api === node ? 'Node' : 'portable'} API`, async () => {
    const input = url(signed)
    const report = await api.inspect(input)
    expect(report.reader?.id).toBe('purejsimage/geo/esri-ascii-grid')
    expect(requests[0]).toEqual({ path: signed.split('#')[0], range: 'bytes=0-0' })
    expect(JSON.stringify(report)).not.toMatch(sensitive)
    expect(await api.readPoint(input, point)).toMatchObject({ value: 2 })
    expect(await api.preview(input)).toMatchObject({ width: 2, height: 2 })
    const result = await api.extract(input)
    expect(result.sidecar).not.toMatch(sensitive)
    expect(result.npy.length).toBeGreaterThan(0)
    const opening = api.openInspection(input)
    input.pathname = '/404'
    const session = await opening
    try {
      expect((await session.readPoint(point)).value).toBe(2)
      expect((await session.preview()).width).toBe(2)
    } finally {
      await session.close()
    }
  })
}

it('reads a second image from a URL and preserves it outside the program', async () => {
  const input = url(signed)
  const image = openImage(input)
  const comparison = image.compare({ with: input })
  input.pathname = '/changed'
  expect((await comparison.table()).row(0).different).toBe(0)
  expect(JSON.stringify(comparison.toJSON())).not.toMatch(sensitive)
  expect(requests.map(({ path }) => path)).not.toContain('/changed')
})

it('keeps the address of a chain when the URL object changes', async () => {
  const input = url('/map.gsf')
  const chain = await openImage(input)
  input.pathname = '/grid.asc'
  expect(await chain.pixels()).toMatchObject({ width: 512, height: 256 })
  expect(requests.map(({ path }) => path)).not.toContain('/grid.asc')
})

it('explains how to pass a URL without echoing or fetching a Node path string', async () => {
  for (const path of [
    url(signed).href,
    'https://private:password@example.test/a.tif?token=secret',
  ]) {
    const failure = node.inspect(path)
    await expect(failure).rejects.toThrow('new URL(...)')
    await expect(failure).rejects.not.toThrow(sensitive)
  }
  expect(requests).toHaveLength(0)
})

it('follows a redirect and never resolves HTTP siblings', async () => {
  expect((await node.inspect(url('/redirect.asc'))).status).toBe('open')
  expect(requests.some(({ path }) => path === '/grid')).toBe(true)
  requests.length = 0
  const result = await node.inspect(url('/pair%2Ehdr?token=secret'))
  expect(result).toMatchObject({ status: 'missing-companion', verified: 'header' })
  expect(result.message).toContain('.bin')
  expect(requests.every(({ path }) => path === '/pair%2Ehdr?token=secret')).toBe(true)
})

it('keeps encoded separators inside the basename and tolerates malformed escapes', async () => {
  for (const path of ['/a%2Fb%2Easc', '/a%5Cb%2Easc', '/a%zz.asc']) {
    expect((await portable.inspect(url(path))).reader?.id).toBe('purejsimage/geo/esri-ascii-grid')
  }
})

it('rejects full responses without waiting for the body and distinguishes a 404', async () => {
  await expect(node.inspect(url('/no-range?token=secret'))).rejects.toThrow(
    /byte ranges.*download.*first/iu,
  )
  expect(requests).toHaveLength(1)
  await expect(node.inspect(url('/404?token=secret'))).rejects.toThrow(/404/u)
})

it('uses HEAD only for a 206 without Content-Range and explains hidden headers if HEAD fails', async () => {
  await expect(portable.inspect(url('/hidden-failed.asc'))).rejects.toThrow(
    /Content-Range.*Access-Control-Expose-Headers/u,
  )
  expect((await portable.inspect(url('/hidden.asc'))).status).toBe('open')
  expect(requests.filter(({ range }) => !range)).toHaveLength(2)
})

it('does not expose request details in errors or fetch non-HTTP URLs', async () => {
  const credentials = url(signed)
  credentials.password = 'password'
  for (const input of [credentials, new URL('file:///private?token=secret')]) {
    await expect(node.inspect(input)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.not.stringMatching(sensitive),
    })
  }
  expect(requests).toHaveLength(0)
  await expect(node.inspect(url(`/disconnect${signed}`))).rejects.toMatchObject({
    message: expect.not.stringMatching(sensitive),
    code: 'INVALID_INPUT',
  })
  await expect(cli('inspect', 'https://[invalid/private?token=secret')).rejects.toMatchObject({
    code: 1,
    stderr: expect.not.stringMatching(sensitive),
  })
})

it('fails opening on a bad range even during detection', async () => {
  await expect(node.openInspection(url('/probe.asc'))).rejects.toThrow(/503/u)
  await expect(node.inspect(url('/stale.asc'))).rejects.toThrow(/etag.*changed/iu)
})

it('recovers from a transient preview failure with the original range source', async () => {
  const session = await node.openInspection(url('/retry.gsf?token=secret'))
  const options = { region: { x: 508, y: 254, width: 4, height: 2 } }
  try {
    failNextRange = true
    await expect(session.preview(options)).rejects.toThrow(/503/u)
    expect((await session.preview(options)).bytes).toEqual(
      (await node.preview(surface, options)).bytes,
    )
    expect(requests.filter(({ range }) => range === 'bytes=0-0')).toHaveLength(1)
  } finally {
    await session.close()
  }
})

it('keeps session operations exclusive and cancellable while recovering a failed point read', async () => {
  const session = await portable.openInspection(url('/retry.gsf'))
  const far = { x: 511, y: 255 }
  try {
    failNextRange = true
    await expect(session.readPoint(far)).rejects.toThrow(/503/u)
    const controller = new AbortController()
    const retry = session.readPoint({ ...far, signal: controller.signal })
    const concurrent = session.readPoint(point)
    controller.abort()
    await expect(concurrent).rejects.toThrow('busy')
    await expect(retry).rejects.toMatchObject({ name: 'AbortError' })
    expect((await session.readPoint(far)).value).toBe(0)
  } finally {
    await session.close()
  }
  await expect(session.readPoint(point)).rejects.toThrow('closed')
})

it.each(['etag', 'last-modified', 'x-amz-version-id', 'size', 'smaller-size'])(
  'permanently rejects a changed %s, including cached reads',
  async (field) => {
    const session = await portable.openInspection(url(`/changed-${field}.gsf?token=secret`))
    try {
      const message = field === 'smaller-size' ? 'size changed' : `${field} changed`
      await expect(session.readPoint({ x: 511, y: 255 })).rejects.toThrow(message)
      const count = requests.length
      await expect(session.readPoint(point)).rejects.toThrow(message)
      expect(requests).toHaveLength(count)
      expect(
        requests.every(({ range }) => range && range !== `bytes=0-${surface.length - 1}`),
      ).toBe(true)
    } finally {
      await session.close()
    }
  },
)

it('propagates cancellation during the initial probe', async () => {
  const controller = new AbortController()
  const result = node.inspect(url('/wait'), { signal: controller.signal })
  const check = expect(result).rejects.toMatchObject({ name: 'AbortError' })
  await Promise.race([pending.promise, check])
  controller.abort()
  await check
})

it('names API options and reports the number of datasets', async () => {
  await expect(node.preview(fits)).rejects.toMatchObject({
    message: expect.stringMatching(/2 datasets.*dataset/u),
    inspection: { code: 'CHOOSE_DATASET', message: expect.not.stringContaining('--') },
  })
  expect((await node.inspect(fits, { dataset: 2 })).message).toMatch(/2 datasets.*dataset/u)
  const session = await node.openInspection(fits)
  try {
    await expect(session.preview({ dataset: 2 })).rejects.toThrow(/2 datasets.*"dataset"/u)
  } finally {
    await session.close()
  }
  await expect(
    node.extract(grid, { name: 'grid.asc', limits: { maxWorkingBytes: 1 } }),
  ).rejects.toThrow(/smaller "region"/u)
})

it('accepts positional and --input URLs in the CLI and keeps saved output private', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inspect-url-'))
  try {
    const input = url(signed).href
    const png = join(dir, 'thumb.png')
    const npy = join(dir, 'grid.npy')
    const report = await cli('inspect', input)
    expect(report.stdout).toContain('esri-ascii-grid')
    expect(report.stdout).not.toMatch(sensitive)
    expect((await cli('preview', '--input', input, '--output', png)).stdout).not.toMatch(sensitive)
    expect((await readFile(png))[0]).toBe(137)
    expect((await cli('extract', input, '--point', '1,0')).stdout).toContain('"value":2')
    await cli('extract', input, '--output', npy)
    expect(await readFile(`${npy}.json`, 'utf8')).not.toMatch(sensitive)
    await expect(
      cli('inspect', '--reader', 'envi', '--input', url('/pair.hdr').href),
    ).rejects.toMatchObject({
      code: 2,
      stdout: expect.stringContaining('MISSING_COMPANION'),
    })
    await expect(cli('preview', url('/two.fits').href, '--output', png)).rejects.toMatchObject({
      code: 2,
      stdout: expect.stringMatching(/2 datasets.*--dataset/u),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
