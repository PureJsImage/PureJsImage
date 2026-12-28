import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import expected from '../tests/fixtures/tess-asteroid/expected.json' with { type: 'json' }

type Reader = typeof import('../benchmark/astronomy/tess-asteroid-read.ts')

// The same real TESS rows as in tests/fits-tess-asteroid.test.ts. Astropy made the expected values.
test('reads rows of a TESS file with the values and sky positions of Astropy', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['benchmark/astronomy/tess-asteroid-read.ts'],
    tsconfigRaw: {}, // Resolve the built package without source aliases.
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing TESS reader bundle')
  await page.route('/tess-asteroid.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body }),
  )
  await page.route('/tess-asteroid.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><input type="file" multiple>',
    }),
  )
  await page.goto('/tess-asteroid.html')
  const pieces = Object.values(expected.pieces)
  await page
    .locator('input')
    .setInputFiles(
      Object.keys(expected.pieces).map((name) => `tests/fixtures/tess-asteroid/${name}.fits.gz`),
    )

  const results = await page.evaluate(async (pieces) => {
    const url = '/tess-asteroid.js'
    const { comparePositions, readTessRows }: Reader = await import(url)
    const files = Array.from(document.querySelector('input')?.files ?? [])
    return Promise.all(
      pieces.map(async (piece, index) => {
        const file = files[index]
        if (!file) throw new Error('Missing file')
        const samples: Record<string, Uint8Array<ArrayBuffer>[]> = {}
        const rows = await readTessRows(file, (field, bytes) => {
          samples[field] ??= []
          samples[field].push(bytes.slice())
        })
        const fields: Record<string, string> = {}
        for (const [field, parts] of Object.entries(samples)) {
          const bytes = await new Blob(parts).arrayBuffer()
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
          fields[field] = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
        }
        return { fields, ...comparePositions(rows, piece) }
      }),
    )
  }, pieces)
  expect(results.map((result) => result.fields)).toEqual(pieces.map((piece) => piece.fields))
  expect(Math.max(...results.map((result) => result.maxPixels))).toBeLessThan(1e-4)
  expect(results.map((result) => result.otherCorners)).toEqual([0, 0, 0])
})
