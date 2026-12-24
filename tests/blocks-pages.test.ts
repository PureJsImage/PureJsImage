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
  const pixel = (150 * width + 150) * 4
  expect(Array.from(p.data.slice(pixel, pixel + 4), Number)).toEqual([120, 36, 12, 255])
  const byChannel = await openImage(new Uint8Array(PNG.sync.write(png)))
    .threshold({ below: 'local', component: 0 })
    .pixels()
  expect(byChannel.data[width * 50]).toBe(1)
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
  const binding = await scan(400, 240, (x, y) =>
    x >= 198 && x < 202 ? 0 : x >= 170 && x < 230 ? 255 : lines(x, y),
  )
    .pageFacts()
    .table()
  expect(binding.row(0)).toMatchObject({ twoPages: 1, splitX: 200 })
})

it('finds known line angles and turns the ink back to horizontal', async () => {
  const width = 360,
    height = 300
  for (const degrees of [-15, -8.6, -0.7, 0, 3.35, 14.9, 15]) {
    const a = (degrees * Math.PI) / 180
    const p = await scan(width, height, (x, y) => {
      const u = (x - 180) * Math.cos(a) + (y - 150) * Math.sin(a) + 180
      const v = (y - 150) * Math.cos(a) - (x - 180) * Math.sin(a) + 150
      return u > 48 && u < 310 && u % 11 < 7 && v > 40 && v < 260 && v % 20 < 6 ? 20 : 245
    })
      .straighten()
      .pixels()
    const angle = Number(/Lines at ([-.0-9]+)/u.exec(p.report)?.[1])
    expect(Math.abs(degrees - angle), p.report).toBeLessThan(0.2)
    expect(p.report).toContain('Confidence')
    let ink = 0
    for (let x = 60; x < 300; x++) if (Number(p.data[143 * width + x]) < 120) ink++
    expect(ink).toBeGreaterThan(110)
  }
})
it('keeps a featureless page and says what to do next', async () => {
  const p = await scan(120, 120, (x) => x + 100)
    .straighten()
    .rectify()
    .pixels()
  expect(p.report).toMatch(/CHECK .*lines/u)
  expect(p.report).toMatch(/CHECK .*corners/u)
  expect(p.data).toEqual(Uint8Array.from({ length: 14400 }, (_, i) => 100 + (i % 120)))
})

it('rectifies a trapezoid from the edges or from four points', async () => {
  const width = 400,
    height = 320
  const corners = [
    { x: 80, y: 40 },
    { x: 320, y: 40 },
    { x: 360, y: 280 },
    { x: 40, y: 280 },
  ]
  const sheet = () =>
    scan(width, height, (x, y) => {
      if (y < 40 || y >= 280 || Math.abs(x + 0.5 - 200) > 120 + (y + 0.5 - 40) / 6) return 24
      // A stripe at one quarter of the width should come out vertical.
      return Math.abs(x + 0.5 - (140 - (y + 0.5 - 40) / 12)) < 4 ? 0 : 230
    })
  for (const options of [{}, { corners }]) {
    const p = await sheet().rectify(options).pixels()
    expect(p.report).toContain('Corners clockwise')
    for (const y of [12, 128, 275, 310]) {
      expect(p.data[y * width + 100]).toBeLessThan(40)
      expect(p.data[y * width + 390]).toBeGreaterThan(210)
    }
  }
  // The rectangle center maps to the intersection of the two diagonals.
  const ramp = await scan(400, 320, (_, y) => Math.floor(y / 2))
    .rectify({ corners })
    .pixels()
  expect(ramp.data[160 * 400 + 200]).toBe(71)
  await expect(
    sheet()
      .rectify({ corners: [...corners].reverse() })
      .pixels(),
  ).rejects.toThrow('clockwise')
})

it('does not turn a photo with a strong top edge and scattered detail', async () => {
  const p = await scan(320, 240, (x, y) =>
    x < 30 || x > 290 || y < 30 || y > 210 ? 255 : 90 + ((x * 13 + y * x * 31) % 100),
  )
    .straighten()
    .pixels()
  expect(p.report).toContain('Page unchanged')
})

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
