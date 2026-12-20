import { test } from '@playwright/test'
import manifest from '../tests/fixtures/jpegxl/float-color/manifest.json' with { type: 'json' }
import { checkJpegXlProfiles } from './jpegxl-fixtures.ts'

test('JPEG XL float SDR conversion', async ({ page }) => {
  await checkJpegXlProfiles(page, 'float-color', manifest.fixtures, false)
})
