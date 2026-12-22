import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

test('runs, saves and draws a chain on local files in a browser', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/blocks/index.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'blocks',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  const loaded: string[] = []
  await page.route('/blocks/*.js', (route) => {
    const name = basename(route.request().url())
    const body = scripts.get(name)
    if (!body) throw new Error('Missing browser module')
    loaded.push(name)
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route('/blocks.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/blocks.html')
  // Two bright squares, 20 and 10 pixels wide, on a field that needs six tiles.
  const [width, height] = [600, 300]
  const bright = (x: number, y: number) =>
    (x >= 250 && x < 270 && y >= 245 && y < 265) || (x >= 500 && x < 510 && y >= 20 && y < 30)
  const values = Float32Array.from({ length: width * height }, (_, i) =>
    bright(i % width, Math.floor(i / width)) ? 5 : 1,
  )
  const data = encodeGsf({ width, height, values, xReal: 6e-4, yReal: 3e-4, xyUnit: 'm' })
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const names = api.describeBlocks().map(({ name }) => name)
      const file = new File([Uint8Array.from(data)], 'squares.gsf')
      const double = api.defineBlock({
        name: 'browser.double',
        neighbours: 0,
        parameters: {},
        run(input, output, _parameters, { width, height, stride, start }) {
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++)
              output[y * width + x] = 2 * (input[start + y * stride + x] ?? 0)
        },
      })
      const chain = (await api.open(file)).use(double).threshold({ above: 9 }).objects()
      const table = await chain.table()
      const program: import('purejsimage/blocks').Program = JSON.parse(JSON.stringify(chain))
      const again = await (await api.run(file, program, { blocks: [double] })).table()
      const drawn = await chain.outline().file()
      const picture = new File([Uint8Array.from(drawn.bytes)], 'drawn.png')
      const bitmap = await createImageBitmap(picture)
      const look = await chain.outline().look()
      const sheet = await createImageBitmap(new Blob([Uint8Array.from(look.bytes)]))
      // The green line has no red. What stays white is each square without its edge.
      const inner = await (await api.open(picture)).threshold({ above: 254 }).objects().table()
      const controller = new AbortController()
      controller.abort()
      return {
        names,
        rows: table.rows().map(({ x, y, width, height, pixelCount }) => ({
          x,
          y,
          width,
          height,
          pixelCount,
        })),
        area: table.column('physicalArea').unit,
        same: JSON.stringify(again) === JSON.stringify(table),
        bitmap: [bitmap.width, bitmap.height],
        sheet: sheet.width === look.width && sheet.height === look.height,
        captions: look.panels.map(({ caption }) => caption),
        inner: inner.rows().map(({ x, y, pixelCount }) => [x, y, pixelCount]),
        missing: await api.run(file, program).catch((error: Error) => error.message),
        aborted: await chain
          .table({ signal: controller.signal })
          .catch((error: Error) => error.name),
      }
    },
    { path: '/blocks/index.js', data: Array.from(data) },
  )
  const rows = [
    { x: 500, y: 20, width: 10, height: 10, pixelCount: 100 },
    { x: 250, y: 245, width: 20, height: 20, pixelCount: 400 },
  ]
  expect(result).toEqual({
    names: ['region', 'gray', 'blur', 'threshold', 'objects', 'statistics', 'outline'],
    rows,
    area: 'm²',
    same: true,
    bitmap: [width, height],
    sheet: true,
    captions: [
      '0 open: 600 x 300',
      '1 browser.double',
      '2 threshold: above 9',
      '3 objects: 2 found',
      '4 outline: on source, width 1',
    ],
    inner: [
      [501, 21, 64],
      [251, 246, 324],
    ],
    missing: expect.stringContaining('The custom block "browser.double" was not supplied'),
    aborted: 'AbortError',
  })
  // Readers and encoders load on demand.
  expect(loaded.some((name) => name.startsWith('gsf-'))).toBe(true)
  expect(loaded.some((name) => /^(?:avif|jpeg|tiff|webp)-/u.test(name))).toBe(false)
})
