import { test } from '@playwright/test'
import manifest from '../tests/fixtures/jpegxl/structured-pipeline/manifest.json' with {
  type: 'json',
}
import { checkJpegXlProfiles } from './jpegxl-fixtures.ts'

test('JPEG XL ordinary structured conversion', async ({ page }) => {
  await checkJpegXlProfiles(page, 'structured-pipeline', manifest.fixtures, false)
})
