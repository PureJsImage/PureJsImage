import { deepStrictEqual } from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import { describeBlocks, openImage } from '../src/blocks/node.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'
import { npy, pixels, table } from './support/blocks-run.ts'

const plain = npy(160, new Uint8Array(160 * 100).fill(72))
const map = 'tests/fixtures/levels/odd.tif'
const native = { select: { dataset: 0 } }

/** Count the longest run of pure red in any row, including across tile edges. */
function lengthOf({ width, data }: { width: number; data: ArrayLike<number | bigint> }) {
  let best = 0
  let length = 0
  for (let i = 0; i < data.length; i += 3) {
    if (i % (3 * width) === 0) length = 0
    length = data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0 ? length + 1 : 0
    best = Math.max(best, length)
  }
  return best
}

describe('figure labels', () => {
  const color = '#ff0000'
  it('counts output pixels on an uncalibrated image and saves the chosen length', async () => {
    const made = await pixels(plain, [{ scaleBar: { color } }], { options: { size: 17 } })
    expect(lengthOf(made)).toBe(20)
    expect(made.report).toContain('20 px across 20 pixels')
    expect(made.steps).toMatchObject([{ scaleBar: { length: 20 } }])
    deepStrictEqual((await pixels(plain, made.steps)).data, made.data)
  })
  it.each([
    ['m', 5000, '5 km'],
    ['m', 1000, '1 km'],
    ['m', 500, '500 m'],
    ['m', 0.000000001, '1 nm'],
    ['m', 0.0000000005, '0.5 nm'],
    ['km', 1000, '1000 km'],
    ['m', 0.005, '5 mm'],
    ['m', 0.000005, '5 µm'],
    ['mm', 0.0002, '200 nm'],
    ['nm', 1000, '1 µm'],
    ['µm', 1000, '1 mm'],
    ['km', 0.5, '500 m'],
    ['cm', 0.5, '5 mm'],
    ['cm', 1, '1 cm'],
    ['cm', 500, '500 cm'],
    ['cm', 1000, '10 m'],
    ['Å', 5, '5 Å'],
    ['Å', 10, '1 nm'],
    ['ft', 5000, '5000 ft'],
  ] as const)('labels an automatic bar in %s of length %s as %s', async (xyUnit, length, label) => {
    const data = encodeGsf({
      width: 160,
      height: 80,
      values: new Float32Array(160 * 80),
      xReal: 5 * length,
      yReal: 2 * length,
      xyUnit,
    })
    const made = await pixels(data, [{ scaleBar: { color } }], native)
    expect(made.report).toContain(`drew ${label} across 32 pixels`)
    expect(lengthOf(made)).toBe(32)
    if (label !== `${length} ${xyUnit}`)
      expect(made.steps).toMatchObject([{ scaleBar: { autoLength: length } }])
    const saved = await pixels(data, made.steps, native)
    expect(saved.report).toContain(`drew ${label} across 32 pixels`)
    deepStrictEqual(saved.data, made.data)
    const given = await pixels(data, [{ scaleBar: { color, length } }], native)
    expect(given.report).toContain(`drew ${length} ${xyUnit} across 32 pixels`)
    expect(lengthOf(given)).toBe(32)
  })
  it('uses the horizontal step after a turn or resize, including a negative step', async () => {
    const data = encodeGsf({
      width: 160,
      height: 100,
      values: new Float32Array(16000),
      xReal: 80,
      yReal: 25,
      xyUnit: 'm',
    })
    const bar = { scaleBar: { color, length: 10 } }
    for (const [steps, count] of [
      [[], 20],
      [[{ rotate: { degrees: 90 } }], 40],
      [[{ resize: { width: 80 } }], 10],
    ] as const) {
      const made = await pixels(data, [...steps, bar], native)
      expect(lengthOf(made)).toBe(count)
      expect(made.report).toContain('10 m across')
    }
  })
  it('keeps the projected length unit when rows and columns swap', async () => {
    const file = tiledGeoTiff({
      width: 160,
      height: 96,
      tile: 16,
      bits: 8,
      epsg: 32610,
      transform: [10, 0, 500000, 0, -5, 4000000],
      sample: () => 0,
    })
    const made = await pixels(
      file,
      [{ rotate: { degrees: -90 } }, { scaleBar: { color, length: 80 } }],
      native,
    )
    expect(lengthOf(made)).toBe(16)
    expect(made.report).toContain('80 m across 16 pixels')
  })
  it('uses the map step of the selected level, including the last partial pixel', async () => {
    for (const level of [0, 1]) {
      const made = await pixels(map, [{ scaleBar: { color, length: 1500 } }], {
        select: { dataset: 0, level },
      })
      expect(lengthOf(made)).toBe(Math.round(1500 / ((30 * 241) / made.width)))
      expect(made.report).toContain('1500 m across')
    }
  })
  it('draws all corners with the same strokes at different tile sizes', async () => {
    const steps = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((position) => ({
      text: { text: 'Aµ', position, color, size: 12 },
    }))
    const made = await pixels(plain, steps, { options: { size: 13 } })
    deepStrictEqual((await pixels(plain, steps)).data, made.data)
    for (const y of [0, 50])
      for (const x of [0, 80]) {
        const part = await pixels(plain, [...steps, { region: { x, y, width: 80, height: 50 } }])
        expect(lengthOf(part)).toBeGreaterThan(0)
      }
  })
  it('refuses a clipped label, an unknown letter and an invisible bar', async () => {
    await expect(pixels(plain, [{ text: { text: 'Too long', size: 50 } }])).rejects.toThrow(
      /does not fit/,
    )
    await expect(pixels(plain, [{ text: { text: 'A☃B' } }])).rejects.toThrow(/Cannot draw/)
    await expect(pixels(plain, [{ scaleBar: { length: 20, autoLength: 10 } }])).rejects.toThrow(
      /only one/,
    )
    for (const length of [0.1, 200])
      await expect(pixels(plain, [{ scaleBar: { length } }])).rejects.toThrow(/length/)
  })
})

describe('montage', () => {
  it('centers mixed sizes, leaves gaps and fills the last empty cell', async () => {
    const file = npy(3, Uint8Array.of(1, 2, 3, 4, 5, 6))
    const images = [
      'source',
      { steps: [{ region: { x: 1, y: 0, width: 1, height: 2 } }] },
      'source',
    ]
    const made = await pixels(file, [
      { montage: { images, gap: 1, columns: 2, background: '#070809' } },
    ])
    const row = (...numbers: number[]) => numbers.flatMap((n) => (n < 0 ? [7, 8, 9] : [n, n, n]))
    expect([made.width, made.height]).toEqual([7, 5])
    expect(Array.from(made.data, Number)).toEqual([
      // Each panel uses its own black and white levels.
      ...row(0, 51, 102, -1, -1, 0, -1),
      ...row(153, 204, 255, -1, -1, 255, -1),
      ...row(-1, -1, -1, -1, -1, -1, -1),
      ...row(0, 51, 102, -1, -1, -1, -1),
      ...row(153, 204, 255, -1, -1, -1, -1),
    ])
  })
  it('uses a stored level for an opened image and keeps programs at their level', async () => {
    const images = ['source', { steps: [{ flip: { direction: 'horizontal' } }] }]
    const made = await pixels(map, [{ montage: { images, size: 60, gap: 0 } }], native)
    expect(made.report).toContain('picture 1 at level 2')
    expect(made.report).not.toContain('picture 2 at level')
    expect(made.width).toBe(120)
  })
  it('saves numbers within a nested panel and draws labels below the image', async () => {
    const images = ['source', { steps: [{ scaleBar: {} }] }]
    const made = await pixels(plain, [{ montage: { images, labels: ['A', 'B'], gap: 4 } }])
    expect(made.steps).toMatchObject([
      { montage: { images: ['source', { steps: [{ scaleBar: { length: 20 } }] }] } },
    ])
    expect(made.report).toContain('In "picture 2" of step 1 (montage)')
    expect(made.width).toBe(324)
    expect(made.height).toBeGreaterThan(100)
    deepStrictEqual((await pixels(plain, made.steps)).data, made.data)
  })
  it('requires the previous image, a list and one label per image', async () => {
    await expect(
      pixels(plain, [{ blur: { sigma: 1 } }, { montage: { images: ['source'] } }]),
    ).rejects.toThrow(/before montage/)
    await expect(pixels(plain, [{ montage: { images: 'source' } }])).rejects.toThrow(/list/)
    await expect(
      pixels(plain, [{ montage: { images: ['source'], labels: ['A', 'B'] } }]),
    ).rejects.toThrow(/one label/)
  })
})

it('preserves the table through all five blocks', async () => {
  const steps = [{ statistics: {} }]
  const before = await table(plain, steps)
  const made = await table(plain, [
    ...steps,
    { merge: { green: 'source' } },
    { overlay: { with: { steps: [{ threshold: { above: 70 } }] } } },
    { text: { text: 'A' } },
    { scaleBar: {}, name: 'bar' },
    { montage: { images: ['bar', 'source'] } },
  ])
  expect(made.rows).toEqual(before.rows)
})

it('draws the northern row first in color pictures', async () => {
  const file = tiledGeoTiff({
    width: 48,
    height: 48,
    tile: 16,
    bits: 8,
    epsg: 32610,
    transform: [10, 0, 500000, 0, 10, 4000000],
    sample: (_, y) => y * 4,
  })
  for (const step of [
    { merge: { red: 'source' } },
    { overlay: { with: { steps: [{ threshold: { above: 255 } }] } } },
    { montage: { images: ['source'] } },
    { text: { text: 'A' } },
    { scaleBar: {} },
  ]) {
    const { data } = await pixels(file, [step], native)
    expect(Number(data[0])).toBeGreaterThan(Number(data[47 * 48 * 3]))
  }
})

it('describes every figure parameter and runs the examples', async () => {
  const file = await openImage(plain)
  const names = ['merge', 'overlay', 'montage', 'text', 'scaleBar']
  const blocks = describeBlocks().filter((b) => names.includes(b.name))
  expect(blocks).toHaveLength(5)
  for (const block of blocks) {
    for (const field of Object.values(block.parameters.properties))
      expect(field.description).toBeTruthy()
    expect((await pixels(plain, block.example)).components).toHaveLength(3)
  }
  const mask = file.threshold({ above: 40 })
  for (const figure of [
    file.merge({ red: 'source', green: mask }),
    file.overlay({ with: mask, color: '#ff8000' }),
    file.montage({ images: ['source', mask], labels: ['Signal', 'Mask'] }),
    file.text({ text: 'A' }),
    file.scaleBar(),
  ]) {
    expect((await figure.file({ format: 'png' })).bytes.length).toBeGreaterThan(0)
  }
})
