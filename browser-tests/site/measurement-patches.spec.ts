import { expect, test } from '@playwright/test'
import { tiledGeoTiff } from '../../tests/helpers/stac-cog.ts'

const input = (bits: 8 | 16, missing = false) => ({
  name: `plane-${bits}.tif`,
  mimeType: 'image/tiff',
  buffer: Buffer.from(
    tiledGeoTiff({
      bits,
      width: 229,
      height: 225,
      tile: 64,
      epsg: 32631,
      transform: [1, 0, 0, 0, -1, 0],
      ...(missing ? { noData: 255 } : {}),
      sample(x, y) {
        if (bits === 16) return x + 256 * y
        if (missing && x === 0 && y === 0) return 255
        if (x === 228 && y === 224) return 254
        return x >= 205 && x <= 209 && y >= 207 && y <= 211 ? 251 : 0
      },
    }),
  ),
})

test('reconstruct local TIFF labels across four cores and at a clipped edge after a failed download', async ({
  page,
}) => {
  await page.route('**/patches/image76.zip', (route) => route.fulfill({ status: 503 }))
  await page.goto('/scientific/patches/')
  const control = (id: string) => page.locator(`#patch-${id}`)
  await expect(control('retry')).toBeVisible()
  await control('files').setInputFiles([input(8), input(16)])
  await expect(control('credit')).toBeHidden()
  await expect(control('position')).toHaveText('(208, 208) · Signal 53456 → 53456 · ID 251 → 251')
  await expect(control('corners')).toBeHidden()
  await expect(control('owners').locator('span')).toHaveText([
    'Core 1 · 3 px',
    'Core 2 · 2 px',
    'Core 3 · 12 px',
    'Core 4 · 8 px',
  ])
  await expect(control('area')).toHaveText('25 original pixels → 25 stitched')
  await expect(control('ids')).toHaveText('2 → 2')
  await expect(control('foreground')).toHaveText('26')
  await expect(control('changed')).toHaveText('0')
  await expect(control('uncovered')).toHaveText('0')
  await control('stitched').click()
  await control('zoom').click()
  await control('canvas').press('Shift+ArrowRight')
  await control('canvas').dispatchEvent('pointermove', {
    pointerType: 'mouse',
    movementX: 0,
    movementY: 0,
  })
  await expect(control('position')).toContainText('(216, 208)')
  for (let i = 0; i < 2; i++) await control('canvas').press('Shift+ArrowRight')
  for (let i = 0; i < 2; i++) await control('canvas').press('Shift+ArrowDown')
  await expect(control('position')).toHaveText('(228, 224) · Signal 57572 → 57572 · ID 254 → 254')
  await control('difference').click()
  await expect(control('overlays')).toBeHidden()
  await control('files').setInputFiles([input(16), input(8, true)])
  await expect(control('uncovered')).toHaveText('1')
  await expect(control('ids')).toHaveText('2 → 2')
  await expect(control('foreground')).toHaveText('26')
  await expect(control('overlays')).toBeVisible()
  await control('example').click()
  await expect(control('content')).toBeHidden()
  await expect(control('retry')).toBeVisible()
})
