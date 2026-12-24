import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { convert } from '../src/index.ts'
import { makePsd } from '../tests/support/make-psd.ts'
import { loadBundles } from './load-bundles.ts'

declare const inspectPsd: typeof import('../src/inspect/index.ts')

test('reads a PSB and its layers in a browser like in Node.js', async ({ baseURL, page }) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { convert } from './src/convert/index.ts'
        export { inspect } from './src/inspect/index.ts'`,
      resolveDir: process.cwd(),
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'psd',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  const loaded: string[] = []
  await page.route('**/psd/*.js', (route) => {
    const body = scripts.get(basename(route.request().url())) ?? ''
    loaded.push(body)
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  const address = new URL('/psd.html', baseURL).href
  await page.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto(address)

  // This one has 32-bit samples, and layers with ZIP and prediction.
  const psb = await readFile('tests/fixtures/psd/32bit5x5.psb')
  const blank = await readFile('tests/fixtures/psd/layer-name-emoji.psd')
  const path = '/psd/stdin.js'
  await page.evaluate(async (path) => {
    await import(path)
  }, path)
  expect(loaded.join('')).not.toContain('Maximize Compatibility')

  const result = await page.evaluate(
    async ({ path, psb, blank }) => {
      const api: typeof import('purejsimage') = await import(path)
      const file = new File([Uint8Array.from(psb)], 'art.psb')
      const report = await api.inspect(file)
      const pictures: number[][] = []
      for (let dataset = 0; dataset < (report.datasetCount ?? 0); dataset++)
        pictures.push([...(await api.convert(file, { format: 'png', dataset })).bytes])
      const drawing = new File([Uint8Array.from(blank)], 'blank.psd')
      const refused = await api.convert(drawing, { format: 'png' }).catch(String)
      return { names: report.layers?.items.map(({ name }) => name), pictures, refused }
    },
    { path, psb: [...psb], blank: [...blank] },
  )
  expect(result.names).toEqual(['Background', 'Background copy', 'Background copy 2'])
  expect(result.pictures).toHaveLength(4)
  for (const [dataset, bytes] of result.pictures.entries()) {
    const here = await convert(psb, { format: 'png', dataset })
    expect(PNG.sync.read(Buffer.from(bytes)).data).toEqual(
      PNG.sync.read(Buffer.from(here.bytes)).data,
    )
  }
  expect(result.refused).toContain('This PSD has no merged picture')
})

test('lists a faint layer after a page ending in empty layers', async ({ page }) => {
  await loadBundles(page, { inspectPsd: 'src/inspect/index.ts' })
  const planes = [0, 1, 2].map((n) => Uint8Array.of(n))
  const file = makePsd({
    width: 1,
    height: 1,
    planes,
    layers: [
      ...Array.from({ length: 40 }, (_, i) => ({ name: String(i) })),
      {
        name: 'faint',
        width: 1,
        height: 1,
        opacity: 1,
        channels: planes.map((p, i) => [i, p] as const),
      },
    ],
  })
  const layer = await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)])
      const dataset = (await inspectPsd.inspect(file)).layers?.nextDataset
      if (!dataset) throw new Error('Missing second page')
      return (await inspectPsd.inspect(file, { dataset })).layers?.items[0]
    },
    [...file],
  )
  expect(layer).toMatchObject({ index: 40, name: 'faint', opacity: 0.004 })
})

declare const convertPsd: typeof import('../src/convert/index.ts')

test('reads a merged PSD with a ZIP stream per channel', async ({ page }) => {
  await loadBundles(page, { convertPsd: 'src/convert/index.ts' })
  const file = makePsd({
    width: 2,
    height: 1,
    compression: 2,
    separate: true,
    planes: [1, 2, 3].map((n) => Uint8Array.of(n, 255 - n)),
  })
  const value = await page.evaluate(
    async (bytes) => {
      const result = await convertPsd.convert(Uint8Array.from(bytes), { format: 'png' })
      return [...result.bytes]
    },
    [...file],
  )
  expect([...PNG.sync.read(Buffer.from(value)).data]).toEqual([1, 2, 3, 255, 254, 253, 252, 255])
})

test('keeps straight color in a pale layer and its merged ZIP picture', async ({ page }) => {
  await loadBundles(page, { convertPsd: 'src/convert/index.ts' })
  const planes = [200, 190, 180, 127].map((value) => Uint8Array.of(value))
  const file = makePsd({
    width: 1,
    height: 1,
    compression: 2,
    separate: true,
    transparent: true,
    planes,
    layers: [
      {
        name: 'L1',
        width: 1,
        height: 1,
        channels: planes.map((p, i) => [i === 3 ? -1 : i, p] as const),
      },
    ],
  })
  const result = await page.evaluate(
    async (bytes) => {
      const { bytes: png, report } = await convertPsd.convert(Uint8Array.from(bytes), {
        format: 'png',
      })
      return { png: [...png], report }
    },
    [...file],
  )
  expect([...PNG.sync.read(Buffer.from(result.png)).data]).toEqual([200, 190, 180, 127])
  expect(result.report).toContain('mixed with white')
})

test('suggests PackBits if a browser cannot decompress a ZIP picture', async ({ page }) => {
  await loadBundles(page, { convertPsd: 'src/convert/index.ts' })
  const file = makePsd({
    width: 1,
    height: 1,
    compression: 2,
    planes: [1, 2, 3].map((value) => Uint8Array.of(value)),
  })
  const message = await page.evaluate(
    async (bytes) => {
      Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined })
      return convertPsd.convert(Uint8Array.from(bytes), { format: 'png' }).catch(String)
    },
    [...file],
  )
  expect(message).toMatch(/ImageError.*DecompressionStream.*PackBits/)
})

declare const psd: typeof import('../src/codec-entries/psd.ts')
declare const limits: typeof import('../src/limits.ts')

test('stops a PSD read before returning the cancelled band', async ({ page }) => {
  await loadBundles(page, { psd: 'src/codec-entries/psd.ts', limits: 'src/limits.ts' })
  const file = makePsd({ width: 1, height: 1, planes: [1, 2, 3].map((v) => Uint8Array.of(v)) })
  const stopped = await page.evaluate(
    async (input) => {
      const bytes = Uint8Array.from(input)
      const control = new AbortController()
      let reading = false
      const source = {
        size: bytes.length,
        async read(offset: number, length: number) {
          if (reading) control.abort()
          return bytes.subarray(offset, offset + length)
        },
      }
      const decoder = await psd.psdCodec.createDecoder?.(source, limits.defaultImageLimits)
      if (!decoder) throw new Error('Missing PSD decoder')
      reading = true
      try {
        await decoder.decode({ signal: control.signal })[Symbol.asyncIterator]().next()
        return false
      } catch (error) {
        return control.signal.aborted && error === control.signal.reason
      }
    },
    [...file],
  )
  expect(stopped).toBe(true)
})

test('keeps palette colors across reads from a shared PSD buffer', async ({ page }) => {
  await loadBundles(page, { psd: 'src/codec-entries/psd.ts', limits: 'src/limits.ts' })
  const file = makePsd({
    mode: 'indexed',
    width: 1,
    height: 1,
    planes: [Uint8Array.of(1)],
    palette: Uint8Array.from({ length: 768 }, (_, i) => i + (i >> 8) * 41),
    resources: [[1047, Uint8Array.of(0, 0)]],
  })
  const pixel = await page.evaluate(
    async (input) => {
      const scratch = new Uint8Array(input.length)
      const source = {
        size: input.length,
        async read(offset: number, length: number) {
          scratch.fill(0)
          scratch.set(input.slice(offset, offset + length))
          return scratch.subarray(0, length)
        },
      }
      const decoder = await psd.psdCodec.createDecoder?.(source, limits.defaultImageLimits)
      if (!decoder) throw new Error('Missing PSD decoder')
      for await (const block of decoder.decode()) return [...block.data]
      return []
    },
    [...file],
  )
  expect(pixel).toEqual([1, 42, 83, 255])
})
