import { writeFile } from 'node:fs/promises'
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
