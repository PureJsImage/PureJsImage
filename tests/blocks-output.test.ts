import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { npyFile, npyPlane, pixelsOf } from './helpers/engine-job.ts'

const wide = 40
const high = 30
const colors = Uint8Array.from(
  { length: wide * high * 3 },
  (_, i) => (i * 37 + Math.floor(i / 7) * 11) % 251,
)
const colorPng = () =>
  sharp(colors, { raw: { width: wide, height: high, channels: 3 } })
    .png()
    .toBuffer()

describe('component', () => {
  it('keeps one value of each pixel without changing it', async () => {
    const png = await colorPng()
    for (const index of [0, 2]) {
      const { data, components } = await pixelsOf(png, [{ component: { index } }])
      expect(data).toEqual(colors.filter((_, i) => i % 3 === index))
      expect(components.map(({ id }) => id)).toEqual([['red', 'green', 'blue'][index]])
    }
    await expect(pixelsOf(png, [{ component: { index: 3 } }])).rejects.toThrow(
      /Step 1 \(component\).*no component 3\. Choose one of: 0 \(red\), 1 \(green\), 2 \(blue\)/u,
    )
  })

  it('leaves an image with one value as it is, and names the block for other words', async () => {
    const file = npyFile(2, BigInt64Array.of(2n ** 60n + 1n, -5n))
    const { data } = await pixelsOf(file, [{ component: { index: 0 } }], npyPlane)
    expect(data).toEqual(BigInt64Array.of(2n ** 60n + 1n, -5n))
    await expect(pixelsOf(file, [{ band: { index: 0 } }], npyPlane)).rejects.toThrow(
      /There is no block "band"\. Use "component"/u,
    )
  })
})
