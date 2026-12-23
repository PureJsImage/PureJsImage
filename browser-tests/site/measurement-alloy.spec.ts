import { expect, test } from '@playwright/test'
import { examplePair } from '../../examples/registered-measurements/sample.ts'

test('switching from the alloy crop to a local pair replaces detector positions and energy limits', async ({
  page,
}) => {
  await page.goto('/scientific/edax/')
  const control = (key: string) => page.locator(`#alloy-${key}`)
  const secondWindow = page.getByRole('button', { name: '4.35–4.65 keV' })
  await expect(control('sum-A')).toHaveText('3,828 counts')
  await expect(control('sum-B')).toHaveText('1,291 counts')
  await secondWindow.click()
  await expect(control('sum-A')).toHaveText('149 counts')
  await expect(control('sum-B')).toHaveText('828 counts')
  await expect(control('total')).toHaveText('27,051 counts')

  const { spd, spc } = examplePair()
  await control('files').setInputFiles([
    { name: 'map.spd', mimeType: 'application/octet-stream', buffer: Buffer.from(spd) },
    { name: 'map.spc', mimeType: 'application/octet-stream', buffer: Buffer.from(spc) },
  ])
  await expect(control('total')).toHaveText('3,630 counts')
  await expect(control('credit')).toBeHidden()
  await expect(secondWindow).toBeHidden()
  await expect(control('bounds')).toHaveText('X 0–4 · Y 0–3')
  await expect(control('inclusion')).toHaveText('Bins [0, 2) · [1, 2) keV')
  await control('reset').click()
  await expect(control('credit')).toBeVisible()
  await expect(control('total')).toHaveText('162,327 counts')
  await expect(control('bounds')).toHaveText('X 184–247 · Y 64–127')
  expect(await page.pageErrors()).toEqual([])
})
