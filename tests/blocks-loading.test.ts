import { expect, it, vi } from 'vitest'
import { openImage } from '../src/blocks/node.ts'

const photo = 'docs-astro/public/assets/readme/hubble-galaxy.jpg'

it('tries again when the code for the results did not load', async () => {
  vi.doMock('../src/blocks/host.ts', () => {
    throw new Error('offline')
  })
  const image = openImage(photo).region({ x: 0, y: 0, width: 8, height: 4 })
  await expect(image.pixels()).rejects.toThrow()
  vi.doUnmock('../src/blocks/host.ts')
  expect(await image.pixels()).toMatchObject({ width: 8, height: 4 })
})
