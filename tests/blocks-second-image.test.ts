import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { type OpenOptions, openImage } from '../src/blocks/index.ts'
import { connect as mask } from '../src/blocks/mask/kernel.ts'
import { nestedProgram } from '../src/blocks/nested.ts'
import { checkOpen, checkOther } from '../src/blocks/other.ts'
import { connect as project } from '../src/blocks/project/kernel.ts'
import { shared } from '../src/blocks/shared/align.ts'
import { pixelPlace } from '../src/blocks/shared/place.ts'
import type { Markers } from '../src/blocks/shared/window.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { type Opening, openingOf, withSources } from '../src/blocks/sources.ts'
import type { Context, Layout, Step } from '../src/blocks/step.ts'
import { Engine } from '../src/engine/engine.ts'
import type { ImageKind, Samples, SampleType } from '../src/engine/types.ts'
import { nodeFormats } from '../src/inspect/node-formats.ts'
import type { ScientificAxisDescriptor } from '../src/scientific/dataset.ts'
import { file, files, fixture, opening, pixels, png, table } from './helpers/second-image.ts'
import { smallTiff } from './helpers/small-tiff.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

const axis = (id: string, length: number): ScientificAxisDescriptor => ({
  id,
  length,
  kind: 'space',
  coordinates: { type: 'index' },
})

/** Three pixels that no file holds. */
const area = { x: 0, y: 0, width: 3, height: 1 }
const threePixels = (
  data: Samples,
  kind: ImageKind,
  type: SampleType,
  missing: Markers,
  key: string = kind,
): Step => {
  const layout: Layout = {
    ...{ x: 0, y: 0, scaleX: 1, scaleY: 1, factorX: 1, factorY: 1 },
    axes: [axis('x', 3), axis('y', 1)],
  }
  return {
    image: {
      ...{ key, name: key, width: 3, height: 1, channels: 1, kind, type },
      ...{ place: pixelPlace(1, 3, 1), keep: false, inputs: [], values: [], needs: (part) => part },
      compute: (part) => ({ ...part, channels: 1, stride: 3, data }),
    },
    layout,
    components: [{ id: 'value', kind: 'scalar', missing }],
    automatic: [],
    notes: [],
  }
}

describe('calculate', () => {
  it('reads one file once, whatever the number of images from it', async () => {
    const data = await fixture('colors.tif')
    const alone = await pixels({ data, steps: [{ calculate: { formula: 'image + 1' } }] })
    const twice = await pixels({
      data,
      steps: [{ calculate: { formula: 'image - g', with: { g: { steps: [{ gray: {} }] } } } }],
    })
    expect(twice.cost.runs[0]?.work.stored).toEqual(alone.cost.runs[0]?.work.stored)
    expect(twice.sampleType).toBe('float64')
    expect(twice.components.map(({ id }) => id)).toEqual(['red', 'green', 'blue'])
    // One value per pixel fits any number of colors, on both sides.
    const steps = [{ gray: {} }, { calculate: { formula: 'c - image', with: { c: 'source' } } }]
    expect((await pixels({ data, steps })).data).toEqual(twice.data)
  })

  it('says what is wrong with a formula before it reads pixels', async () => {
    const data = await fixture('holes.tif')
    const run = (formula: string, others = {}) =>
      pixels({ data, steps: [{ calculate: { formula, with: others } }] })
    await expect(run('image - before')).rejects.toThrow(
      'The formula uses "before", which is not the name of an image. Names here: image.',
    )
    await expect(run('log10(image)')).rejects.toThrow('There is no function "log10". Use abs,')
    await expect(run('image + 1', { b: 'source' })).rejects.toThrow('does not use "b"')
    await expect(run('min(image, min)', { min: 'source' })).rejects.toThrow('"min" is a function')
    await expect(run('image +')).rejects.toThrow('Step 1 (calculate) failed.')
    expect(() =>
      checkProgram([{ calculate: { formula: 'image', with: { image: 'source' } } }]),
    ).toThrow('A formula cannot use the name "image"')
    expect(() => checkProgram([{ calculate: { formula: 'a', with: { a: 'cells' } } }])).toThrow(
      'There is no earlier image named "cells". Available images: source.',
    )
  })

  it('names the step of the second image that failed', async () => {
    const data = await fixture('colors.tif')
    const late = { steps: [{ gray: {} }, { statistics: { component: 4 } }] }
    await expect(
      pixels({ data, steps: [{ calculate: { formula: 'image - b', with: { b: late } } }] }),
    ).rejects.toMatchObject({
      step: 1,
      block: 'calculate',
      message: expect.stringContaining(
        'In "b": Step 2 (statistics) failed. There is no component 4',
      ),
    })
  })

  it('fails only when it needs a file that is not there or cannot be opened', async () => {
    const data = await fixture('before.tif')
    const steps = [
      { calculate: { formula: 'image - b', with: { b: { open: { file: 'after' } } } } },
    ]
    await expect(pixels({ data, steps })).rejects.toThrow(
      'Step 1 (calculate) failed. In "b": Reading the input failed. There is no input named "after".',
    )
    // A file that ends early is refused by its own reader. No other reader has to be loaded.
    const inputs = files({ after: data.subarray(0, 100) })
    await expect(pixels({ data, inputs, steps })).rejects.toThrow(
      'Step 1 (calculate) failed. In "b"',
    )
    expect((await pixels({ data, inputs, steps: [] })).width).toBe(141)
  })

  it('keeps infinite results', async () => {
    const data = smallTiff({
      width: 2,
      height: 1,
      bytesPerSample: 1,
      samples: new Uint8Array([3, 200]),
    })
    const { data: values } = await pixels({
      data,
      steps: [{ calculate: { formula: 'image * image / 1e-300 / 1e-300' } }],
    })
    // Infinite numbers count as missing in later steps. The result itself keeps them.
    expect([...values]).toEqual([Infinity, Infinity])
  })
})

describe('mask', () => {
  it('keeps whole numbers that float64 cannot hold when the file has a marker', async () => {
    const values = threePixels(BigInt64Array.of(2n ** 60n + 1n, 7n, 9n), 'values', 'int64', [-1n])
    const marks = threePixels(Uint8Array.of(1, 0, 1), 'mask', 'uint8', [])
    const others = new Map([['with', marks]])
    const { image } = mask(values, {}, { step: 1, block: 'mask', images: new Map(), others })
    const tiles = [values, marks].map(({ image }) => image.compute(area, [], []))
    const { data } = await image.compute(area, await Promise.all(tiles), [])
    expect([image.type, ...data]).toEqual(['int64', 2n ** 60n + 1n, -1n, 9n])
  })

  it('saves a level that was found inside the program of the second image', async () => {
    const colors = await pixels({
      data: await fixture('colors.tif'),
      steps: [{ mask: { with: { steps: [{ threshold: { above: 'otsu' } }] } } }],
    })
    expect(colors.sampleType).toBe('float32')
    expect(colors.steps).toEqual([
      { mask: { with: { steps: [{ threshold: { above: expect.any(Number) } }] } } },
    ])
  })

  it('gives 0 outside in a mask and in numbered objects', async () => {
    const data = await fixture('holes.tif')
    const open = { region: { x: 60, y: 40, width: 80, height: 60 } }
    const high = { threshold: { above: 440 } }
    const low = { threshold: { below: 470 } }
    const both = await pixels({ data, open, steps: [high, { mask: { with: { steps: [low] } } }] })
    const a = await pixels({ data, open, steps: [high] })
    const b = await pixels({ data, open, steps: [low] })
    expect(both.sampleType).toBe('uint8')
    expect([...both.data]).toEqual([...a.data].map((marked, i) => (marked && b.data[i] ? 1 : 0)))
    expect(new Set([...a.data, ...b.data])).toEqual(new Set([0, 1]))
    const numbered = await pixels({
      data,
      open,
      steps: [high, { objects: {} }, { mask: { with: { steps: [low] } } }],
    })
    expect([...numbered.data].map(Boolean)).toEqual([...both.data].map(Boolean))
  })

  it('refuses an image that marks nothing', async () => {
    const data = await fixture('holes.tif')
    await expect(pixels({ data, steps: [{ mask: { with: 'source' } }] })).rejects.toThrow(
      '"with" needs a mask or numbered objects, and that image holds measured values. Use threshold first.',
    )
    expect(() => checkProgram([{ mask: { with: { steps: [{ blur: { sigma: 1 } }] } } }])).toThrow(
      '"with" needs a mask or numbered objects, and that image holds measured values',
    )
  })
})

describe('match', () => {
  const inputs = async () =>
    files({ before: await fixture('before.tif'), point: await fixture('point.tif') })
  const onto = (open = {}) => ({ match: { with: { open: { file: 'before', ...open } } } })

  it('takes the direction of the rows from the other image', async () => {
    /** The same three rows, stored from north to south or from south to north. */
    const map = (step: 10 | -10) =>
      tiledGeoTiff({
        ...{ width: 16, height: 3, tile: 16, bits: 8, epsg: 32610 },
        transform: [10, 0, 500000, 0, step, step > 0 ? 4000000 : 4000030],
        sample: (_, y) => 10 * (step > 0 ? y : 2 - y),
      })
    const steps = [{ match: { with: { open: { file: 'other' } } } }]
    for (const step of [10, -10] as const) {
      const job = { data: map(step), inputs: files({ other: map(step > 0 ? -10 : 10) }), steps }
      const made = await pixels(job)
      const rows = [0, 1, 2].map((y) => Number(made.data[y * 16]))
      expect(rows).toEqual(step > 0 ? [20, 10, 0] : [0, 10, 20])
      // A picture always has the northern row on top.
      const picture = await pixels({ data: await png(job), steps: [] })
      expect([0, 1, 2].map((y) => Number(picture.data[y * 16]))).toEqual([255, 128, 0])
    }
  })

  it('leaves another file without a position as somebody turned it', async () => {
    const other = { open: { file: 'other' }, steps: [{ rotate: { degrees: 90 } }] }
    const square = (...samples: readonly number[]) =>
      smallTiff({ width: 2, height: 2, bytesPerSample: 1, samples: Uint8Array.from(samples) })
    const made = await pixels({
      data: square(1, 2, 3, 4),
      inputs: files({ other: square(10, 20, 30, 40) }),
      steps: [{ calculate: { formula: 'a', with: { a: other } } }],
    })
    expect(Array.from(made.data, Number)).toEqual([30, 10, 40, 20])
  })

  it('reads only the grid of the other image, and keeps positions in the file', async () => {
    const data = await fixture('after.tif')
    const steps = [onto({ level: 1 })]
    const made = await pixels({ data, inputs: await inputs(), steps })
    expect([made.width, made.height, made.sampleType]).toEqual([71, 56, 'float32'])
    // `before` starts 10 pixels to the left of `after` and 12 pixels above it.
    expect(made.region).toEqual({ x: -10, y: -12, width: 141, height: 111 })
    expect(made.cost.runs[0]?.work.stored).toEqual(
      (await pixels({ data, inputs: await inputs(), steps: [] })).cost.runs[0]?.work.stored,
    )
    // A region after the step counts the same pixels of `after`.
    const region = { x: 51, y: 21, width: 40, height: 30 }
    const part = await pixels({ data, inputs: await inputs(), steps: [...steps, { region }] })
    expect([part.width, part.height]).toEqual([21, 16])
    expect(part.data[0]).toBe(made.data[16 * 71 + 30])
    expect(part.data[0]).toBeGreaterThan(0)
  })

  it('names both pixel sizes when two dates do not fit, and gives the step that helps', async () => {
    // Their widths are 151 and 141, so their smaller copies have pixels of 59.61 and 59.58 m.
    const change = {
      calculate: {
        formula: 'image - b',
        with: { b: { open: { file: 'before', level: 1 }, steps: [{ blur: { sigma: 60 } }] } },
      },
    }
    const job = { data: await fixture('after.tif'), inputs: await inputs(), open: { level: 1 } }
    const message = await pixels({ ...job, steps: [change] }).then(
      () => 'it worked',
      (error: Error) => error.message,
    )
    expect(message).toContain('different sizes: 59.60526 x 59.5082 and 59.57746 x 59.46429.')
    const added: unknown = JSON.parse(/\{.*\}/u.exec(message)?.[0] ?? '')
    expect(added).toMatchObject({ match: { with: change.calculate.with.b } })
    const made = await pixels({ ...job, steps: [added, change] })
    expect([made.width, made.height]).toEqual([71, 56])
  })

  it('makes the second image of a step fit', async () => {
    const data = await fixture('before.tif')
    const after = {
      open: { file: 'after' },
      steps: [{ match: { with: { open: { file: 'source', level: 1 } } } }],
    }
    const program = (value: unknown) => [
      { calculate: { formula: 'image - a', with: { a: value } } },
    ]
    const all = files({ after: await fixture('after.tif') })
    await expect(
      pixels({
        data,
        inputs: all,
        open: { level: 1 },
        steps: program({ open: { file: 'after' } }),
      }),
    ).rejects.toThrow(
      'The pixels of the two images have different sizes: 59.57746 x 59.46429 and 30 x 30. Add a match step before this one.',
    )
    const made = await pixels({ data, inputs: all, open: { level: 1 }, steps: program(after) })
    expect([made.width, made.height]).toEqual([71, 56])
  })

  /** A picture without a position, as large as before.tif. */
  const plain = () =>
    smallTiff({
      width: 141,
      height: 111,
      bytesPerSample: 1,
      samples: Uint8Array.from({ length: 141 * 111 }, (_, i) => (i % 141 > 70 ? 7 : 0)),
    })

  it('joins an image without a position by pixel position, and says so', async () => {
    const data = await fixture('before.tif')
    const plate = plain()
    const said =
      'Step 1 (mask) joined this image and "with" by pixel position, because only one of the two images has a position (EPSG 32610) and both are '
    const region = { x: 60, y: 5, width: 30, height: 20 }
    for (const open of [{}, { region }] satisfies OpenOptions[]) {
      const image = openImage(data, open)
      const flat = openImage(plate, { ...open, kind: 'labels' })
      const masked = await image.mask({ with: flat }).pixels()
      expect(masked.report).toContain(`${said}${open.region ? '30 x 20' : '141 x 111'}.`)
      const matched = await image.mask({ with: flat.match({ with: image }) }).pixels()
      expect(matched.report).not.toContain('by pixel position')
      expect(masked.data).toEqual(matched.data)
      // Either of them may be the one with the position.
      const objects = flat.objects({ measure: image })
      expect(await objects.table()).toMatchObject({ rowCount: 1 })
    }
    const pair = (open: OpenOptions, other: OpenOptions) =>
      openImage(data, open)
        .mask({ with: openImage(plate, { ...other, kind: 'labels' }) })
        .pixels()
    await expect(pair({ region }, { region: { ...region, x: 0 } })).rejects.toThrow(
      'and they hold different parts or levels of their files',
    )
    await expect(pair({ region }, {})).rejects.toThrow('sizes differ: 30 x 20 and 141 x 111.')
  })

  it('takes the position of a picture of the same size, and refuses what cannot fit', async () => {
    const data = plain()
    const others = await inputs()
    const with_ = { before: { open: { file: 'before' } } }
    const minus = { calculate: { formula: 'image - before', with: with_ } }
    const made = await pixels({ data, inputs: others, steps: [onto(), minus] })
    expect([made.width, made.height]).toEqual([141, 111])
    await expect(pixels({ data, inputs: others, steps: [onto({ level: 1 })] })).rejects.toThrow(
      'Only one of the two images has a position, and their sizes differ: 141 x 111 and 71 x 56.',
    )
    const scene = await fixture('after.tif')
    const far = [{ match: { with: { open: { file: 'point' } } } }]
    await expect(pixels({ data: scene, inputs: others, steps: far })).rejects.toThrow(
      'The two images use different coordinate systems or units: EPSG 32610 and EPSG 4326.',
    )
  })

  it('draws an outline only on the pixels that the objects count', async () => {
    const data = await fixture('after.tif')
    const steps = [onto({ level: 1 }), { threshold: { above: 9000 } }, { objects: {} }]
    const run = (more: readonly unknown[]) =>
      inputs().then((inputs) => pixels({ data, inputs, steps: more }))
    await expect(run([...steps, { outline: { on: 'source' } }])).rejects.toThrow(
      'has another size than the objects',
    )
    const [first, ...rest] = steps
    const drawn = await run([{ ...first, name: 'small' }, ...rest, { outline: { on: 'small' } }])
    expect([drawn.width, drawn.height]).toEqual([71, 56])
  })
})

describe('project', () => {
  /** Three planes of three pixels. The second pixel is missing in one, the third in all. */
  const run = async (method: string, type: 'int16' | 'int64' | 'float32') => {
    const marker = -32768
    const list = [
      [-5, marker, marker],
      [-7, -2, marker],
      [-6, -3, marker],
    ]
    const make = (values: readonly number[]) =>
      type === 'int64'
        ? BigInt64Array.from(values.map(BigInt))
        : type === 'int16'
          ? Int16Array.from(values)
          : Float32Array.from(values, (value) => (value === marker ? Number.NaN : value))
    const missing = type === 'int64' ? [BigInt(marker)] : type === 'int16' ? [marker] : []
    let reading = () => {}
    const steps = list.map((values, i) => {
      const step = threePixels(make(values), 'values', type, missing, `plane ${i}`)
      const { compute } = step.image
      const watched: typeof compute = (...given) => {
        if (i === 1) reading()
        return compute(...given)
      }
      return { ...step, image: { ...step.image, compute: watched } }
    })
    const [first] = steps
    if (!first) throw Error('There is no plane')
    const context = { step: 1, block: 'project', images: new Map() }
    const input = { ...first, planes: { axes: ['z'], steps } }
    const { image, components, notes } = await project(input, { method }, context)
    const engine = new Engine(2 ** 20, { size: 256 })
    const answer = () => engine.run([{ values: image.values }])[0]
    // A second result starts at the second plane. It shares the sums and must not add a plane twice.
    let second: Promise<unknown> | undefined
    reading = () => {
      second ??= answer()
    }
    const view = engine.view(image)
    await answer()
    await second
    const { data } = await view.read(area)
    view.close()
    const [marked] = components[0]?.missing ?? []
    const samples = [...data].map((sample) =>
      sample === marked || Number.isNaN(Number(sample)) ? null : Number(sample),
    )
    return { type: image.type, samples, notes }
  }

  it('leaves out missing samples, and keeps the type of a maximum and a minimum', async () => {
    expect(await run('maximum', 'int16')).toMatchObject({ type: 'int16', samples: [-5, -2, null] })
    expect(await run('minimum', 'int16')).toMatchObject({ type: 'int16', samples: [-7, -3, null] })
    expect(await run('mean', 'int16')).toMatchObject({ type: 'float64', samples: [-6, -2.5, null] })
    expect(await run('maximum', 'float32')).toMatchObject({ samples: [-5, -2, null] })
    const wide = await run('minimum', 'int64')
    expect(wide).toMatchObject({ type: 'float64', samples: [-7, -3, null] })
    expect(wide.notes[0]).toContain('calculates in float64')
  })

  it('reads every plane once, and says how to open them', async () => {
    const data = await fixture('stack.tif')
    const open = { at: { z: 'all', channel: 1 } } as const
    const steps = [{ project: { method: 'maximum' } }]
    const { cost, sampleType } = await pixels({ data, open, steps })
    const [run] = cost.runs
    expect([sampleType, run?.work.stored]).toEqual(['uint16', run?.plan.work.stored])
    expect(Object.values(run?.work.stored ?? {})).toEqual(Array(5).fill({ tiles: 4, starts: 0 }))
    const flat = { at: { z: 0, channel: 1 } }
    await expect(pixels({ data, open: flat, steps })).rejects.toThrow(
      'Open the file with "at": { "z": "all" }',
    )
    await expect(pixels({ data, open, steps: [{ blur: { sigma: 1 } }] })).rejects.toThrow('"z"')
    await expect(
      pixels({ data, open, steps: [{ project: { method: 'mean', axis: 'time' } }] }),
    ).rejects.toThrow('The file was opened with every position along "z", not "time".')
  })
})

describe('objects with measure', () => {
  it('gives no number for an object without samples', async () => {
    const data = await fixture('holes.tif')
    const low = { mask: { with: { steps: [{ threshold: { below: 452 } }] } } }
    const steps = [{ threshold: { above: 450.03 } }, { objects: { measure: { steps: [low] } } }]
    const { rows, columns } = await table({ data, steps })
    expect(columns.slice(-3).map(({ name }) => name)).toEqual(['mean', 'minimum', 'maximum'])
    const empty = rows.filter(({ mean }) => Number.isNaN(mean))
    expect(empty.length).toBeGreaterThan(0)
    expect(empty.length).toBeLessThan(rows.length)
    expect(empty.every((row) => Number.isNaN(row.minimum) && Number.isNaN(row.maximum))).toBe(true)
    for (const { mean = 0, minimum = 0, maximum = 0 } of rows)
      if (!Number.isNaN(mean))
        expect(450 < minimum && minimum <= mean && mean <= maximum).toBe(true)
  })

  it('measures colors as gray and says so', async () => {
    const data = await fixture('page-after.png')
    const steps = [{ gray: {} }, { threshold: { above: 200 } }, { objects: { measure: 'source' } }]
    const { report, rows } = await table({ data, steps })
    expect(report).toContain('CHECK Step 3 (objects) measured the colors of "measure" as gray.')
    expect(rows.every(({ minimum = 0 }) => minimum > 200)).toBe(true)
  })
})

const context: Context = { step: 1, block: 'mask', images: new Map() }

/** The first steps of some images that one program opens. */
function opened(images: readonly Opening[]): Promise<Step[]> {
  const [main, ...others] = images
  if (!main) throw Error('Open an image')
  const inputs = new Map(others.map(({ file }, i) => [`file${i}`, file]))
  const steps = others.map(
    ({ select: { signal: _s, limits: _l, companions: _c, ...open } }, i) => ({
      block: 'mask',
      definition: checkProgram([{ gray: {} }])[0]?.definition ?? never(),
      values: {},
      others: [
        { id: 'with', path: ['with'], image: { open: { file: `file${i}`, ...open }, steps: [] } },
      ],
    }),
  )
  return withSources(
    main,
    [{ steps, inputs }],
    async () => nodeFormats,
    async (sources) =>
      images.map((image, i) =>
        sources.start(
          i ? openingOf(main, { file: `file${i - 1}`, ...open(image) }, inputs) : main,
          1,
        ),
      ),
  )
}
const never = (): never => {
  throw Error('There is no block')
}
const open = ({ select: { signal: _s, limits: _l, companions: _c, ...rest } }: Opening) => rest

const sizes = ([a, b]: readonly [Step, Step]) =>
  [a, b].map(({ image, layout }) => [layout.x, layout.y, image.width, image.height])

describe('place', () => {
  it('starts at the corner of the first pixel, also when the file states its middle', async () => {
    const [step] = await opened([opening(await fixture('point.tif'))])
    // rasterio: from_origin(37, -2, 1 / 1200, 1 / 1200), written as points.
    expect(step?.image.place.x).toBeCloseTo(37, 12)
    expect(step?.image.place.y).toBeCloseTo(-2, 12)
  })

  it('spreads the pixels of a smaller level over the whole image', async () => {
    const [step] = await opened([opening(await fixture('after.tif'), { level: 1 })])
    // rasterio with overview_level=0: 151 pixels of 30 m in 76, and 121 in 61.
    expect(step?.image.place.stepX).toBeCloseTo(59.60526315789474, 10)
    expect(step?.image.place.stepY).toBeCloseTo(-59.50819672131148, 10)
  })

  it('cuts two dates to their common area', async () => {
    const [before, after] = [await fixture('before.tif'), await fixture('after.tif')]
    const [a, b] = await opened([opening(before), opening(after)])
    if (!a || !b) throw Error('Two images are needed')
    // The second scene starts 10 pixels further to the right and 12 further down.
    expect(sizes(shared(context, a, b, 'with'))).toEqual([
      [10, 12, 131, 99],
      [0, 0, 131, 99],
    ])
  })

  it('cuts two parts of one smaller level to their common area', async () => {
    const data = await fixture('after.tif')
    const part = (x: number, y: number) =>
      opening(data, { level: 1, region: { x, y, width: 60, height: 40 } })
    const [a, b] = await opened([part(0, 0), part(20, 10)])
    if (!a || !b) throw Error('Two images are needed')
    const [first, second] = shared(context, a, b, 'with')
    expect([first.image.width, first.image.height]).toEqual([
      second.image.width,
      second.image.height,
    ])
    expect(first.image.place.x).toBeCloseTo(second.image.place.x, 6)
    expect(first.image.place.y).toBeCloseTo(second.image.place.y, 6)
  })

  it('says why two images do not fit, and names match', async () => {
    const before = await fixture('before.tif')
    const pair = async (a: Opening, b: Opening) => {
      const [first, second] = await opened([a, b])
      if (!first || !second) throw Error('Two images are needed')
      return () => shared(context, first, second, 'with')
    }
    const select = (options: SourceOptions) => opening(before, options)
    expect(await pair(select({}), select({ level: 1 }))).toThrow(
      'different sizes: 30 x 30 and 59.57746 x 59.46429. Add a match step before this one.',
    )
    const levels = opening(await fixture('levels.tif'))
    const far = { x: 0, y: 0, width: 20, height: 20 }
    const near = { x: 100, y: 80, width: 20, height: 20 }
    expect(await pair(select({ region: far }), select({ region: near }))).toThrow(
      'They share no pixel',
    )
    expect(await pair(select({}), opening(await fixture('point.tif')))).toThrow(
      'different coordinate systems or units: EPSG 32610 and EPSG 4326',
    )
    const plain = opening(await fixture('colors.tif'))
    expect(await pair(levels, plain)).toThrow('Only one of the two images has a position')
    const holes = opening(await fixture('holes.tif'))
    expect(await pair(plain, plain)).not.toThrow()
    expect(await pair(holes, levels)).toThrow('different sizes: 30 x 30 and 10 x 10')
  })
})

describe('the parameter type image', () => {
  const none = () => []

  it('takes a name, or a program that may open something else', () => {
    expect(checkOther('with', ['with'], 'cells', none).other.image).toBe('cells')
    const { other, saved } = checkOther(
      'with',
      ['with'],
      { open: { file: 'before', at: { z: 3 }, kind: 'mask' }, steps: [{ gray: {} }] },
      checkProgram,
    )
    expect(other.image).toMatchObject({
      open: { file: 'before', at: { z: 3 }, kind: 'mask' },
      steps: [{ block: 'gray' }],
    })
    expect(saved).toEqual({
      open: { file: 'before', at: { z: 3 }, kind: 'mask' },
      steps: [{ gray: {} }],
    })
  })

  it('refuses everything else with the way to repair it', () => {
    const check = (value: Parameters<typeof checkOther>[2]) => () =>
      checkOther('with', ['with'], value, checkProgram)
    expect(check(undefined)).toThrow('Missing "with". Set it to the name of an earlier step')
    expect(check(3)).toThrow('Invalid "with"')
    expect(check({ image: 'a' })).toThrow('Unknown field "image". Valid fields: open, steps.')
    expect(check({ steps: [{ blurr: {} }] })).toThrow('In "with": Step 1 (blurr) failed.')
    expect(() => checkOpen({ level: -1 })).toThrow('Set "level" in "open" to a zero-based index.')
    expect(() => checkOpen({ kind: 'photo' })).toThrow('one of color, values, mask, labels')
    expect(() => checkOpen({ at: { z: 'every' } })).toThrow('Set "at" in "open" to one zero-based')
    expect(() => checkOpen({ region: { x: 0, y: 0, width: 0, height: 4 } })).toThrow('"region"')
    expect(() => checkOpen({ name: 'a.tif' })).toThrow('Unknown open field "name"')
  })

  it('changes only the fields that it names, and takes nothing over for another file', async () => {
    const other = file(await fixture('after.tif'), { dataset: 2 })
    const main: Opening = {
      ...opening(await fixture('before.tif'), { at: { c: 0, z: 4 }, level: 1 }),
    }
    expect(openingOf(main, { at: { c: 1 } }).select).toEqual({ at: { c: 1, z: 4 }, level: 1 })
    const inputs = new Map([['after', other]])
    expect(openingOf(main, { file: 'after', frame: 3 }, inputs)).toEqual({
      file: other,
      select: { dataset: 2, frame: 3 },
    })
    // Two ways to name the same axis do not contradict each other.
    expect(openingOf(main, { channel: 2 }).select).toEqual({ at: { z: 4 }, channel: 2, level: 1 })
    const first = opening(new Uint8Array(1), { channel: 1, frame: 5 })
    expect(openingOf(first, { at: { c: 0 } }).select).toEqual({ at: { c: 0 }, frame: 5 })
    expect(openingOf(first, { file: 'source' }, inputs, main).file).toBe(main.file)
    expect(() => openingOf(main, { file: 'then' }, inputs)).toThrow(
      'There is no input named "then". Supply the file in "inputs". Supplied: after.',
    )
  })
})

describe('a chain as a value', () => {
  const [one, two] = [file(new Uint8Array(1)), file(new Uint8Array(2))]
  const steps = [{ gray: {} }]

  it('writes only what differs when both chains read one file', () => {
    const outer = { file: one, open: { at: { c: 0 }, level: 1 }, steps: [] }
    const inner = { file: one, open: { at: { c: 1 }, level: 1 }, steps }
    const { value, inputs } = nestedProgram(outer, 'with', inner)
    expect(value).toEqual({ open: { at: { c: 1 } }, steps })
    expect(inputs.size).toBe(0)
    expect(nestedProgram(outer, 'with', { ...inner, open: outer.open }).value).toEqual({ steps })
  })

  it('names the file when it is another one, or when a field must go away', () => {
    const outer = { file: one, open: { level: 1 }, steps: [] }
    const first = nestedProgram(outer, 'before', { file: two, open: {}, steps })
    expect(first.value).toEqual({ open: { file: 'before' }, steps })
    expect(first.inputs.get('before')).toBe(two)
    const whole = nestedProgram(outer, 'with', { file: one, open: {}, steps })
    expect(whole.value).toEqual({ open: { file: 'source' }, steps })
    const third = nestedProgram({ ...outer, inputs: first.inputs }, 'with', {
      file: two,
      open: {},
      steps,
    })
    expect(third.value).toEqual({ open: { file: 'input2' }, steps })
  })

  it('keeps the files of both chains apart when they have the same name', () => {
    const inputs = new Map([['a', two]])
    const inner = [
      { calculate: { formula: 'image - a', with: { a: { open: { file: 'a' }, steps } } } },
    ]
    const outer = { file: one, open: {}, steps: [], inputs: new Map([['a', one]]) }
    const made = nestedProgram(outer, 'with', { file: one, open: {}, steps: inner, inputs })
    expect(made.value).toEqual({
      steps: [
        { calculate: { formula: 'image - a', with: { a: { open: { file: 'a2' }, steps } } } },
      ],
    })
    expect([...made.inputs]).toEqual([
      ['a', one],
      ['a2', two],
    ])
  })

  it('lets a chain on another file use the file of the outer chain', () => {
    // clouds.match({ with: scene }) inside scene.mask(...)
    const scene = { file: one, open: {}, steps: [] }
    const grid = nestedProgram({ file: two, open: {}, steps: [] }, 'with', scene)
    expect(grid.value).toEqual({ open: { file: 'input2' }, steps: [] })
    const clouds = {
      file: two,
      open: {},
      steps: [{ match: { with: grid.value } }],
      inputs: grid.inputs,
    }
    const made = nestedProgram(scene, 'with', clouds)
    expect(made.value).toEqual({
      open: { file: 'input2' },
      steps: [{ match: { with: { open: { file: 'source' }, steps: [] } } }],
    })
    expect([...made.inputs]).toEqual([['input2', two]])
    // The same program inside a third chain: its own input is no longer the input of the run.
    const outer = { file: file(new Uint8Array(3)), open: {}, steps: [] }
    const inner = { ...scene, steps: [{ mask: { with: made.value } }], inputs: made.inputs }
    expect(nestedProgram(outer, 'with', inner).value).toEqual({
      open: { file: 'input3' },
      steps: [
        {
          mask: {
            with: {
              open: { file: 'input2' },
              steps: [{ match: { with: { open: { file: 'input3' }, steps: [] } } }],
            },
          },
        },
      ],
    })
  })
})
