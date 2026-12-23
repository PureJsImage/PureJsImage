import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

test('one HTML file from disk opens a map and asks for no other file', async ({
  page,
}, testInfo) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { createTools } from './src/tools.ts'
        import { pngCodec } from './src/codec-entries/png.ts'
        import { gsfReader } from './src/scientific/readers/gsf.ts'
        const { openImage, run, convert } = createTools({ codecs: [pngCodec], readers: [gsfReader] })
        const output = document.querySelector('output')
        document.querySelector('input').onchange = ({ target }) =>
          show(target).catch((error) => { output.textContent = String(error) })
        async function show(target) {
          const [file] = target.files
          const image = openImage(file)
          const table = await image.threshold({ above: 1 }).objects().table()
          const { bytes, width } = await convert(file, { format: 'png', width: 20 })
          const smooth = await run(file, { version: 1, steps: [{ blur: { sigma: 1 } }] }).look()
          const view = await image.view()
          const tile = await view.tile({ level: 0, x: 0, y: 0 })
          await view.close()
          const picture = await createImageBitmap(new Blob([bytes]))
          output.textContent = JSON.stringify({
            areas: [...table.rows()].map(({ area }) => area),
            widths: [width, picture.width, tile.width],
            shown: smooth.width > 0,
          })
        }`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    minify: true,
    format: 'esm',
    write: false,
  })
  const [width, height] = [40, 30]
  // Two squares of 9 and 25 pixels.
  const values = Float32Array.from({ length: width * height }, (_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)]
    return (x >= 4 && x < 7 && y >= 4 && y < 7) || (x >= 20 && x < 25 && y >= 10 && y < 15) ? 2 : 0
  })
  const html = testInfo.outputPath('map.html')
  const script = outputFiles[0]?.text ?? ''
  await writeFile(
    html,
    `<!doctype html><meta charset="utf-8"><input type="file"><output></output><script type="module">${script}</script>`,
  )
  const requests: string[] = []
  const problems: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  page.on('pageerror', (error) => problems.push(error.message))
  const address = pathToFileURL(html).href
  await page.goto(address)
  const map = Buffer.from(encodeGsf({ width, height, values }))
  await page.setInputFiles('input', { name: 'map.gsf', mimeType: '', buffer: map })
  await expect(page.locator('output')).toHaveText(
    JSON.stringify({ areas: [9, 25], widths: [20, 20, 40], shown: true }),
  )
  expect(problems).toEqual([])
  expect(requests.filter((url) => url !== address && !/^(?:blob|data):/u.test(url))).toEqual([])
})

test('the examples of the guide work as written', async ({ page }, testInfo) => {
  const guide = await readFile('docs/browser-support.md', 'utf8')
  const [, section = ''] = guide.split('## Build a page that is one file')
  const examples = [...section.matchAll(/```js\n(.*?)```/gsu)].map(([, code]) => code)
  const app = examples.find((code) => code?.includes('createTools('))
  const mapToPng = examples.find((code) => code?.includes('function mapToPng('))
  const thumbnail = examples.find((code) => code?.includes('function thumbnail('))
  if (!app || !mapToPng || !thumbnail) throw new Error('Missing example in the browser guide')
  const markup = /```html\n(.*?)```/su.exec(section)?.[1] ?? ''
  const bundle = async (contents: string) => {
    const { outputFiles } = await build({
      stdin: { contents, resolveDir: process.cwd() },
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
    })
    return outputFiles[0]?.text ?? ''
  }
  const width = 60
  // Two round grains on a flat ground, and a height of 0 to 4 for the picture.
  const values = Float32Array.from({ length: width * 40 }, (_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)]
    return Math.hypot(x - 15, y - 12) < 6 || Math.hypot(x - 42, y - 26) < 8 ? 4 : 0
  })
  const buffer = Buffer.from(encodeGsf({ width, height: 40, values }))
  const map = { name: 'map.gsf', mimeType: '', buffer }

  const html = testInfo.outputPath('guide.html')
  const script = await bundle(app)
  await writeFile(
    html,
    markup.replace(/\/\*.*?\*\//u, () => script),
  )
  await page.goto(pathToFileURL(html).href)
  await page.setInputFiles('input', map)
  await expect(page.locator('p')).toHaveText('2 grains')
  await expect(page.locator('img')).toHaveJSProperty('naturalWidth', width)

  const small = await bundle(`${mapToPng}
    document.querySelector('input').onchange = async ({ target }) => {
      const picture = await createImageBitmap(await mapToPng(target.files[0]))
      const canvas = new OffscreenCanvas(picture.width, picture.height)
      const context = canvas.getContext('2d')
      context.drawImage(picture, 0, 0)
      const at = (x, y) => [...context.getImageData(x, y, 1, 1).data]
      document.querySelector('p').textContent = JSON.stringify([picture.width, at(15, 12), at(1, 1)])
    }`)
  await writeFile(
    html,
    markup.replace(/\/\*.*?\*\//u, () => small),
  )
  await page.goto(pathToFileURL(html).href)
  await page.setInputFiles('input', map)
  await expect(page.locator('p')).toHaveText('[60,[255,255,255,255],[0,0,0,255]]')

  const resize = await bundle(`${thumbnail}
    document.querySelector('input').onchange = async ({ target }) => {
      const { bytes } = await thumbnail(target.files[0])
      const picture = await createImageBitmap(new Blob([bytes]))
      document.querySelector('p').textContent = String(picture.width)
    }`)
  await writeFile(
    html,
    markup.replace(/\/\*.*?\*\//u, () => resize),
  )
  await page.goto(pathToFileURL(html).href)
  const png = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(320, 160)
    canvas.getContext('2d')?.fillRect(0, 0, 320, 160)
    return Array.from(new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()))
  })
  await page.setInputFiles('input', {
    name: 'image.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png),
  })
  await expect(page.locator('p')).toHaveText('160')
})
