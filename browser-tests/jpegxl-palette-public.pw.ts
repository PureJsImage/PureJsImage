import { expect, test } from '@playwright/test'
import { verifyJpegXlPalettePublic } from '../tests/helpers/jpegxl-palette-public.ts'

test('small exact palette and probe cleanup agree in the browser and Node', async ({ page }) => {
  const expected = await verifyJpegXlPalettePublic()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyJpegXlPalettePublic())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
