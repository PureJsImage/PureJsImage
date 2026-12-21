import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<typeof import('purejsimage/scientific'), 'readScientificValue'> &
  Pick<typeof import('purejsimage/scientific/browser'), 'createScientificFileContext'> &
  Pick<typeof import('purejsimage/scientific/readers/gsf'), 'gsfReader'>

test('readScientificValue reads GSF heights from a browser File', async ({ page }) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `export { readScientificValue } from 'purejsimage/scientific'
export { createScientificFileContext } from 'purejsimage/scientific/browser'
export { gsfReader } from 'purejsimage/scientific/readers/gsf'`,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing scientific value bundle')
  const scan = await readFile('docs-astro/public/demo-data/scientific/hela/hela-z.gsf')
  await page.route('/value.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/value.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.route('/hela-z.gsf', (route) =>
    route.fulfill({ contentType: 'application/octet-stream', body: scan }),
  )
  await page.goto('/value.html')
  const result = await page.evaluate(async (url) => {
    const { readScientificValue, createScientificFileContext, gsfReader }: Consumer = await import(
      url
    )
    const response = await fetch('/hela-z.gsf')
    const file = await gsfReader.open(
      createScientificFileContext(new File([await response.blob()], 'hela-z.gsf')),
    )
    try {
      const field = await file.openDataset('surface')
      const a = await readScientificValue(field, { x: 144, y: 81 })
      const b = await readScientificValue(field, { x: 81, y: 144 })
      const outside = await readScientificValue(field, { x: 300, y: 0 }).then(
        () => 'resolved',
        (error: unknown) =>
          error instanceof Error && 'code' in error ? `${error.code}: ${error.message}` : 'other',
      )
      const reason = new Error('stop')
      const aborted = await readScientificValue(field, {
        x: 0,
        y: 0,
        signal: AbortSignal.abort(reason),
      }).then(
        () => false,
        (error: unknown) => error === reason,
      )
      return { a, b, nm: ((a - b) * 1e9).toFixed(2), outside, aborted }
    } finally {
      await file.close?.()
    }
  }, '/value.js')
  expect(result).toEqual({
    a: 1.3661323237101897e-6,
    b: 1.3583223790192278e-6,
    nm: '7.81',
    outside: 'INVALID_INPUT: Scientific value position (300, 0) is outside the 300 × 300 plane',
    aborted: true,
  })
})
