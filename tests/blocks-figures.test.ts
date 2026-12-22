import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { drawing, npy, pixels, run, table, textOf } from './support/blocks-run.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

const letter = drawing(`
  .......
  .####..
  .#.....
  .###...
  .#.....
  .......`)

describe('flip', () => {
  const flip = (direction: string) => ({ flip: { direction } })
  const mark = { threshold: { above: 0 } }

  it('mirrors, and undoes itself', async () => {
    const rows = textOf(await pixels(letter.file, []))
    const across = await pixels(letter.file, [flip('horizontal')])
    expect(textOf(across)).toEqual(rows.map((row) => [...row].reverse().join('')))
    expect(textOf(await pixels(letter.file, [flip('vertical')]))).toEqual([...rows].reverse())
    const both = [flip('vertical'), flip('horizontal'), flip('vertical'), flip('horizontal')]
    expect(textOf(await pixels(letter.file, both))).toEqual(rows)
  })

  it('keeps every position in the source, so a row of the table still is a region', async () => {
    const { rows } = await table(letter.file, [mark, { objects: {} }])
    const turned = await table(letter.file, [flip('horizontal'), mark, { objects: {} }])
    expect(turned.rows).toEqual(rows)
    const { x, y, width, height } = rows[0] ?? {}
    const cut = await pixels(letter.file, [flip('horizontal'), { region: { x, y, width, height } }])
    expect(textOf(cut)).toEqual(['1111', '...1', '.111', '...1'])
  })

  it('gives the coordinates of each pixel in the new order', async () => {
    const values = npy(4, Float32Array.from([1, 2, 3, 4]))
    const { axes } = await pixels(values, [
      flip('horizontal'),
      { region: { x: 0, y: 0, width: 3, height: 1 } },
    ])
    expect(axes[0]).toMatchObject({ length: 3, coordinates: { origin: 2, step: -1 } })
  })

  it('turns the earlier images too, so an outline can be drawn on them', async () => {
    const find = [mark, { objects: {} }]
    const outline = { outline: { on: 'source', width: 1 } }
    const after = await pixels(letter.file, [flip('horizontal'), ...find, outline])
    const before = await pixels(letter.file, [...find, outline, flip('horizontal')])
    const between = await pixels(letter.file, [...find, flip('horizontal'), outline])
    expect(after.data).toEqual(before.data)
    expect(between.data).toEqual(before.data)
  })
})

describe('rotate', () => {
  const rotate = (degrees: number) => ({ rotate: { degrees } })
  const mark = { threshold: { above: 0 } }

  it('turns clockwise, and four quarter turns change nothing', async () => {
    const quarter = await pixels(letter.file, [rotate(90)])
    const rows = ['......', '.1111.', '..1.1.', '..1.1.', '....1.', '......', '......']
    expect(textOf(quarter)).toEqual(rows)
    const { data } = await pixels(letter.file, [90, 90, -90, 270, 0, 360].map(rotate))
    expect(data).toEqual((await pixels(letter.file, [])).data)
  })

  it('keeps places and shapes of objects in the source after quarter turns', async () => {
    const { rows } = await table(letter.file, [mark, { objects: {} }])
    for (const degrees of [90, 180, 270]) {
      const steps = [rotate(degrees), mark, { objects: {} }]
      const [row] = (await table(letter.file, steps)).rows
      for (const [name, value] of Object.entries(rows[0] ?? {}))
        expect(row?.[name], `${name} at ${degrees}`).toBeCloseTo(value ?? 0, 9)
    }
  })

  it('leaves empty corners after any other angle, and counts pixels of the new image', async () => {
    const ones = npy(20, new Float32Array(400).fill(7))
    const { data, width, notes } = await pixels(ones, [rotate(45)])
    expect(width).toBe(29)
    expect([data[0], data[14 * 29 + 14]]).toEqual([Number.NaN, 7])
    expect(notes.join()).toContain('Positions count pixels of the image after step 1 (rotate)')
    const cut = await pixels(ones, [rotate(45), { region: { x: 28, y: 14, width: 1, height: 1 } }])
    expect(cut.data[0]).toBe(data[14 * 29 + 28])
    const marks = await pixels(ones, [mark, rotate(45)])
    expect([marks.data[0], marks.data[14 * 29 + 14]]).toEqual([0, 1])
  })

  it('starts a decoder once although the last rows come first', async () => {
    const file = join(import.meta.dirname, '../docs-astro/public/demo-data/old-faithful.jpg')
    const { cost } = await run(file, [rotate(180)], 'pixels', { select: {}, options: { size: 97 } })
    expect(cost.decoded?.starts).toBe(1)
  })
})

describe('sharpen', () => {
  it('gives the pixels of the photo pipeline, one level apart at most', async () => {
    const file = join(import.meta.dirname, '../docs-astro/public/demo-data/old-faithful.jpg')
    const region = { x: 600, y: 500, width: 90, height: 70 }
    const library = createImageLibrary([jpegCodec])
    const photo = await library.open(file)
    const { data } = await photo.sharpen({ sigma: 1.5, amount: 2 }).crop(region).toRaw()
    const steps = [{ sharpen: { sigma: 1.5, amount: 2 } }, { region }]
    const made = await pixels(file, steps, { select: {} })
    const apart = Array.from(data, (value, i) => Math.abs(value - Number(made.data[i])))
    expect(made.data).toHaveLength(data.length)
    expect(Math.max(...apart)).toBeLessThanOrEqual(1)
  })

  it('keeps missing samples and the opacity, and lets measured values leave their range', async () => {
    const row = npy(4, Float32Array.from([0, 0, 10, Number.NaN]))
    const { data } = await pixels(row, [{ sharpen: { sigma: 0.5, amount: 1 } }])
    expect(data[1]).toBeLessThan(0)
    expect(data[2]).toBeGreaterThan(10)
    expect(data[3]).toBeNaN()
    const pixel = { data: Uint8Array.from([9, 9, 9, 80, 200, 200, 200, 7]), width: 2, height: 1 }
    const image = createImageLibrary([pngCodec]).fromRaw(pixel.data, { ...pixel, format: 'rgba8' })
    const png = await image.png().toUint8Array()
    const clear = await pixels(png, [{ sharpen: {} }], { select: {} })
    expect([clear.data[3], clear.data[7]]).toEqual([80, 7])
  })
})

describe('matchColor', () => {
  const light = npy(4, Float32Array.from([10, 20, 30, Number.NaN]))

  it('gives each rank the value of the same rank in the other image', async () => {
    const steps = [{ calculate: { formula: 'image * image' } }, { matchColor: { with: 'source' } }]
    const { data } = await pixels(light, steps)
    const [low, middle, high, gone] = Array.from(data, Number)
    expect([low, middle, high]).toEqual([10, 20, 30].map((value) => expect.closeTo(value, 2)))
    expect(gone).toBeNaN()
  })

  it('gives a far sample its exact value, and says how far the others can be off', async () => {
    const steps = [{ calculate: { formula: 'image * 2' } }, { matchColor: { with: 'source' } }]
    const far = npy(
      300,
      Float32Array.from({ length: 300 }, (_, i) => (i < 299 ? i / 10 : 1e7)),
    )
    const { data, report } = await pixels(far, steps)
    expect(data[299]).toBe(1e7)
    // All others share one bin, which is 256 wide in the other image.
    const off = /new values of 300 samples are estimates and can be off by up to (\S+)\. /u
    const bound = Number(off.exec(report)?.[1])
    expect(bound).toBeGreaterThan(29)
    expect(bound).toBeLessThan(600)
    expect((await pixels(light, steps)).report).not.toContain('estimates')
  })

  it('says what to do when one image has colors and the other one has not', async () => {
    const file = join(import.meta.dirname, 'fixtures/program-checks/page-before.png')
    const steps = [{ component: { index: 0 } }, { matchColor: { with: 'source' } }]
    await expect(pixels(file, steps, { select: {} })).rejects.toThrow(
      /measured values with 1 channel, and "with" holds colors with 3 channels. Use gray or component/u,
    )
  })
})

describe('merge', () => {
  const ramp = npy(4, Float32Array.from([0, 50, 100, Number.NaN]))
  const falling = { steps: [{ calculate: { formula: '100 - image' } }] }

  it('adds light of each color, stops at full color and adds nothing for a missing sample', async () => {
    const ranges = { red: { min: 0, max: 100 }, yellow: { min: 0, max: 50 } }
    const { data } = await pixels(ramp, [{ merge: { red: 'source', yellow: falling, ranges } }])
    const colors = [
      [255, 255, 0],
      [255, 255, 0],
      [255, 0, 0],
      [0, 0, 0],
    ]
    expect(Array.from(data, Number)).toEqual(colors.flat())
  })

  it('saves the ranges that it found, and says how much lies outside', async () => {
    const merge = { green: 'source', blue: falling, ranges: { green: { max: 50 } } }
    const { steps, report, data } = await pixels(ramp, [{ merge }])
    expect(steps).toMatchObject([
      { merge: { ranges: { green: { min: 0, max: 50 }, blue: { min: 0, max: 100 } } } },
    ])
    expect(report).toContain(
      'green shows 0 to 50 and clips 33.3%, with 25% missing. blue shows 0 to 100 and clips 0%',
    )
    expect((await pixels(ramp, steps)).data).toEqual(data)
  })

  it.each([
    [{ red: falling }, 'Give the step before it a name'],
    [{ red: 'source', ranges: { blue: { min: 1 } } }, 'which has no image in this step'],
    [{ red: 'source', ranges: { red: { min: 200 } } }, 'goes from 200 to 100'],
    [{ ranges: {} }, 'or several'],
  ])('refuses %j', async (merge, message) => {
    await expect(pixels(ramp, [{ merge }])).rejects.toThrow(message)
  })
})

describe('overlay', () => {
  // Percentiles 1 and 99 are 0 and 255, so each number is its own gray.
  const picture = npy(4, Uint8Array.from([0, 100, 255, 40]))
  const bright = { threshold: { above: 50 } }
  const over = async (steps: readonly object[], options: object) =>
    pixels(picture, [{ overlay: { with: { steps }, ...options } }])
  const grays = (...values: readonly number[]) => values.flatMap((value) => [value, value, value])

  it('draws marked pixels in a color, and leaves the others as they are', async () => {
    const { data } = await over([bright], { color: '#c80064', opacity: 0.25 })
    const [one, two] = [
      [125, 75, 100],
      [241, 191, 216],
    ]
    expect(Array.from(data, Number)).toEqual([0, 0, 0, ...one, ...two, 40, 40, 40])
  })

  it('draws values in a palette and leaves missing ones out', async () => {
    const ratio = [{ calculate: { formula: 'image / (image - 100)' } }]
    const range = { min: 0, max: 1 }
    const made = await over(ratio, { palette: 'grayscale', range, opacity: 1 })
    expect(Array.from(made.data, Number)).toEqual(grays(0, 100, 255, 0))
    expect(made.report).toContain('the palette shows 0 to 1 and clips 66.7%, with 25% missing')
    const measured = await over(ratio, { palette: 'grayscale', opacity: 1 })
    expect(measured.steps).toMatchObject([
      { overlay: { range: { min: 40 / -60, max: 255 / 155 } } },
    ])
  })

  it.each([
    [[bright], { palette: 'magma' }, '"palette" and "range" are for measured values'],
    [[], { color: '#ffffff' }, '"color" is for a mask, and "with" holds measured values'],
  ])('refuses settings that do nothing', async (steps, options, message) => {
    await expect(over(steps, options)).rejects.toThrow(message)
  })
})

describe('a second image that starts from the file, after a turn', () => {
  // Every pixel has its own value, so a wrong order cannot pass.
  const picture = npy(
    6,
    Uint8Array.from({ length: 24 }, (_, i) => 3 * i + 20),
  )
  const quarter = { rotate: { degrees: -90 } }
  const mirrored = { flip: { direction: 'horizontal' } }
  const again = { steps: [{ calculate: { formula: 'image' } }] }

  it.each([
    ['a quarter turn', [quarter]],
    ['a flip', [mirrored]],
    ['both, after a crop', [{ region: { x: 1, y: 1, width: 4, height: 2 } }, quarter, mirrored]],
  ])('lies on the same positions after %s', async (_, steps) => {
    const minus = { calculate: { formula: 'image - a', with: { a: again } } }
    const made = await pixels(picture, [...steps, minus])
    expect(Array.from(made.data, Number)).toEqual(new Array(made.width * made.height).fill(0))
    expect(made.report).toContain('turned "a" like this image')
    const matched = await pixels(picture, [{ match: { with: { steps } } }])
    const turned = await pixels(picture, steps)
    expect(Array.from(matched.data, Number)).toEqual(Array.from(turned.data, Number))
  })

  it('is measured under the turned objects', async () => {
    const mark = [{ threshold: { above: 60 } }, { objects: { measure: again } }]
    const [plain] = (await table(picture, mark)).rows
    const [turned] = (await table(picture, [quarter, ...mark])).rows
    expect(plain).toMatchObject({ area: 10, mean: 75.5 })
    expect(turned).toEqual(plain)
  })
})
