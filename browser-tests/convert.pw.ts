import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

test('converts local photos and offers a choice in a browser', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/convert/index.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'convert',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  let loaded = 0
  await page.route('/convert/*.js', (route) => {
    const body = scripts.get(basename(route.request().url()))
    if (!body) throw new Error('Missing browser module')
    loaded += body.length
    return route.fulfill({ contentType: 'text/javascript', body })
  })
  await page.route('/convert.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  await page.goto('/convert.html')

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
      const again = await api.convert(file, one.recipe)
      const { small, square } = await api.convertMany(file, {
        small: { format: 'png', width: 20 },
        square: { format: 'jpeg', width: 40, height: 40, fit: 'cover' },
      })
      const plan = await api.explainConvert(file, { format: 'webp', width: 50 })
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
        size: [bitmap.width, bitmap.height],
        colors: [color(10), color(70)],
        within: one.bytes.length <= 2000,
        changes: one.changes.map(({ code }) => code),
        same: one.bytes.join() === again.bytes.join(),
        many: [small.width, small.height, square.width, square.height],
        plan: [plan.width, plan.height],
        wrong,
      }
    },
    { path: '/convert/index.js', data: Array.from(photo) },
  )
  expect(result).toMatchObject({
    size: [50, 80],
    colors: ['red', 'blue'],
    within: true,
    same: true,
    many: [20, 32, 40, 40],
    plan: [50, 80],
  })
  expect(result.changes).toContain('TURNED')
  expect(result.wrong).toContain('Use "width"')
  // A photo does not load the readers of scientific files.
  const photoOnly = loaded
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
      try {
        await api.convert(file, { format: 'png' })
      } catch (error) {
        return JSON.stringify(error)
      }
      return ''
    },
    { path: '/convert/index.js', values },
  )
  const { code, suggested } = JSON.parse(choice)
  expect(code).toBe('CHOOSE_PLANE')
  expect(suggested).toMatchObject({ format: 'png' })
  expect(loaded).toBeGreaterThan(photoOnly)
})
