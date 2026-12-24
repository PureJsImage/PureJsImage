import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import type { TestContext } from 'node:test'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { openImage } from 'purejsimage'

/**
 * The pixels of a picture as a short text. Node.js and browsers compress a PNG in different ways, and
 * a failed `deepEqual` of long arrays can take all memory.
 */
export async function pixelHash(bytes: Uint8Array) {
  const { data } = await openImage(bytes).pixels()
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(new Uint8Array(data.buffer)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Bundle a module that exports `run(file)` for browsers and call it in Chrome. */
export async function inBrowser(
  t: TestContext,
  /** The folder of the test, so that imports come from its package. */
  resolveDir: string,
  contents: string,
  { name, bytes }: { readonly name: string; readonly bytes: Uint8Array },
): Promise<unknown> {
  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `import { openImage } from 'purejsimage'\n${contents}\nexport ${pixelHash}`,
      resolveDir,
    },
    platform: 'browser',
    format: 'iife',
    globalName: 'example',
    bundle: true,
    write: false,
    metafile: true,
    logLevel: 'error',
  })
  for (const { imports } of Object.values(metafile.inputs))
    for (const { path } of imports) assert(!isBuiltin(path) && !path.endsWith('.wasm'), path)
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  // The Web Crypto API needs a page of this computer or HTTPS.
  await page.route('http://localhost/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
  const base64 = Buffer.from(bytes).toString('base64')
  return page.evaluate(
    `fetch('data:;base64,${base64}').then((data) => data.blob()).then((blob) => example.run(new File([blob], ${JSON.stringify(name)})))`,
  )
}
