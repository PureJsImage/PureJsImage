// Run against a local static preview after building the site. No instrument archives needed.
import { writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:4321')
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1')
  throw new Error('Pass the address of the local preview on 127.0.0.1.')
const folder = 'docs-astro/public/demo-data/scientific'
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
try {
  const page = await browser.newPage({
    viewport: { width: 1340, height: 926 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
  })
  for (const [id, path, selector] of [
    ['hela', '/scientific/?sample=hela', '#scientific-canvas'],
    ['apple', '/scientific/?sample=apple', '#scientific-canvas'],
    ['leica', '/scientific/ome-zarr-writing/', '#stack-preview'],
    ['patches', '/scientific/patches/', '#patch-canvas'],
    ['alloy', '/scientific/edax/', '#alloy-map'],
  ] as const) {
    await page.goto(new URL(path, origin).href)
    const canvas = page.locator(selector)
    await canvas.waitFor({ state: 'visible' })
    if (id === 'hela' || id === 'apple') {
      await page.locator('#pin-panel:not([hidden]):not([aria-busy])').waitFor()
    }
    if (id === 'apple') {
      await page.locator('#pin-traces').waitFor()
      await page.evaluate(() => document.fonts.ready)
      const box = await page.locator('.scientific-grid').boundingBox()
      if (!box) throw new Error('Missing spectrum comparison.')
      await page.screenshot({
        path: `${folder}/apple/comparison.jpg`,
        quality: 89,
        fullPage: true,
        clip: { x: box.x, y: Math.floor(box.y), width: box.width, height: 870 },
      })
    }
    const image = await canvas.evaluate((source) => {
      if (!(source instanceof HTMLCanvasElement)) throw new Error('Missing sample canvas.')
      const preview = document.createElement('canvas')
      preview.width = preview.height = 116
      const painter = preview.getContext('2d')
      if (!painter) throw new Error('Missing 2D context.')
      const { width, height } = source
      const size = Math.min(width, height)
      painter.imageSmoothingQuality = 'high'
      painter.drawImage(source, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 116, 116)
      return preview.toDataURL('image/webp', 0.88)
    })
    const prefix = 'data:image/webp;base64,'
    if (!image.startsWith(prefix)) throw new Error('Expected a WebP preview.')
    await writeFile(`${folder}/${id}/thumb.webp`, Buffer.from(image.slice(prefix.length), 'base64'))
  }
} finally {
  await browser.close()
}
