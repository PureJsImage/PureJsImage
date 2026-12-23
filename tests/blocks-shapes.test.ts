import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { drawing, npy, pixels, plane, table, textOf } from './support/blocks-run.ts'

const problem = (...steps: readonly unknown[]) => {
  try {
    checkProgram(steps)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return ''
}

describe('threshold', () => {
  const row = (values: readonly number[]) => npy(values.length, Float32Array.from(values))
  const marked = async (values: readonly number[], threshold: object) => {
    const { data, steps } = await pixels(row(values), [{ threshold }])
    return { marks: Array.from(data, Number).join(''), used: steps[0]?.threshold }
  }

  it('marks what lies between two numbers, without the numbers', async () => {
    const values = [1, 2, 3, 4, 5, Number.NaN]
    expect((await marked(values, { above: 1, below: 5 })).marks).toBe('011100')
    await expect(marked(values, { above: 5, below: 1 })).rejects.toThrow(/no value lies between/u)
    // The rule and the number can go together. The median is 3.
    const { marks, used } = await marked(values, { above: { deviations: 0 }, below: 5 })
    expect([marks, used]).toEqual(['000100', { above: 3, below: 5 }])
  })

  it('counts noise deviations from the median, on both sides', async () => {
    // scipy.stats.median_abs_deviation(values, scale='normal') is 1.482602218505602.
    const values = [7, 8, 9, 10, 11, 12, 13, 90, -70]
    const { used } = await marked(values, { above: { deviations: 3 } })
    const level = 10 + 3 * 2 * 1.482602218505602
    expect(used).toEqual({ above: expect.closeTo(level, 3) })
    const below = await marked(values, { below: { deviations: 3 } })
    expect(below.marks).toBe('000000001')
    // Most samples are equal, so the median distance is zero. The mean distance is 20.
    const flat = [0, 0, 0, 0, 100]
    const { used: found } = await marked(flat, { above: { deviations: 2 } })
    expect(found).toEqual({ above: expect.closeTo(2 * 20 * Math.sqrt(Math.PI / 2), 3) })
    // Nothing is present.
    expect((await marked([Number.NaN], { above: { deviations: 2 } })).marks).toBe('0')
  })

  it('finds the noise although one sample is a million times larger', async () => {
    const values = Array.from({ length: 1000 }, (_, i) => Math.sin(i * i) * 1e-3)
    const deviations = 2.5
    const { used } = await marked([...values, 5000], { above: { deviations } })
    const sorted = [...values, 5000].sort((a, b) => a - b)
    const median = sorted[500] ?? 0
    const spread = sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b)[500] ?? 0
    const level = median + deviations * 1.482602218505602 * spread
    expect(used).toEqual({ above: expect.closeTo(level, 4) })
  })

  it('explains its rules when a program asks for auto', () => {
    const text = problem({ threshold: { above: 'auto' } })
    expect(text).toMatch(/no rule suits every image/u)
    expect(
      text.split('\n').filter((line) => /^('otsu'|'li'|'triangle'|\{ deviations)/u.test(line)),
    ).toHaveLength(4)
    expect(problem({ threshold: { above: 'mean' } })).toContain(
      "a number, 'otsu', 'li', 'triangle' or { deviations: 3 }",
    )
    expect(problem({ threshold: { above: { deviations: -1 } } })).toContain('{ deviations: 3 }')
  })
})

/** Whole numbers that jump about and are the same on every run. */
const noise = (length: number, limit: number) => {
  let state = 1
  return Array.from({ length }, () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) % limit
  })
}

describe('median', () => {
  const across = 20
  const down = 15
  const byHand = (values: ArrayLike<number>, radius: number) =>
    Array.from({ length: values.length }, (_, at) => {
      const x = at % across
      const y = Math.floor(at / across)
      if (Number.isNaN(values[at])) return Number.NaN
      const near: number[] = []
      for (let j = Math.max(0, y - radius); j <= Math.min(down - 1, y + radius); j++)
        for (let i = Math.max(0, x - radius); i <= Math.min(across - 1, x + radius); i++) {
          const value = values[j * across + i] ?? 0
          if (!Number.isNaN(value)) near.push(value)
        }
      near.sort((a, b) => a - b)
      const half = near.length >> 1
      return near.length % 2 ? (near[half] ?? 0) : ((near[half - 1] ?? 0) + (near[half] ?? 0)) / 2
    })
  const size = across * down
  const cut = (values: Float32Array | Float64Array) =>
    values.map((value, i) => (i % 7 === 3 || i % across > 16 ? Number.NaN : value))
  const inputs = {
    'few values': Uint8Array.from(noise(size, 200)),
    '12 bits': Uint16Array.from(noise(size, 4000)),
    '16 bits': Uint16Array.from(noise(size, 65536)),
    'below zero': Float32Array.from(noise(size, 9999), (value) => (value - 5000) / 7),
    holes: cut(Float32Array.from(noise(size, 9999), (value) => value / 3)),
    // These numbers are equal as float32.
    'last digits': cut(Float64Array.from(noise(size, 9999), (value) => value * 1e-12 - 1)),
  }
  it.each(Object.entries(inputs))('is right for %s at every radius', async (_name, values) => {
    for (const radius of [1, 7]) {
      const steps = [{ median: { radius } }]
      const expected = byHand(values, radius)
      const { data } = await pixels(npy(across, values), steps)
      expect(data).toEqual(
        values instanceof Float64Array ? Float64Array.from(expected) : Float32Array.from(expected),
      )
      const tiles = await pixels(npy(across, values), steps, { options: { size: 11 } })
      expect(tiles.data).toEqual(data)
    }
  })
})

const marks = [{ threshold: { above: 0 } }]

describe('morphology', () => {
  const change = async (text: string, operation: string, radius: number, size?: number) => {
    const steps = [...marks, { morphology: { operation, radius } }]
    return textOf(await pixels(drawing(text).file, steps, { options: size ? { size } : {} }))
  }
  it('grows with a disc and shrinks the other way round', async () => {
    const dot = '....... ....... ....... ...#... ....... ....... .......'
    const grown = ['.......', '...1...', '..111..', '.11111.', '..111..', '...1...', '.......']
    expect(await change(dot, 'dilate', 2)).toEqual(grown)
    expect(await change(dot, 'dilate', 2, 3)).toEqual(grown)
    const square = '....... .#####. .#####. .#####. .#####. .#####. .......'
    expect(await change(square, 'erode', 2)).toEqual([
      '.......',
      '.......',
      '.......',
      '...1...',
      '.......',
      '.......',
      '.......',
    ])
  })

  it('does not wear an object away at the edge of the image', async () => {
    expect(await change('##.. ##.. ....', 'erode', 1)).toEqual(['1...', '....', '....'])
    expect(await change('#### #### ####', 'erode', 5)).toEqual(['1111', '1111', '1111'])
    // A gap at the edge closes, because nothing outside is background.
    expect(await change('#.# #.# ###', 'close', 1)).toEqual(['111', '111', '111'])
    expect(await change('.... .### .... ....', 'open', 1)).toEqual(['....', '....', '....', '....'])
  })

  it('counts a missing sample neither as marked nor as background', async () => {
    const rows = '.....?? .###??. .####.. .#?##.. .####.. .......'.split(' ')
    const known = { '#': 1, '.': 0 } as const
    const samples = Float32Array.from(rows.join(''), (letter) =>
      letter === '#' || letter === '.' ? known[letter] : Number.NaN,
    )
    const change = async (operation: string) =>
      textOf(
        await pixels(npy(7, samples), [{ morphology: { operation, radius: 1 } }], {
          select: { ...plane, kind: 'mask' },
        }),
      )
    // From SciPy, with missing samples set to 1 before it erodes and to 0 before it dilates.
    expect(await change('erode')).toEqual([
      '.......',
      '.......',
      '..11...',
      '...1...',
      '.......',
      '.......',
    ])
    expect(await change('dilate')).toEqual([
      '.111...',
      '1111...',
      '111111.',
      '11.111.',
      '111111.',
      '.1111..',
    ])
    expect(await change('open')).toEqual([
      '.......',
      '..11...',
      '.1111..',
      '...11..',
      '...1...',
      '.......',
    ])
    expect(await change('close')).toEqual([
      '..1....',
      '.111...',
      '11111..',
      '11.11..',
      '.1111..',
      '..11...',
    ])
  })
})

describe('subtractBackground', () => {
  const width = 90
  const height = 70
  const plane = (x: number, y: number) => 3 + 0.5 * x - 0.25 * y
  const image = (value: (x: number, y: number) => number) =>
    npy(
      width,
      Float64Array.from({ length: width * height }, (_, i) =>
        value(i % width, Math.floor(i / width)),
      ),
    )
  const largest = (data: ArrayLike<number | bigint>) =>
    Array.from(data, (value) => Math.abs(Number(value))).reduce((a, b) => Math.max(a, b || 0), 0)

  it('takes a tilt away and leaves missing samples missing', async () => {
    const holes = image((x, y) => (x > 60 && y < 30 ? Number.NaN : plane(x, y)))
    for (const surface of [1, 2, 3]) {
      const steps = [{ subtractBackground: { surface } }]
      const { data } = await pixels(holes, steps)
      expect(largest(data)).toBeLessThan(1e-9)
      expect(data[61]).toBeNaN()
      expect((await pixels(holes, steps, { options: { size: 17 } })).data).toEqual(data)
    }
    const bent = image((x, y) => x * y * 0.01)
    const steps = (surface: number) => [{ subtractBackground: { surface } }]
    expect(largest((await pixels(bent, steps(1))).data)).toBeGreaterThan(5)
    expect(largest((await pixels(bent, steps(2))).data)).toBeLessThan(1e-9)
    // Nothing is present, or all of it lies in one row.
    expect(
      (
        await pixels(
          image(() => Number.NaN),
          steps(2),
        )
      ).data[5],
    ).toBeNaN()
    const row = await pixels(
      image((x, y) => (y === 9 ? x : Number.NaN)),
      steps(2),
    )
    expect(largest(row.data)).toBeLessThan(1e-9)
  })

  it('follows light that changes from place to place', async () => {
    // One bright object covers a fifth of its cell. A quarter of the image is missing.
    const light = (x: number, y: number) => 100 + 20 * Math.sin(x / 40) + 10 * Math.cos(y / 30)
    const object = (x: number, y: number) => x > 40 && x < 50 && y > 40 && y < 50
    const file = image((x, y) =>
      x < 45 && y < 35 ? Number.NaN : light(x, y) + (object(x, y) ? 500 : 0),
    )
    const steps = [{ subtractBackground: { size: 20 } }]
    const { data } = await pixels(file, steps)
    const at = (x: number, y: number) => Number(data[y * width + x])
    expect(at(45, 45)).toBeGreaterThan(490)
    expect(Math.abs(at(70, 20))).toBeLessThan(3)
    expect(at(10, 10)).toBeNaN()
    expect((await pixels(file, steps, { options: { size: 23 } })).data).toEqual(data)
    const both = [{ subtractBackground: { surface: 1, percentile: 10 } }]
    await expect(pixels(file, both)).rejects.toThrow(/belongs to "size"/u)
  })
})

it('fills holes that no way over the sides of pixels leads out of', async () => {
  const fill = async (text: string, values: object, size?: number) =>
    textOf(
      await pixels(drawing(text).file, [...marks, { fillHoles: values }], {
        options: size ? { size } : {},
      }),
    )
  // A ring with a gap at a corner is closed. A gap at a side is open. The edge is never a hole.
  const text = `
    .####...###
    ##..#...#.#
    #..#..#.###
    ###..##....
    ..#..#.####
    #.#..#.#..#
    ..#..####.#`
  const filled = [
    '.1111...111',
    '11111...111',
    '1111..1.111',
    '111..11....',
    '..1..111111',
    '1.1..111..1',
    '..1..1111.1',
  ]
  expect(await fill(text, {})).toEqual(filled)
  expect(await fill(text, {}, 4)).toEqual(filled)
  expect((await fill(text, { maxArea: 3.9 }))[1]).toBe('11..1...111')
  expect(await fill('### ### ###', {})).toEqual(['111', '111', '111'])
  expect(await fill('... ... ...', {})).toEqual(['...', '...', '...'])
})

/** A mask of filled circles. */
const discs = (
  width: number,
  height: number,
  list: readonly (readonly [number, number, number])[],
) =>
  npy(
    width,
    Uint8Array.from({ length: width * height }, (_, i) =>
      list.some(([x, y, r]) => ((i % width) - x) ** 2 + (Math.floor(i / width) - y) ** 2 <= r * r)
        ? 1
        : 0,
    ),
  )

describe('split', () => {
  const chain = [...marks, { split: {} }, { objects: {} }]
  it('separates round objects that touch, and leaves the others whole', async () => {
    // Two pairs that touch, one of them cut off by the edge, one single disc and one bar.
    const file = discs(80, 60, [
      [12, 12, 9],
      [27, 14, 8],
      [60, 0, 10],
      [77, 0, 9],
      [20, 45, 7],
    ])
    const { rows } = await table(file, chain)
    expect(rows.map(({ label, centroidX }) => [label, Math.round(Number(centroidX))])).toEqual([
      [1, 60],
      [2, 75],
      [3, 12],
      [4, 28],
      [5, 21],
    ])
    const whole = await table(file, [...marks, { objects: {} }])
    expect(whole.rows).toHaveLength(3)
    const area = (list: readonly Readonly<Record<string, unknown>>[]) =>
      list.reduce((sum, row) => sum + Number(row.area), 0)
    expect(area(rows)).toBe(area(whole.rows))
    const once = await pixels(file, chain.slice(0, 2))
    expect((await pixels(file, chain.slice(0, 2), { options: { size: 13 } })).data).toEqual(
      once.data,
    )
    // A depth that no part has leaves the objects whole.
    expect(
      (await table(file, [...marks, { split: { depth: 8 } }, { objects: {} }])).rows,
    ).toHaveLength(3)
    // Parts are not joined again, and each is split on its own.
    expect((await table(file, [...marks, { split: {} }, ...chain.slice(1)])).rows).toHaveLength(5)
  })

  it('has an answer for an image without background or without objects', async () => {
    expect((await table(npy(30, new Uint8Array(600).fill(1)), chain)).rows).toHaveLength(1)
    expect((await table(npy(30, new Uint8Array(600)), chain)).rows).toHaveLength(0)
  })

  it('says what is wrong when one object is too large to split', async () => {
    const side = 700
    const marked = Uint8Array.from({ length: side * side }, (_, i) => (i % 9 ? 1 : 0))
    marked.fill(1, 0, side)
    const select = { ...plane, limits: { maxWorkingBytes: 11 * 2 ** 20 } }
    const steps = chain.slice(0, 2)
    await expect(pixels(npy(side, marked), steps, { select })).rejects.toThrow(
      /covers 700 by 700 pixels.*probably the background/u,
    )
  })
})

describe('keep', () => {
  // Object 2 touches 3 only at a side, so the numbers decide which is which.
  const file = npy(
    8,
    Uint16Array.from([
      ...[1, 0, 0, 0, 0, 0, 0, 0],
      ...[0, 0, 7, 7, 9, 9, 9, 0],
      ...[0, 0, 7, 7, 9, 9, 9, 0],
      ...[0, 0, 0, 0, 0, 0, 0, 0],
      ...[0, 5, 5, 5, 5, 0, 0, 0],
      ...[0, 0, 0, 0, 0, 0, 0, 4],
    ]),
  )
  const select = { ...plane, kind: 'labels' } as const
  const kept = async (values: object) => {
    const steps = [{ objects: {} }, { keep: values }]
    const { rows } = await table(file, steps, { select })
    const picture = await pixels(file, steps, { select })
    const numbers = [...new Set(Array.from(picture.data, Number))].filter(Boolean).sort()
    expect(rows.map(({ label }) => label)).toEqual(numbers)
    return numbers
  }
  it('keeps the objects that fit, with their numbers', async () => {
    expect(await kept({ area: { min: 4 } })).toEqual([5, 7, 9])
    expect(await kept({ area: { min: 4, max: 4 } })).toEqual([5, 7])
    expect(await kept({ area: { max: 4 }, height: { min: 2 } })).toEqual([7])
    expect(await kept({ touchingEdge: true })).toEqual([1, 4])
    expect(await kept({ touchingEdge: false, width: { min: 3 } })).toEqual([5, 9])
    expect(await kept({ area: { min: 100 } })).toEqual([])
    // A row of pixels has a short axis of zero, so it has no aspect ratio and fits no limit.
    expect(await kept({ aspectRatio: { min: 0 } })).toEqual([7, 9])
  })

  it('works after split, twice, and before outline', async () => {
    const steps = [
      ...marks,
      { split: {} },
      { objects: {} },
      { keep: { touchingEdge: false } },
      { keep: { area: { min: 100 } } },
    ]
    const image = discs(60, 40, [
      [2, 20, 9],
      [30, 15, 8],
      [43, 18, 8],
      [20, 33, 3],
    ])
    const { rows } = await table(image, steps)
    expect(rows.map(({ label }) => label)).toEqual([1, 2])
    const drawn = await pixels(image, [...steps, { outline: {} }])
    expect(drawn.sampleType).toBe('uint8')
  })

  it('says what is wrong with its limits', async () => {
    const steps = (values: object) => [...marks, { objects: {} }, { keep: values }]
    expect(problem(...steps({}))).toContain('Set "area" or "touchingEdge", or a column')
    expect(problem(...steps({ area: 5 }))).toContain('{ "min": 40, "max": 80 }')
    expect(problem(...steps({ area: { min: 5, max: 2 } }))).toContain('Invalid "area"')
    expect(problem(...steps({ roundness: { smallest: 2 } }))).toContain('Invalid "roundness"')
    expect(problem(...marks, { keep: { area: { min: 5 } } })).toMatch(
      /needs numbered objects.*Use objects first/u,
    )
    await expect(table(file, steps({ roundness: { min: 0.5 } }))).rejects.toThrow(
      /no column "roundness"\. Columns: label, x/u,
    )
    // split numbers the parts again, so the table of the objects before it no longer fits.
    const late = [...marks, { objects: {} }, { split: {} }, { keep: { area: { min: 5 } } }]
    await expect(table(file, late)).rejects.toThrow(/Put objects just before keep/u)
    const early = [{ keep: { area: { min: 5 } } }]
    await expect(table(file, early, { select })).rejects.toThrow(/Put objects just before keep/u)
  })
})

describe('outline', () => {
  it('draws in any color and covers the inside with some of it', async () => {
    const object = drawing('...... .####. .####. .####. ...... ......').file
    const { data } = await pixels(object, [...marks, { outline: { color: '#FF8000', fill: 0.5 } }])
    const at = (x: number, y: number) =>
      [0, 1, 2].map((channel) => Number(data[3 * (6 * y + x) + channel]))
    expect(at(0, 0)).toEqual([0, 0, 0])
    expect(at(1, 1)).toEqual([255, 128, 0])
    // The picture is white here, because it is shown from 0 to 1.
    expect(at(2, 2)).toEqual([255, 192, 128])
    const plain = await pixels(object, [...marks, { outline: {} }])
    expect([42, 43, 44].map((i) => plain.data[i])).toEqual([255, 255, 255])
    expect(problem(...marks, { outline: { color: 'red' } })).toContain('a color such as "#ff8800"')
  })
})

it('counts touching nuclei in uneven light with the program of the guide', async () => {
  const guide = readFileSync(
    join(import.meta.dirname, '../docs/architecture/count-nuclei.md'),
    'utf8',
  )
  const steps: unknown = JSON.parse(/```json\n(.*?)```/su.exec(guide)?.[1] ?? '')
  if (!Array.isArray(steps)) throw Error('The guide has no program')
  const nuclei = [
    [60, 60, 14],
    [84, 64, 13],
    [180, 50, 12],
    [450, 200, 15],
    [70, 220, 13],
  ] as const
  const [width, height] = [600, 260]
  const light = Uint16Array.from({ length: width * height }, (_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)]
    const inside = nuclei.some(([cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r)
    const speck = x > 149 && x < 154 && y > 149 && y < 154
    // Noise of 0 to 36, and light that rises by 150 from side to side.
    return 200 + x / 4 + ((i * 7919) % 37) + (inside || speck ? 400 : 0)
  })
  const { rows } = await table(npy(width, light), steps)
  const found = rows.map((row) => [row.centroidX, row.centroidY].map(Number))
  expect(found).toHaveLength(nuclei.length)
  for (const [x, y] of nuclei)
    expect(found.some(([a = 0, b = 0]) => Math.hypot(a - x, b - y) < 2.5)).toBe(true)
})
