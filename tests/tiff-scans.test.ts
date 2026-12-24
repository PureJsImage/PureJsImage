import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { convert } from '../src/index.ts'

it('explains a short strip and identifies a selected PSD layer', async () => {
  const colors = await readFile('tests/fixtures/program-checks/colors.tif')
  await expect(convert(colors.subarray(0, 900), { format: 'png' })).rejects.toMatchObject({
    code: 'TRUNCATED_INPUT',
    message: expect.stringMatching(/cut off.*whole file/),
  })
  const psd = 'tests/fixtures/psd/layer-name-emoji.psd'
  expect((await convert(psd, { format: 'png', dataset: 2 })).report).toContain(
    'layer 0 "👽" ("dataset" 2)',
  )
  await expect(convert(psd, { format: 'png' })).rejects.toThrow(/layer 0 "👽"/)
})
