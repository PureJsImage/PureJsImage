import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { connect as mask } from '../src/blocks/mask/kernel.ts'
import { pixelPlace } from '../src/blocks/shared/align.ts'
import type { Markers } from '../src/blocks/shared/window.ts'
import type { Layout, Step } from '../src/blocks/step.ts'
import type { ImageKind, Samples, SampleType } from '../src/engine/types.ts'
import type { ScientificAxisDescriptor } from '../src/scientific/dataset.ts'
import { files, fixture, pixels } from './helpers/second-image.ts'
import { smallTiff } from './helpers/small-tiff.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

const axis = (id: string, length: number): ScientificAxisDescriptor => ({
  id,
  length,
  kind: 'space',
  coordinates: { type: 'index' },
})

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
    const place = pixelPlace(1, 3, 1)
    const area = { x: 0, y: 0, width: 3, height: 1 }
    const layout: Layout = {
      ...{ x: 0, y: 0, scaleX: 1, scaleY: 1, factorX: 1, factorY: 1 },
      axes: [axis('x', 3), axis('y', 1)],
    }
    const step = (data: Samples, kind: ImageKind, type: SampleType, missing: Markers): Step => ({
      image: {
        ...{ key: kind, name: kind, width: 3, height: 1, channels: 1, place, kind, type },
        ...{ keep: false, inputs: [], values: [], needs: (part) => part },
        compute: (part) => ({ ...part, channels: 1, stride: 3, data }),
      },
      layout,
      components: [{ id: 'value', kind: 'scalar', missing }],
      automatic: [],
      notes: [],
    })
    const values = step(BigInt64Array.of(2n ** 60n + 1n, 7n, 9n), 'values', 'int64', [-1n])
    const marks = step(Uint8Array.of(1, 0, 1), 'mask', 'uint8', [])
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
