import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { samples } from '../tests/helpers/pdf-annotations.ts'

declare const pageReader: typeof import('../src/pdf-pages/index.ts')
test('draws the updated field in a Blob and finds the same word in a crop', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/pdf-pages/index.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'pageReader',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
  const result = await page.evaluate(
    async (bytes) => {
      const paper = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
      const region = { x: 10, y: 40, width: 80, height: 20 }
      const { lines } = await paper.text(1, { region })
      const { dataset, notes } = await paper.draw(1, { region })
      paper.close()
      let ink = 0
      for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        for (const c of band.data) if (c < 255) ink++
        band.release?.()
      }
      return { lines, ink, notes }
    },
    [...samples.stale],
  )
  expect(result.lines).toEqual([[['New', 2, 6, 20, 10]]])
  expect(result.ink).toBeGreaterThan(0)
  expect(result.ink).toBeLessThan(80 * 20)
  expect(result.notes.some((n) => n.kind.includes('Drew the value'))).toBe(true)
})
