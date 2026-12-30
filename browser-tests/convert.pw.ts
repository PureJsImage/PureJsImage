declare const library: typeof import('../src/browser.ts')

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { openImage } from '../src/blocks/node.ts'
import { readNpy, readTiff } from '../tests/support/programs/read-values.ts'

async function serve(page: Page, address: string): Promise<() => number> {
  const { outputFiles, metafile } = await build({
    metafile: true,
    entryPoints: ['src/convert/index.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'convert',
    write: false,
  })
  expect(
    Object.keys(metafile.inputs).filter((path) => /\/(heif|heic|hevc)[./-]/u.test(path)),
  ).toEqual([])
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  let loaded = 0
  await page.route('**/convert/*.js', (route) => {
    const body = scripts.get(basename(route.request().url()))
    // A shared module can be empty.
    if (body === undefined) throw new Error('Missing browser module')
    loaded += body.length
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto(address)
  return () => loaded
}

test('converts local photos and offers a choice in a browser', async ({ baseURL, page }) => {
  const loaded = await serve(page, new URL('/convert.html', baseURL).href)

  // Red on the left and blue on the right as stored, so red is on top when it is upright.
  const [width, height] = [160, 100]
  const half = { create: { width: 80, height, channels: 3 as const, background: '#0000ff' } }
  const photo = await sharp({ create: { width, height, channels: 3, background: '#ff0000' } })
    .composite([{ input: half, left: 80, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 95 })
    .toBuffer()
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/convert') = await import(path)
      const file = new File([Uint8Array.from(data)], 'photo.jpg', { type: 'image/jpeg' })
      const one = await api.convert(file, { format: 'webp', width: 50, maxBytes: 2000 })
      const again = await api.convert(file, one.recipe, { verify: true })
      const { small, square } = await api.convertMany(file, {
        small: { format: 'png', width: 20 },
        square: { format: 'jpeg', width: 40, height: 40, fit: 'cover' },
      })
      const accept = ['webp', 'jpeg', 'png'] as const
      const png = await api.convert(small.bytes, { accept })
      const jpeg = await api.convert(square.bytes, { accept })
      const plan = await api.explainConvert(file, { format: 'webp', width: 50 })
      const mislabeled = new Blob([Uint8Array.from(data)], { type: 'image/png' })
      const fromBlob = await api.explainConvert(mislabeled, { format: 'webp', width: 50 })
      let refusal: unknown
      try {
        await api.convert(file, { format: 'png', width: 20, maxBase64Bytes: 5 })
      } catch (error) {
        if (error instanceof Error && 'details' in error) refusal = error.details
      }
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(one.bytes)]))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('No canvas')
      context.drawImage(bitmap, 0, 0)
      const color = (y: number) => {
        const [red = 0, , blue = 0] = context.getImageData(25, y, 1, 1).data
        return red > blue ? 'red' : 'blue'
      }
      let wrong = ''
      try {
        // Callers without types write this.
        await api.convert(file, JSON.parse('{"format":"webp","maxWidth":5}'))
      } catch (error) {
        wrong = String(error)
      }
      return {
        replay: [
          png.program?.outputs?.picture?.format,
          'program' in jpeg,
          jpeg.report.includes('Use "recipe"'),
        ],
        size: [bitmap.width, bitmap.height],
        colors: [color(10), color(70)],
        within: one.bytes.length <= 2000,
        refusal,
        encoded: btoa(String.fromCharCode(...small.bytes)).length,
        changes: one.changes.map(({ code }) => code),
        checkedRows: again.checks?.find((check) => check.name === 'decodes')?.actual,
        same: one.bytes.join() === again.bytes.join(),
        many: [small.width, small.height, square.width, square.height],
        plan: [plan.width, plan.height],
        fromBlob: [fromBlob.width, fromBlob.height],
        wrong,
      }
    },
    { path: '/convert/index.js', data: Array.from(photo) },
  )
  expect(result).toMatchObject({
    replay: ['png', false, true],
    size: [50, 80],
    colors: ['red', 'blue'],
    within: true,
    same: true,
    checkedRows: 80,
    many: [20, 32, 40, 40],
    plan: [50, 80],
    fromBlob: [50, 80],
  })
  expect(result.changes).toContain('TURNED')
  expect(result.refusal).toEqual({
    stage: 'encode',
    limit: 'maxBase64Bytes',
    unit: 'bytes',
    allowed: 5,
    smallest: result.encoded,
    bytesWritten: 0,
  })
  expect(result.wrong).toContain('Use "width"')
  // A photo does not load the readers of scientific files.
  const photoOnly = loaded()
  expect(photoOnly).toBeLessThan(900_000)

  const values = [1, 2, 3, 4].flatMap((n) => Array.from({ length: 30 }, () => n))
  const choice = await page.evaluate(
    async ({ path, values }) => {
      const api: typeof import('purejsimage/convert') = await import(path)
      // A NumPy array of 4 planes of 5 by 6 values.
      const header = "{'descr': '<f4', 'fortran_order': False, 'shape': (4, 5, 6), }".padEnd(117)
      const head = new TextEncoder().encode(`${header}\n`)
      const start = Uint8Array.of(0x93, 78, 85, 77, 80, 89, 1, 0, head.length, 0)
      const file = new File([start, head, new Float32Array(values)], 'stack.npy')
      let error = ''
      try {
        await api.convert(file, { format: 'png' })
      } catch (caught) {
        error = JSON.stringify(caught)
      }
      const outputs = await api.convertMany(file, {
        npy: { format: 'npy', at: { axis0: 1 } },
        tiff: { format: 'tiff', at: { axis0: 2 } },
        cog: { format: 'cog', at: { axis0: 3 } },
        png: { format: 'png', at: { axis0: 1 }, range: [0, 4], width: 3 },
        zarr: { format: 'ome-zarr' },
      })
      return {
        error,
        files: Object.values(outputs).map(({ bytes }) => Array.from(bytes)),
      }
    },
    { path: '/convert/index.js', values },
  )
  const { code, suggested } = JSON.parse(choice.error)
  expect(code).toBe('CHOOSE_PLANE')
  expect(suggested).toMatchObject({ format: 'png' })
  expect(loaded()).toBeGreaterThan(photoOnly)

  // The files hold the samples, also when a browser compresses them in its own way.
  const [npy = [], tiff = [], cog = [], png = [], zarr = []] = choice.files
  const plane = (value: number) => Array.from({ length: 30 }, () => value)
  expect(Array.from(readNpy(Uint8Array.from(npy)).data)).toEqual(plane(2))
  expect(Array.from(readTiff(Uint8Array.from(tiff)).data)).toEqual(plane(3))
  expect(Array.from(readTiff(Uint8Array.from(cog)).data)).toEqual(plane(4))
  const stack = openImage(Uint8Array.from(zarr), { name: 'stack.ozx', at: { t: 3 } })
  expect(Array.from((await stack.pixels()).data, Number)).toEqual(plane(4))
  const { data, info } = await sharp(Uint8Array.from(png))
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect([info.width, info.height, ...new Set(data)]).toEqual([3, 3, 128])
})

test('writes OME-Zarr into a folder of private storage', async ({
  baseURL,
  browserName,
  page: windowed,
  playwright,
}, info) => {
  // WebKit has no private storage without a profile on disk.
  const context =
    browserName === 'webkit' &&
    (await playwright.webkit.launchPersistentContext(info.outputPath('profile')))
  const page = context ? await context.newPage() : windowed
  await serve(page, new URL('/convert.html', baseURL).href)
  const found = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/convert') = await import(path)
    // Four planes of 5 by 6 values: 1, 2, 3 and 4.
    const header = "{'descr': '<f4', 'fortran_order': False, 'shape': (4, 5, 6), }".padEnd(117)
    const head = new TextEncoder().encode(`${header}\n`)
    const start = Uint8Array.of(0x93, 78, 85, 77, 80, 89, 1, 0, head.length, 0)
    const values = Float32Array.from({ length: 120 }, (_, i) => 1 + Math.floor(i / 30))
    const file = new File([start, head, values], 'stack.npy')
    const root = await navigator.storage.getDirectory()
    const name = `stack-${crypto.randomUUID()}`
    const folder = await root.getDirectoryHandle(name, { create: true })
    const write = () =>
      api.convert(file, { format: 'ome-zarr' }, { sink: api.folderSink(folder) }).then(
        ({ mimeType }) => mimeType,
        (caught: unknown) => String(caught),
      )
    const written = [await write(), await write()]
    const names: string[] = []
    for await (const entry of Reflect.get(folder, 'keys').call(folder)) names.push(entry)
    let chunk: number[] = []
    if (names.length) {
      let at = folder
      for (const part of ['0', 'c', '2', '0']) at = await at.getDirectoryHandle(part)
      const stored = await (await at.getFileHandle('0')).getFile()
      const plain = stored.stream().pipeThrough(new DecompressionStream('gzip'))
      chunk = Array.from(new Float32Array(await new Response(plain).arrayBuffer()).slice(0, 7))
    }
    await root.removeEntry(name, { recursive: true })
    return { written, names: names.sort(), chunk }
  }, '/convert/index.js')
  if (context) await context.close()
  expect(found).toEqual({
    // A folder that was written once is not empty the second time.
    written: ['application/vnd.zarr', expect.stringContaining('is not empty')],
    names: ['0', 'zarr.json'],
    chunk: [3, 3, 3, 3, 3, 3, 0],
  })
})

test('fills transparent PNG pixels on request in a browser', async ({ baseURL, page }) => {
  await serve(page, new URL('/convert.html', baseURL).href)
  const input = await sharp(Uint8Array.of(0, 0, 0, 128, 255, 0, 0, 0), {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .png()
    .toBuffer()
  const result = await page.evaluate(
    async ({ path, data }) => {
      const { convert }: typeof import('purejsimage/convert') = await import(path)
      const { bytes, changes } = await convert(Uint8Array.from(data), {
        accept: ['png'],
        background: '#ffffff',
      })
      return { bytes: [...bytes], changes }
    },
    { path: '/convert/index.js', data: [...input] },
  )
  expect(result.changes).toEqual([
    { code: 'ALPHA_FLATTENED', message: 'Transparent parts were filled with #ffffff.' },
  ])
  expect(await sharp(Buffer.from(result.bytes)).raw().toBuffer()).toEqual(
    await sharp(input).flatten({ background: '#ffffff' }).raw().toBuffer(),
  )
})

test('keeps unchanged pixels opaque between filled frames', async ({ baseURL, page }) => {
  await serve(page, new URL('/convert.html', baseURL).href)
  const frame = await sharp(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 128, 0, 0, 0, 255), {
    raw: { width: 3, height: 1, channels: 4 },
  })
    .png()
    .toBuffer()
  const input = await sharp([frame, await sharp(frame).flop().png().toBuffer()], {
    join: { animated: true },
  })
    .webp({ lossless: true, delay: [100, 200] })
    .toBuffer()
  const outputs = await page.evaluate(
    async ({ path, data }) => {
      const { convert }: typeof import('purejsimage/convert') = await import(path)
      const bytes = Uint8Array.from(data)
      const background = '#ffffff'
      const gif = await convert(bytes, { format: 'gif', background })
      const webp = await convert(bytes, { format: 'webp', lossless: true, background })
      return [[...gif.bytes], [...webp.bytes]]
    },
    { path: '/convert/index.js', data: [...input] },
  )
  const expected = await sharp(input, { animated: true })
    .flatten({ background: '#ffffff' })
    .raw()
    .toBuffer()
  for (const output of outputs) {
    const animation = sharp(Buffer.from(output), { animated: true })
    expect(await animation.metadata()).toMatchObject({ pages: 2, hasAlpha: false })
    expect(await animation.raw().toBuffer()).toEqual(expected)
  }
})

async function loadLibrary(page: Page) {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'library',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
}

test('replays deep and color-managed photos and padded values', async ({ page }) => {
  await loadLibrary(page)
  const jxl = readFileSync('benchmark/fixtures/jpegxl/conformance-alpha-nonpremultiplied.jxl')
  const photo = await sharp({ create: { width: 8, height: 4, channels: 3, background: '#399922' } })
    .withIccProfile('p3')
    .png()
    .toBuffer()
  const gray = await sharp(photo).toColourspace('grey16').png().toBuffer()
  const results = await page.evaluate(
    async ([jxl, photo, gray]) => {
      const png = { format: 'png', width: 6 } as const
      const box = { ...png, height: 5, fit: 'contain', background: '#abc123' } as const
      const done = []
      for (const [data, recipe] of [
        [jxl, box],
        [photo, png],
        [gray, { ...box, palette: 'viridis' }],
      ] as const) {
        const input = Uint8Array.from(data)
        const out = await library.convert(input, recipe)
        if (!out.program) throw Error('Missing program')
        const { picture } = await library.run(input, out.program).results()
        if (!picture?.bytes) throw Error('Missing picture')
        const bytes = picture.bytes
        done.push({
          depth: bytes[24],
          same: bytes.length === out.bytes.length && bytes.every((v, i) => v === out.bytes[i]),
        })
      }
      return done
    },
    [Array.from(jxl), Array.from(photo), Array.from(gray)] as const,
  )
  expect(results).toEqual([
    { depth: 16, same: true },
    { depth: 8, same: true },
    { depth: 8, same: true },
  ])
})

test('replays a 16-bit PNG program with a byte limit', async ({ page }) => {
  await loadLibrary(page)
  const input = await sharp(Uint16Array.of(1000, 51000, 700, 32768), {
    raw: { width: 1, height: 1, channels: 4 },
  })
    .toColourspace('rgb16')
    .png()
    .toBuffer()
  const bytes = await page.evaluate(async (data) => {
    const file = Uint8Array.from(data)
    const { program } = await library.convert(file, {
      accept: ['png'],
      background: '#000000',
      maxBytes: 1024,
    })
    if (!program) throw Error('Missing program')
    const { picture } = await library.run(file, program).results()
    return Array.from(picture?.bytes ?? [])
  }, Array.from(input))
  const output = await sharp(Buffer.from(bytes))
    .toColourspace('rgb16')
    .raw({ depth: 'ushort' })
    .toBuffer()
  expect([...new Uint16Array(output.buffer, output.byteOffset, output.length / 2)]).toEqual([
    500, 25500, 350,
  ])
})

test('describes a mislabeled File without exposing its name', async ({ page, baseURL }) => {
  await serve(page, new URL('/describe.html', baseURL).href)
  const bytes = await sharp({ create: { width: 6, height: 4, channels: 3, background: 'red' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  const result = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/convert') = await import(path)
      const file = new File([Uint8Array.from(data)], 'private.png', { type: 'image/png' })
      const converted = await api.convert(file, { format: 'png' }, { describe: true })
      return {
        source: converted.source,
        codes: converted.changes.map((c) => c.code),
        report: converted.report,
      }
    },
    { path: '/convert/index.js', data: Array.from(bytes) },
  )
  expect(result.source).toMatchObject({
    format: 'jpeg',
    width: 4,
    height: 6,
    declared: { nameMatches: false, mimeTypeMatches: false },
  })
  expect(result.codes).toContain('TYPE_MISMATCH')
  expect(JSON.stringify(result)).not.toContain('private')
})

test('keeps the camera preview beside a padded output', async ({ page, baseURL }) => {
  await serve(page, new URL('/convert.html', baseURL).href)
  const same = await page.evaluate(
    async ({ path, data }) => {
      const api: typeof import('purejsimage/convert') = await import(path)
      const input = Uint8Array.from(data)
      const recipe = { format: 'png', width: 4 } as const
      const alone = await api.convert(input, recipe)
      const { small } = await api.convertMany(input, {
        small: recipe,
        padded: { format: 'png', width: 18, height: 14, fit: 'contain' },
      })
      return small.bytes.join() === alone.bytes.join()
    },
    { path: '/convert/index.js', data: [...readFileSync('tests/fixtures/dng/preview.dng')] },
  )
  expect(same).toBe(true)
})

test('converts canvas ImageData with straight alpha', async ({ baseURL, page }) => {
  await serve(page, new URL('/convert.html', baseURL).href)
  const result = await page.evaluate(async (path) => {
    const api: typeof import('purejsimage/convert') = await import(path)
    const context = document.createElement('canvas').getContext('2d')
    if (!context) throw Error('No canvas')
    context.fillStyle = 'rgba(255,0,0,0.5)'
    context.fillRect(0, 0, 1, 1)
    const pixels = context.getImageData(0, 0, 2, 1)
    const original = Array.from(pixels.data)
    const output = await api.convert(pixels, { format: 'png' }, { verify: true })
    return { original, after: Array.from(pixels.data), bytes: Array.from(output.bytes) }
  }, '/convert/index.js')
  expect(result.after).toEqual(result.original)
  expect(Array.from(await sharp(Buffer.from(result.bytes)).raw().toBuffer())).toEqual(
    result.original,
  )
})
