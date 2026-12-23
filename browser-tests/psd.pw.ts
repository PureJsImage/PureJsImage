import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { convert } from '../src/index.ts'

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
