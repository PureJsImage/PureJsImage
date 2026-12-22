import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { files, fixture, pixels } from './helpers/second-image.ts'
import { smallTiff } from './helpers/small-tiff.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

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
