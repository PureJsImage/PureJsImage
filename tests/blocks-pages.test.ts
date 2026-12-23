import { PNG } from 'pngjs'
import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { npy, plane } from './support/blocks-run.ts'

function scan(width: number, height: number, sample: (x: number, y: number) => number) {
  return openImage(
    npy(
      width,
      Uint8Array.from({ length: width * height }, (_, i) =>
        sample(i % width, Math.floor(i / width)),
      ),
    ),
    plane,
  )
}
it('clears black strips and isolated dots without erasing a thin stroke', async () => {
  const source = scan(370, 128, (x, y) =>
    x < 7 ||
    x >= 361 ||
    y < 6 ||
    y >= 124 ||
    (x === 256 && y === 58) ||
    (x === 100 && y > 45 && y < 55)
      ? 0
      : 255,
  )
  const { data, report } = await source.removeBorders().despeckle().pixels()
  expect(report).toContain('7, 6, 9, 4')
  expect(data[58 * 370 + 256]).toBe(255)
  expect(Array.from(data, Number).filter((x) => x === 0)).toHaveLength(9)
  const binary = await source.threshold({ below: 128 }).removeBorders().despeckle().pixels()
  expect(Array.from(binary.data, Number).filter((x) => x === 1)).toHaveLength(9)
})
it('levels a shadow without losing ink or turning a color patch gray', async () => {
  const width = 320,
    height = 200
  const png = new PNG({ width, height })
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const v = y === 50 ? 0 : 130 + Math.floor(x / 3)
      png.data.set(y > 100 && x > 120 && x < 220 ? [120, 36, 12, 255] : [v, v, v, 255], i)
    }
  const p = await openImage(new Uint8Array(PNG.sync.write(png)))
    .evenLight()
    .pixels()
  expect(p.data[40]).toBeGreaterThan(242)
  expect(p.data[width * 4 * 50]).toBe(0)
  expect(p.data[(150 * width + 150) * 4]).toBeGreaterThan(
    Number(p.data[(150 * width + 150) * 4 + 1]) * 2,
  )
})
it('reports a blank, a single page and a likely spread with its gutter', async () => {
  const blank = await scan(300, 200, () => 255)
    .pageFacts()
    .table()
  expect(blank.row(0).empty).toBe(1)
  expect(blank.report).toMatch(/CHECK .*faint/u)
  const lines = (x: number, y: number) => (y % 12 < 4 && x > 10 && x < 390 ? 0 : 255)
  const single = await scan(400, 240, lines).pageFacts().table()
  expect(single.row(0)).toMatchObject({ empty: 0, twoPages: 0, splitX: 0 })
  const spread = await scan(400, 240, (x, y) => (x >= 160 && x < 200 ? 255 : lines(x, y)))
    .pageFacts()
    .table()
  expect(spread.row(0)).toMatchObject({ twoPages: 1, splitX: 180 })
  expect(spread.report).toMatch(/CHECK .*columns/u)
})
