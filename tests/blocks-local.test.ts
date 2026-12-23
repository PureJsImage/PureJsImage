import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { npy, plane } from './support/blocks-run.ts'

it('matches scikit-image threshold_sauvola across tiles and reflected edges', async () => {
  // Count and sum of one-based pixel numbers from threshold_sauvola(a, window_size=31, k=.2).
  for (const [width, height, count, sum] of [
    [517, 333, 78616, 6767780930],
    [4, 9, 18, 333],
    [17, 1, 8, 63],
    [1, 1, 0, 0],
  ] as const) {
    const values = Uint8Array.from(
      { length: width * height },
      (_, i) => i * 47 + Math.floor(i / 5) * 13 + 7,
    )
    for (const samples of [values, Uint16Array.from(values, (x) => 257 * x)]) {
      const { data } = await openImage(npy(width, samples), plane)
        .threshold({ below: 'local' })
        .pixels()
      let n = 0,
        total = 0
      for (let i = 0; i < data.length; i++)
        if (data[i]) {
          n++
          total += i + 1
        }
      expect([n, total]).toEqual([count, sum])
    }
  }
})
it('rejects a global lower bound with local threshold', async () => {
  await expect(
    openImage(npy(2, new Uint8Array(4)), plane)
      .threshold({ below: 'local', above: 2 })
      .pixels(),
  ).rejects.toThrow('alone')
})
