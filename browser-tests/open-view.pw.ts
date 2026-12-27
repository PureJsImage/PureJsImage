import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

test('shows a File to a model and leads back to its pixels', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    outdir: 'open-view',
    write: false,
  })
  const scripts = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  await page.route('/open-view/*.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: scripts.get(basename(route.request().url())) ?? '',
    }),
  )
  await page.route('/open-view.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  await page.goto('/open-view.html')

  const sensor = await page.evaluate(
    async ({ path, data }) => {
      const { openView, inspect }: typeof import('purejsimage') = await import(path)
      const file = new File([Uint8Array.from(data)], 'sensor.dng')
      const controller = new AbortController()
      const view = await openView(
        { file, component: 0 },
        { maxEdge: 64, signal: controller.signal },
      )
      const black = view.overview.range?.[0]
      const tokens = view.tiles().tokens
      controller.abort()
      const cancelled = await view.zoom(view.overview.region).then(
        () => false,
        (error: unknown) => error === controller.signal.reason,
      )
      await view.close()
      return { black, tokens, cancelled, next: (await inspect({ file, dataset: 0 })).next }
    },
    {
      path: '/open-view/browser.js',
      data: Array.from(readFileSync('tests/fixtures/dng/sensor.dng')),
    },
  )
  expect(sensor.black).toBeGreaterThanOrEqual(1024)
  expect(sensor).toMatchObject({ tokens: 6, cancelled: true })
  expect(sensor.next).toContain('--dataset')

  // A red square of 40 pixels around column 1,800 and row 320, in a photo that is stored turned.
  const mark = { create: { width: 40, height: 40, channels: 3, background: '#e6141e' } } as const
  const upright = await sharp({
    create: { width: 2000, height: 1400, channels: 3, background: '#c8c8c8' },
  })
    .composite([{ input: await sharp(mark).png().toBuffer(), left: 1780, top: 300 }])
    .png()
    .toBuffer()
  const photo = await sharp(upright).rotate(270).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const warning = await page.evaluate(
    async ({ path, data }) => {
      const { openView }: typeof import('purejsimage') = await import(path)
      const view = await openView(Uint8Array.from(data), {
        tolerantDecoding: 'partial',
        maxEdge: 128,
      })
      try {
        return (await view.zoom({ x: 0, y: 0, width: 30, height: 30 })).shows
      } finally {
        await view.close()
      }
    },
    { path: '/open-view/browser.js', data: Array.from(photo.subarray(0, photo.length * 0.6)) },
  )
  expect(warning).toContain('damaged')
  const found = await page.evaluate(
    async ({ path, data }) => {
      const { openView }: typeof import('purejsimage') = await import(path)
      const file = new File([Uint8Array.from(data)], 'photo.jpg')
      const view = await openView(file, { for: 'claude' })
      const zoomed = await view.zoom({ x: 1500, y: 100, width: 500, height: 400 })
      const places = []
      for (const picture of [view.overview, zoomed]) {
        const { bytes, mimeType: type, width, height } = picture
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type }))
        const canvas = new OffscreenCanvas(width, height)
        const context = canvas.getContext('2d')
        if (!context) throw Error('This browser has no 2D canvas')
        context.drawImage(bitmap, 0, 0)
        const { data } = context.getImageData(0, 0, width, height)
        let [sumX, sumY, count] = [0, 0, 0]
        for (let i = 0; i < width * height; i++) {
          if ((data[4 * i] ?? 0) < 180 || (data[4 * i + 1] ?? 0) > 80) continue
          sumX += i % width
          sumY += Math.floor(i / width)
          count++
        }
        places.push(picture.toFile(sumX / count, sumY / count))
      }
      const { width, height, hidden } = view
      const size = { width: view.overview.width, height: view.overview.height }
      await view.close()
      return { width, height, hidden, size, full: zoomed.scale, places }
    },
    { path: '/open-view/browser.js', data: Array.from(photo) },
  )
  expect(found).toMatchObject({ width: 2000, height: 1400, full: 1 })
  expect(found.hidden).toMatch(/^Letters smaller than about \d+ pixels of the file/u)
  expect(Math.max(found.size.width, found.size.height)).toBeLessThanOrEqual(1568)
  expect(found.places).toHaveLength(2)
  for (const { x, y, stored } of found.places) {
    expect(Math.abs(x - 1799.5)).toBeLessThanOrEqual(2)
    expect(Math.abs(y - 319.5)).toBeLessThanOrEqual(2)
    // Turned clockwise by 90 degrees, the first stored row becomes the last column.
    expect(stored).toEqual({ x: y, y: 1999 - x })
  }
})
