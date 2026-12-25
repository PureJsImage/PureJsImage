import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import { startServer } from '../examples/ask-pdf.ts'
import { demoModel } from '../examples/demo-model.ts'
import { pdf } from '../examples/files.ts'

test('the example answers with a picture, and the tool runs in a browser', async (t) => {
  const { url, server } = await startServer(demoModel())
  t.after(() => server.close())
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(url)
  await page.getByRole('button', { name: 'Ask' }).click()
  await expect(page.locator('output')).toHaveText('Page 2 says "Measured output power 23.41 dBm".')
  const picture = page.getByRole('img')
  await expect(picture).toHaveJSProperty('naturalWidth', 952)

  await page.locator('[type=file]').setInputFiles({
    name: 'other.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf([['No result here']])),
  })
  await page.getByRole('button', { name: 'Ask' }).click()
  await expect(page.locator('output')).toContainText('"output power" is not in the stored words')

  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `import { imageTools } from '@purejsimage/ai-sdk'
        globalThis.look = (name, bytes, input) =>
          imageTools({ files: { [name]: new File([new Uint8Array(bytes)], name) } })
            .purejsimage_look.execute({ path: name, ...input }, {})`,
      resolveDir: import.meta.dirname,
    },
    platform: 'browser',
    format: 'iife',
    bundle: true,
    write: false,
    metafile: true,
  })
  for (const { imports } of Object.values(metafile.inputs))
    for (const { path } of imports) assert(!isBuiltin(path) && !path.endsWith('.wasm'), path)
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
  const result: unknown = await page.evaluate(
    `look('report.pdf', ${JSON.stringify([...pdf([['One'], ['Power 23.41 dBm']])])}, { find: '23.41' })`,
  )
  assert(result && typeof result === 'object' && 'text' in result && 'picture' in result)
  assert.match(String(result.text), /Page 2, zoom .+: "Power 23\.41 dBm"/)
})
