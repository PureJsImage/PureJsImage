import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { report } from '../examples/cloudflare-dynamic-worker/sample.ts'

declare const job: typeof import('../examples/cloudflare-dynamic-worker/jobs/page.ts')

test('draws the same PNG without browser clocks, timers or Blob', async ({ page }) => {
  const { outputFiles } = await build({
    stdin: {
      contents: readFileSync('examples/cloudflare-dynamic-worker/jobs/page.ts', 'utf8'),
      loader: 'ts',
      resolveDir: process.cwd(),
    },
    tsconfigRaw: {},
    bundle: true,
    format: 'iife',
    globalName: 'job',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  const code = outputFiles[0]?.text
  expect(code).toBeTruthy()
  const draw = () =>
    page.evaluate(async (bytes) => {
      const { answer, pictures } = await job.run(Uint8Array.from(bytes))
      return { answer, png: Array.from(pictures[0] ?? []) }
    }, Array.from(report()))
  await page.addScriptTag({ content: code ?? '' })
  const expected = await draw()
  expect(expected.png.slice(0, 4)).toEqual([137, 80, 78, 71])
  await page.reload()
  await page.evaluate(() => {
    for (const name of ['Blob', 'URL', 'performance', 'MessageChannel', 'setTimeout']) {
      Object.defineProperty(globalThis, name, { value: undefined })
    }
  })
  await page.addScriptTag({ content: code ?? '' })
  expect(await draw()).toEqual(expected)
})
