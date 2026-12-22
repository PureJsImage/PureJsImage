import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { type OpenOptions, openImage } from '../src/blocks/index.ts'
import { connect as mask } from '../src/blocks/mask/kernel.ts'
import { connect as project } from '../src/blocks/project/kernel.ts'
import { pixelPlace } from '../src/blocks/shared/align.ts'
import type { Markers } from '../src/blocks/shared/window.ts'
import type { Layout, Step } from '../src/blocks/step.ts'
import { Engine } from '../src/engine/engine.ts'
import type { ImageKind, Samples, SampleType } from '../src/engine/types.ts'
import type { ScientificAxisDescriptor } from '../src/scientific/dataset.ts'
import { files, fixture, pixels, png } from './helpers/second-image.ts'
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
    const inputs = files({ after: new Uint8Array([1, 2, 3]) })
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
    const high = { threshold: { above: 440 } }
    const low = { threshold: { below: 470 } }
    const both = await pixels({ data, steps: [high, { mask: { with: { steps: [low] } } }] })
    const [a, b] = [await pixels({ data, steps: [high] }), await pixels({ data, steps: [low] })]
    expect(both.sampleType).toBe('uint8')
    expect([...both.data]).toEqual([...a.data].map((marked, i) => (marked && b.data[i] ? 1 : 0)))
    const numbered = await pixels({
      data,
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
    const input = { ...first, planes: { axis: 'z', steps } }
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
