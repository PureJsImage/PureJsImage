import { describe, expect, it } from 'vitest'
import { openImage, run } from '../src/blocks/index.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { files, fixture, pixels, png, table } from './helpers/second-image.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

type Picture = Awaited<ReturnType<typeof pixels>>

/** The color of one pixel of a picture, in words. */
function colorAt({ data, width }: Picture, x: number, y: number) {
  const [r = 0, g = 0, b = 0] = [0, 1, 2].map((c) => Number(data[(y * width + x) * 3 + c]))
  if (r === g && g === b) return 'gray'
  if (r > g + 20 && g > b + 60) return 'yellow'
  return r > b ? 'red' : 'blue'
}

const stored = (samples: readonly number[], width: number, format: 'gray8' | 'rgb8' | 'rgba8') => {
  const height = 1
  const raw = { width, height, format }
  return createImageLibrary([pngCodec]).fromRaw(Uint8Array.from(samples), raw).png().toBuffer({})
}
const withFile = (more = {}) => ({ compare: { with: { open: { file: 'b', ...more } } } })

describe('compare', () => {
  it('counts a pixel that only one image has, without a number for it', async () => {
    const data = await fixture('holes.tif')
    const high = { mask: { with: { steps: [{ threshold: { above: 450.03 } }] } } }
    const present = async (steps: readonly unknown[]) =>
      (await table({ data, steps: [...steps, { statistics: {} }] })).rows[0]?.finiteCount ?? 0
    const share = 1 - (await present([high])) / (await present([]))
    const { rows } = await table({ data, steps: [high, { compare: { with: 'source' } }] })
    expect(rows[0]).toMatchObject({ mean: 0, largest: 0 })
    expect(rows[0]?.different).toBeCloseTo(share, 12)
    const { rows: same } = await table({ data, steps: [{ compare: { with: 'source' } }] })
    expect(same).toMatchObject([{ different: 0, mean: 0, largest: 0, similarity: 1 }])
  })

  it('shows the other image, this one and the difference', async () => {
    const data = await fixture('page-after.png')
    const inputs = files({ b: await fixture('page-before.png') })
    const large = await pixels({ data, inputs, steps: [withFile()] })
    // Three images of 96 x 72 with 8 white pixels between them.
    expect([large.width, large.height, large.sampleType]).toEqual([304, 72, 'uint8'])
    // The pixel at 12, 10 in both images, and in the one that changed the samples are inverted.
    const [before, after] = [12, 104 + 12].map((x) => {
      const from = (10 * large.width + x) * 3
      return [...large.data.slice(from, from + 3)].map(Number)
    })
    const own = await pixels({ data, steps: [{ region: { x: 12, y: 10, width: 1, height: 1 } }] })
    expect(after).toEqual([...own.data])
    expect(before).toEqual(after?.map((sample) => 255 - sample))
    const at = [
      [12, 10],
      [90, 5],
      [5, 60],
    ] as const
    expect(at.map(([x, y]) => colorAt(large, 208 + x, y))).toEqual(['red', 'red', 'gray'])
    // One changed pixel stays visible in a smaller picture. Here the images are below each other.
    const { compare } = withFile()
    const small = await pixels({ data, inputs, steps: [{ compare: { ...compare, size: 100 } }] })
    expect([small.width, small.height]).toEqual([32, 88])
    expect(colorAt(small, 30, 64 + 1)).toBe('red')
    expect(small.notes.join()).toContain('at 1/3 of their size. The numbers count every pixel.')
  })

  it('shows lower values in blue, higher ones in red and lost pixels in yellow', async () => {
    const data = await fixture('holes.tif')
    const steps = [{ blur: { sigma: 3 } }, { compare: { with: 'source' } }]
    const picture = await pixels({ data, steps })
    const image = await pixels({ data, steps: [{ calculate: { formula: 'image' } }] })
    const smooth = await pixels({ data, steps: [{ blur: { sigma: 3 } }] })
    const wrong = [...image.data.keys()].filter((i) => {
      const apart = Number(smooth.data[i]) - Number(image.data[i])
      const color = colorAt(
        picture,
        2 * (image.width + 8) + (i % image.width),
        Math.floor(i / image.width),
      )
      return apart > 1 ? color !== 'red' : apart < -1 ? color !== 'blue' : false
    })
    expect(wrong).toEqual([])
    const high = { mask: { with: { steps: [{ threshold: { above: 450.03 } }] } } }
    const cut = await pixels({ data, steps: [high, { compare: { with: 'source' } }] })
    const low = [...image.data].findIndex((value) => Number(value) < 450)
    expect(colorAt(cut, 2 * 248 + (low % 240), Math.floor(low / 240))).toBe('yellow')
  })

  it('draws a map that starts in the south with its northern row on top', async () => {
    /** Rows of 48 equal samples. The first row is the southern one. */
    const map = (rows: readonly number[]) =>
      tiledGeoTiff({
        ...{ width: 48, height: rows.length, tile: 16, bits: 8, epsg: 32610 },
        transform: [10, 0, 500000, 0, 10, 4000000],
        sample: (_, y) => rows[y] ?? 0,
      })
    const inputs = files({ b: map([10, 20, 30]) })
    const steps = [{ compare: { with: { open: { file: 'b' } }, size: 64 } }]
    const data = await png({ data: map([10, 20, 90]), inputs, steps })
    const picture = await pixels({ data, steps: [] })
    // The images are below each other, because three beside each other would be smaller.
    expect([picture.width, picture.height]).toEqual([48, 25])
    const red = [0, 1, 2, 11, 12, 13].map((y) => Number(picture.data[y * 48 * 3]))
    expect(red.slice(0, 3)).toEqual([...red.slice(0, 3)].sort((a, b) => b - a))
    expect(red.slice(4)).toEqual(red.slice(1, 3))
    expect(red[3]).toBeGreaterThan(red[0] ?? 0)
    expect([22, 23, 24].map((y) => colorAt(picture, 0, y))).toEqual(['red', 'gray', 'gray'])
  })

  it('compares transparency, and one gray value with every color', async () => {
    const opaque = await stored([10, 20, 30, 40, 50, 60], 2, 'rgb8')
    const half = await stored([10, 20, 30, 255, 40, 50, 60, 100], 2, 'rgba8')
    const run = async (data: Uint8Array, b: Uint8Array) =>
      (await table({ data, inputs: files({ b }), steps: [withFile()] })).rows
    const wanted = [
      { different: 0.5, mean: 155 / 8, largest: 155 },
      { x: 1, y: 0, width: 1, height: 1, different: 1, mean: 155 / 4, largest: 155 },
    ]
    expect(await run(half, opaque)).toMatchObject(wanted)
    expect(await run(opaque, half)).toMatchObject(wanted)
    const gray = await stored([20, 50], 2, 'gray8')
    expect(await run(opaque, gray)).toMatchObject([{ different: 1, mean: 40 / 6, largest: 10 }, {}])
  })

  it('refuses numbered objects against other images', async () => {
    const data = await fixture('cells.tif')
    const inputs = files({ b: data })
    const labels = { kind: 'labels' } as const
    await expect(
      pixels({ data, open: labels, inputs, steps: [withFile({ kind: 'values' })] }),
    ).rejects.toThrow('One image holds numbered objects and the other one measured values.')
    const { rows, columns } = await table({ data, open: labels, inputs, steps: [withFile(labels)] })
    expect(columns.map(({ name }) => name).slice(4)).toEqual([
      'objects',
      'matched',
      'missed',
      'extra',
      'f1',
    ])
    expect(rows).toMatchObject([{ objects: 5, matched: 5, missed: 0, extra: 0, f1: 1 }])
  })

  it('says in the report what it found', async () => {
    const image = async (name: string, open = {}) =>
      openImage(new File([await fixture(name)], name), open)
    const before = await image('page-before.png')
    const pages = (await image('page-after.png')).compare({ with: before })
    const { report } = await pages.table()
    expect(report).toContain(
      '1 compare with input2: 10.4% of the pixels differ, mean 13.8, largest 241, similarity 0.786653',
    )
    const drawn = await image('cells.tif', { kind: 'labels' })
    const large = drawn.objects().keep({ area: { min: 120 } })
    const objects = (await image('cells.tif')).threshold({ above: 0 }).objects()
    const { report: matches } = await objects.compare({ with: large }).table()
    expect(matches).toContain(
      '3 compare with input2 (kind labels) after objects, keep: matched 4, missed 0, extra 1, F1 0.888889',
    )
  })

  it('shows the whole images next to a picture of another size in look()', async () => {
    const data = await fixture('page-after.png')
    const steps = [{ gray: {} }, { compare: { with: 'source', size: 64 } }]
    const chain = run(new File([data], 'page.png'), { version: 1, steps })
    const { panels, bytes } = await chain.look({ panelSize: 96 })
    expect(panels.map(({ area }) => [area.width, area.height])).toEqual([
      [96, 72],
      [96, 72],
      [20, 61],
    ])
    // The panel shows the same as a panel without a comparison after it.
    const alone = await run(new File([data], 'page.png'), {
      version: 1,
      steps: steps.slice(0, 1),
    }).look({ panelSize: 96 })
    const part = async (png: Uint8Array, area: (typeof panels)[number]['area'] | undefined) =>
      (await pixels({ data: png, steps: [{ region: { ...area } }] })).data
    expect(await part(bytes, panels[1]?.area)).toEqual(
      await part(alone.bytes, alone.panels[1]?.area),
    )
  })
})
