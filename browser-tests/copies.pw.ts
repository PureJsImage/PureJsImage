declare const library: typeof import('../src/browser.ts')

import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

test('reuses a byte index for selected files and removes a missing copy', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'library',
    platform: 'browser',
    write: false,
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
  const image = encodeGsf({ width: 3, height: 2, values: [0, 1, 2, 3, 4, 5] })
  const result = await page.evaluate(async (bytes) => {
    const files = ['a.gsf', 'b.gsf'].map((name) => new File([Uint8Array.from(bytes)], name))
    const first = await library.findCopies(files)
    const next = await library.findCopies(files.slice(1), { index: first.index })
    return {
      files: first.groups[0]?.files,
      step: first.links[0]?.step,
      reused: next.reused,
      groups: next.groups,
    }
  }, Array.from(image))
  expect(result).toEqual({ files: ['a.gsf', 'b.gsf'], step: 'bytes', reused: 1, groups: [] })
})
