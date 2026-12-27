import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

/** The entry as a bundler splits it, and the names of the files that the page asks for. */
async function servedBlocks(page: Page) {
  const { outputFiles, metafile } = await build({
    entryPoints: ['src/blocks/index.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'blocks',
    write: false,
    metafile: true,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  const sources = new Map(
    Object.entries(metafile.outputs).map(([path, { inputs }]) => [
      basename(path),
      Object.keys(inputs),
    ]),
  )
  const loaded: string[] = []
  await page.route('/blocks/*.js', (route) => {
    const name = basename(route.request().url())
    const body = scripts.get(name)
    // esbuild also writes chunks without any text.
    if (body === undefined) throw new Error(`Missing browser module ${name}`)
    loaded.push(name)
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route('/blocks.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/blocks.html')
  return { scripts, sources, loaded }
}

test('downloads at most 100 KiB before the first table of a photo, without codecs', async ({
  page,
}) => {
  const { scripts, sources, loaded } = await servedBlocks(page)
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer()
  const count = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const image = api.openImage(new File([Uint8Array.from(data)], 'photo.jpg'))
      return (await image.threshold({ above: 10 }).objects().table()).rowCount
    },
    { path: '/blocks/index.js', data: Array.from(photo) },
  )
  expect(count).toBe(1)
  // Only codecs and readers load these files.
  const decoding =
    /src\/(?:codecs|codec-entries|jpeg|xmp-|scientific\/(?:readers|formats|samples|dataset-adapters))/u
  const others = loaded.filter((name) => {
    const inputs = sources.get(name) ?? []
    return !inputs.length || !inputs.every((path) => decoding.test(path))
  })
  const bytes = others.reduce((sum, name) => sum + gzipSync(scripts.get(name) ?? '').length, 0)
  expect(bytes).toBeGreaterThan(50 * 1024)
  expect(bytes).toBeLessThanOrEqual(100 * 1024)
})

test('counts only detected radar returns and applies the gain in a browser', async ({ page }) => {
  await servedBlocks(page)
  const bytes = await readFile('tests/fixtures/scientific-containers/radar.pvol.h5')
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const radar = api.openImage(new File([Uint8Array.from(data)], 'radar.pvol.h5'), {
        dataset: 0,
        axes: ['range', 'azimuth'],
      })
      const table = await radar.statistics().table()
      return {
        count: table.column('finiteCount')[0],
        min: table.column('min')[0],
        max: table.column('max')[0],
        unit: table.columns.find(({ name }) => name === 'mean')?.unit,
      }
    },
    { path: '/blocks/index.js', data: Array.from(bytes) },
  )
  expect(result).toEqual({ count: 18, min: -31, max: -13, unit: 'dBZ' })
})

test('gives the same table as Node.js, to the last digit', async ({ page }) => {
  await servedBlocks(page)
  // Smoothed noise has many objects of irregular shape.
  const [width, height] = [400, 300]
  let seed = 7
  const values = Float32Array.from({ length: width * height }, () => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0
    return (seed >>> 16) & 255
  })
  const data = Array.from(encodeGsf({ width, height, values }))
  const measure = (api: typeof import('../src/blocks/index.ts'), bytes: number[]) =>
    api
      .openImage(new File([Uint8Array.from(bytes)], 'noise.gsf'))
      .blur({ sigma: 1.5 })
      .threshold({ above: 'otsu' })
      .objects()
      .table()
  const expected = (await measure(await import('../src/blocks/index.ts'), data)).rows()
  expect(expected.length).toBeGreaterThan(200)
  const rows = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const image = api.openImage(new File([Uint8Array.from(data)], 'noise.gsf'))
      return (
        await image.blur({ sigma: 1.5 }).threshold({ above: 'otsu' }).objects().table()
      ).rows()
    },
    { path: '/blocks/index.js', data },
  )
  expect(rows).toEqual(expected)
})

test('runs, saves and draws a chain on local files in a browser', async ({ page }) => {
  const { loaded } = await servedBlocks(page)
  // Two bright squares, 20 and 10 pixels wide, on a field that needs six tiles.
  const [width, height] = [600, 300]
  const bright = (x: number, y: number) =>
    (x >= 250 && x < 270 && y >= 245 && y < 265) || (x >= 500 && x < 510 && y >= 20 && y < 30)
  const values = Float32Array.from({ length: width * height }, (_, i) =>
    bright(i % width, Math.floor(i / width)) ? 5 : 1,
  )
  const data = encodeGsf({ width, height, values, xReal: 6e-4, yReal: 3e-4, xyUnit: 'm' })
  const heights = encodeGsf({ width: 1, height: 1, values: [3], valueUnit: 'm' })
  const result = await page.evaluate(
    async ({ path, data, heights }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const message = (work: () => unknown) => {
        try {
          work()
        } catch (error) {
          return error instanceof Error ? error.message : ''
        }
      }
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
      const chain = api.openImage(file).use(double).threshold({ above: 9 }).objects()
      // Asked for together, so the file is read once.
      const [table, drawn, look] = await Promise.all([
        chain.table(),
        chain.outline().file(),
        chain.outline().look(),
      ])
      const program: import('purejsimage/blocks').Program = JSON.parse(JSON.stringify(chain))
      const again = await api.run(file, program, { blocks: [double] }).table()
      const picture = new File([Uint8Array.from(drawn.bytes)], 'drawn.png')
      const bitmap = await createImageBitmap(picture)
      const sheet = await createImageBitmap(new Blob([Uint8Array.from(look.bytes)]))
      // The green line has no red. What stays white is each square without its edge.
      const inner = await (await api.openImage(picture)).threshold({ above: 254 }).objects().table()
      const measured = new File([Uint8Array.from(heights)], 'heights.gsf')
      const joined = await api.runMany([measured, file, new File(['text'], 'notes.txt'), picture], {
        version: 1,
        steps: [{ statistics: { component: 0 } }],
      })
      const model = await api.openImage(picture).pixels({
        type: 'float32',
        layout: 'nchw',
        scale: 1 / 255,
      })
      const controller = new AbortController()
      controller.abort()
      return {
        names,
        rows: table.rows().map(({ x, y, width, height, area }) => ({ x, y, width, height, area })),
        unit: table.columns.find(({ name }) => name === 'physicalArea')?.unit,
        same: JSON.stringify(again) === JSON.stringify(table),
        report: table.report,
        bitmap: [bitmap.width, bitmap.height],
        sheet: sheet.width === look.width && sheet.height === look.height,
        captions: look.panels.map(({ caption }) => caption),
        inner: inner.rows().map(({ x, y, area }) => [x, y, area]),
        joined: joined.rows().map(({ file, count, max }) => ({ file, count, max })),
        failed: joined.failed.map(({ file, code }) => [file, code]),
        model: [
          model.data.constructor.name,
          ...model.shape,
          model.data.reduce((a, b) => Math.max(a, b)),
        ],
        missing: message(() => api.run(file, program)),
        unreadable: await api
          .openImage(new File(['text'], 'a.txt'))
          .pixels()
          .catch((error: unknown) => error instanceof api.InspectionError),
        aborted: await chain
          .table({ signal: controller.signal })
          .catch((error: Error) => error.name),
      }
    },
    { path: '/blocks/index.js', data: Array.from(data), heights: Array.from(heights) },
  )
  const rows = [
    { x: 500, y: 20, width: 10, height: 10, area: 100 },
    { x: 250, y: 245, width: 20, height: 20, area: 400 },
  ]
  expect(result).toEqual({
    names: expect.arrayContaining(['region', 'blur', 'threshold', 'objects', 'outline']),
    rows,
    unit: 'm²',
    same: true,
    report: expect.stringContaining('objects: 2 found'),
    bitmap: [width, height],
    sheet: true,
    captions: [
      '0 open: 600 x 300',
      '1 browser.double',
      '2 threshold: above 9',
      '3 objects: 2 found',
      '4 outline',
    ],
    inner: [
      [501, 21, 64],
      [251, 246, 324],
    ],
    joined: [
      { file: 'squares.gsf', count: width * height, max: 5 },
      { file: 'drawn.png', count: width * height, max: 255 },
    ],
    failed: [
      ['heights.gsf', 'OTHER_UNIT'],
      ['notes.txt', 'UNSUPPORTED_FORMAT'],
    ],
    model: ['Float32Array', 1, 3, height, width, 1],
    missing: expect.stringContaining('The custom block "browser.double" was not supplied'),
    unreadable: true,
    aborted: 'AbortError',
  })
  // Readers and encoders load on demand.
  expect(loaded.some((name) => name.startsWith('gsf-'))).toBe(true)
  expect(loaded.some((name) => /^(?:avif|jpeg|tiff|webp)-/u.test(name))).toBe(false)
})

test('measures stored gray and draws linear samples as sRGB', async ({ page }) => {
  await servedBlocks(page)
  const samples = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/blocks') = await import(path)
    const image = api.openImage(
      Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAAAAADcV1ARAAAABGdBTUEAAYagMeiWXwAAAA1JREFUeJxjYHBo+A8AAsQBwDi+YZEAAAAASUVORK5CYII=',
        ),
        (c) => c.charCodeAt(0),
      ),
    )
    const { bytes } = await image.file({ format: 'png' })
    if (!bytes) throw Error('Missing PNG')
    const pgm = api.openImage(new TextEncoder().encode('P2\n2 1\n4095\n1024 4095\n'))
    // tifffile wrote four rows of six 15-bit samples, with padding at each row end.
    const tiff = api.openImage(
      Uint8Array.from(
        atob(
          'SUkqAAgAAAANAAABBAABAAAABgAAAAEBBAABAAAABAAAAAIBAwABAAAADwAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAA0AAAABUBAwABAAAAAQAAABYBBAABAAAABAAAABcBBAABAAAAMAAAABoBBQABAAAAqgAAABsBBQABAAAAsgAAACgBAwABAAAAAQAAADEBAgAMAAAAugAAAAAAAAABAAAAAQAAAAEAAAABAAAAdGlmZmZpbGUucHkAAAAAAAAAAAAAAAAAAAVVU////9//wAAAAAVVU////9//wAAAAAVVU////9//wAAAAAVVU////9//wA==',
        ),
        (c) => c.charCodeAt(0),
      ),
    )
    return [
      Number((await image.pixels()).data[1]),
      Number((await api.openImage(bytes).pixels()).data[1]),
      Number((await pgm.pixels()).data[1]),
      Number((await tiff.pixels()).data[22]),
    ]
  }, '/blocks/index.js')
  expect(samples).toEqual([64, 137, 4095, 32766])
})

test('draws labeled panels with a calibrated scale bar', async ({ page }) => {
  await servedBlocks(page)
  const width = 160,
    height = 80
  const data = encodeGsf({
    width,
    height,
    values: new Float32Array(width * height).fill(1),
    xReal: 20000,
    yReal: 10000,
    xyUnit: 'm',
  })
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const image = api.openImage(new File([Uint8Array.from(data)], 'plane.gsf'))
      const red = image.merge({ red: 'source', ranges: { red: { min: 0, max: 1 } } })
      const blend = red.overlay({ with: image.threshold({ above: 0 }), color: '#0000ff' })
      const figure = await image
        .montage({
          images: ['source', blend.text({ text: 'A' }).scaleBar()],
          labels: ['Signal', 'Overlay'],
          columns: 2,
          gap: 4,
        })
        .pixels()
      const at = 3 * (40 * figure.width + 244)
      return {
        width: figure.width,
        report: figure.report,
        pixel: Array.from(figure.data.slice(at, at + 3), Number),
      }
    },
    { path: '/blocks/index.js', data: Array.from(data) },
  )
  expect(result.width).toBe(324)
  expect(result.pixel).toEqual([128, 0, 128])
  expect(result.report).toContain('5 km across 40 pixels')
})

test('measures gray samples above eight bits without display conversion', async ({ page }) => {
  await servedBlocks(page)
  const names = ['signed.jp2', '10.avif', '12.jxl']
  const files = await Promise.all(
    names.map(async (name) => ({
      name,
      bytes: Array.from(await readFile(`tests/fixtures/values/${name}`)),
    })),
  )
  const results = await page.evaluate(
    async ({ path, files }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const ranges = []
      for (const { bytes, name } of files) {
        const image = api.openImage(new File([Uint8Array.from(bytes)], name))
        const { min, max } = (await image.statistics().table()).row(0)
        ranges.push([min, max])
      }
      return ranges
    },
    { path: '/blocks/index.js', files },
  )
  expect(results).toEqual([
    [-1536, 1533],
    [0, 1023],
    [0, 4095],
  ])
})

test('reads a GSF table and an RGB NRRD without the full reader index', async ({ page }) => {
  const { loaded, sources } = await servedBlocks(page)
  const map = encodeGsf({ width: 4, height: 3, values: new Float32Array(12).fill(20) })
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const image = api.openImage(new File([Uint8Array.from(data)], 'map.gsf'))
      const table = await image.threshold({ above: 10 }).objects().table()
      const header =
        'NRRD0005\ntype: uchar\ndimension: 3\nsizes: 3 2 1\nkinds: RGB-color space space\nencoding: raw\n\n'
      const file = new File([header, Uint8Array.of(1, 2, 3, 4, 5, 6)], 'color.nrrd')
      const pixels = await api.openImage(file).pixels()
      return [table.rowCount, pixels.width, pixels.height, ...pixels.data]
    },
    { path: '/blocks/index.js', data: Array.from(map) },
  )
  expect(result).toEqual([1, 2, 1, 1, 2, 3, 4, 5, 6])
  expect(loaded.flatMap((name) => sources.get(name) ?? [])).not.toContain(
    'src/scientific/browser-reader-index.ts',
  )
})

test('cleans a page and measures the ink in a browser', async ({ page }) => {
  await servedBlocks(page)
  const result = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/blocks') = await import(path)
    const head = new TextEncoder().encode('P5\n128 128\n255\n')
    const data = Uint8Array.from({ length: 128 * 128 }, (_, i) =>
      Math.floor(i / 128) % 16 < 3 ? 0 : 210,
    )
    const file = new File([head, data], 'page.pgm')
    const p = await api
      .openImage(file)
      .rectify()
      .removeBorders()
      .straighten()
      .evenLight()
      .threshold({ below: 'local' })
      .despeckle()
      .pageFacts()
      .table()
    return { empty: p.row(0).empty, report: p.report }
  }, '/blocks/index.js')
  expect(result.empty).toBe(0)
  expect(result.report).toContain('Sauvola')
  expect(result.report).toContain('Lines at 0 degrees')
})

test('keeps a packed value through a mask until pixels are requested', async ({ page }) => {
  await servedBlocks(page)
  const bytes = await readFile('tests/fixtures/values/classic.nc')
  const result = await page.evaluate(
    async ({ path, bytes }) => {
      const api: typeof import('purejsimage/blocks') = await import(path)
      const image = api
        .openImage(new File([Uint8Array.from(bytes)], 'classic.nc'))
        .region({ x: 23, y: 11, width: 1, height: 1 })
      const kept = image.mask({ with: image.threshold({ above: 1 }) })
      return [(await kept.statistics().table()).row(0).mean, (await kept.pixels()).data[0]]
    },
    { path: '/blocks/index.js', bytes: Array.from(bytes) },
  )
  expect(result).toEqual([290.005, Math.fround(290.005)])
})
