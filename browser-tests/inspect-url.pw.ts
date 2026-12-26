import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { inspect } from '../src/inspect/node.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

test('loads HTTP ranges only for a URL and reads a remote grid in a browser', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/inspect/index.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'inspect',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  const loaded: string[] = []
  await page.route('/inspect/*.js', (route) => {
    const name = basename(route.request().url())
    const body = scripts.get(name)
    // esbuild also writes chunks without any text.
    if (body === undefined) throw new Error('Missing browser module')
    loaded.push(name)
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route('/inspect.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  const data = encodeGsf({ width: 2, height: 1, values: Float32Array.of(1, 7) })
  let headRequests = 0
  await page.route('**/sample.gsf?token=secret', (route) => {
    const headers = { 'Access-Control-Allow-Origin': '*' }
    if (route.request().method() === 'HEAD') {
      headRequests++
      return route.fulfill({ headers: { ...headers, 'Content-Length': String(data.length) } })
    }
    const range = route
      .request()
      .headers()
      .range?.match(/^bytes=(\d+)-(\d+)$/u)
    if (!range) throw new Error('Expected a byte range')
    const start = Number(range[1])
    const end = Number(range[2])
    return route.fulfill({
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${data.length}` },
      body: Buffer.from(data.subarray(start, end + 1)),
    })
  })
  await page.goto('/inspect.html')
  const modulePath = '/inspect/index.js'
  await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/inspect') = await import(path)
    await api.inspect(new Uint8Array(16))
  }, modulePath)
  expect(loaded.some((name) => name.startsWith('http-range-'))).toBe(false)
  const map = await readFile('tests/fixtures/scientific-containers/raman.wdf')
  const calls = await page.evaluate(
    async ({ path, bytes }) => {
      const api: typeof import('purejsimage/inspect') = await import(path)
      return (await api.inspect(new File([Uint8Array.from(bytes)], 'private.wdf'))).can
    },
    { path: modulePath, bytes: Array.from(map) },
  )
  expect(calls).toEqual((await inspect(map)).can)
  expect(calls?.[0]).toMatchObject({ name: 'peak-ratio', request: { unit: 'cm⁻¹' } })
  expect(JSON.stringify(calls)).not.toContain('private')
  const result = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/inspect') = await import(path)
    const url = new URL('/sample.gsf?token=secret', location.href)
    const session = await api.openInspection(url)
    try {
      const thumb = await session.preview({ width: 10, height: 10 })
      return {
        report: session.inspection,
        width: thumb.width,
        value: (await session.readPoint({ x: 1, y: 0 })).value,
      }
    } finally {
      await session.close()
    }
  }, modulePath)
  expect(loaded.some((name) => name.startsWith('http-range-'))).toBe(true)
  expect(result.report.status).toBe('open')
  expect(JSON.stringify(result)).not.toContain('secret')
  expect(result.width).toBe(2)
  expect(result.value).toBe(7)
  expect(headRequests).toBe(0)
  // CORS hides Content-Range here, but exposes Content-Length on HEAD.
  const value = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/inspect') = await import(path)
    const url = new URL('https://images.example.test/sample.gsf?token=secret')
    return (await api.readPoint(url, { x: 1, y: 0 })).value
  }, modulePath)
  expect(value).toBe(7)
  expect(headRequests).toBe(1)
})
