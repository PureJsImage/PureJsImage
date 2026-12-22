import { describe, expect, it } from 'vitest'
import { OpenChoiceError } from '../src/blocks/choice.ts'
import { openImage, run } from '../src/blocks/node.ts'
import { ChoiceError, convert } from '../src/convert/node.ts'
import { axesOf, planesOf } from '../src/inspect/planes.ts'
import { normalizeScientificDatasetDescriptor } from '../src/scientific/dataset.ts'
import { indexAxis } from '../src/scientific/readers/microscopy-shared.ts'
import { answerOf, pixelsOf } from './helpers/engine-job.ts'
import { readNpy } from './support/programs/read-values.ts'

// NumPy, SciPy and h5py wrote these files. See make.py beside them.
const folder = 'tests/fixtures/arrays/'
const width = 16
const height = 12
const value = (i: number, color = 0) => {
  const x = i % width
  return (7 * Math.floor(i / width) + 3 * x + 50 * color) % 256
}
const gray = (color = 0) => Array.from({ length: width * height }, (_, i) => value(i, color))
const mixed = Array.from({ length: width * height * 3 }, (_, i) => value(Math.floor(i / 3), i % 3))

const failure = async (work: PromiseLike<unknown>) => {
  try {
    await work
  } catch (error) {
    return error
  }
  throw Error('This should fail')
}

describe('an array without axis names', () => {
  it.each([
    ['rows.npy', 'axis1', 'axis0'],
    ['columns.npy', 'axis1', 'axis0'],
    ['one.npy', 'axis1', 'axis0'],
  ])('opens %s as rows by columns, in openImage and in convert', async (name, across, down) => {
    const { data, report, ...image } = await openImage(folder + name).pixels()
    expect(image).toMatchObject({ width, height })
    expect([...data].map(Number)).toEqual(gray())
    expect(report).toContain(
      `read as rows by columns: "${across}" runs across and "${down}" runs down.`,
    )
    const made = await convert(folder + name, { format: 'npy' })
    expect(made.recipe.axes).toEqual([across, down])
    expect(made.report).toContain('read as rows by columns')
    expect(Array.from(readNpy(made.bytes).data)).toEqual(gray())
  })

  it('opens its own NPY file again', async () => {
    const { bytes } = await openImage(`${folder}rows.npy`)
      .blur({ sigma: 1 })
      .file({ format: 'npy' })
    if (!bytes) throw Error('There is no file')
    const again = await openImage(bytes).pixels()
    expect(again.data).toEqual(
      (await openImage(`${folder}rows.npy`).blur({ sigma: 1 }).pixels()).data,
    )
  })

  it.each([
    ['colors.npy', ['axis1', 'axis0'], 'axis2', 'all'],
    ['colors-fortran.npy', ['axis1', 'axis0'], 'axis2', 'all'],
    ['colors-uint16.npy', ['axis1', 'axis0'], 'axis2', 'all'],
    ['colors-float.npy', ['axis1', 'axis0'], 'axis2', 'all'],
    ['opacity.npy', ['axis1', 'axis0'], 'axis2', 'all'],
    ['colors-first.npy', ['axis2', 'axis1'], 'axis0', 'all'],
    ['colors.mat', ['column', 'row'], 'dim3', 'all'],
    ['colors.h5', ['axis1', 'axis0'], 'axis2', 'all'],
    ['frames.npy', ['axis2', 'axis1'], 'axis0', 3],
    ['frames.mat', ['column', 'row'], 'dim3', 3],
  ])('never suggests a short axis of %s as width or height', async (name, axes, axis, at) => {
    const asked = await failure(convert(folder + name, { format: 'png' }))
    if (!(asked instanceof ChoiceError)) throw asked
    const color = at === 'all'
    expect(asked.suggested).toEqual({
      format: 'png',
      axes,
      at: { [axis]: at },
      ...(color ? { kind: 'color' } : {}),
    })
    expect(asked.message.includes(`If "${axis}" holds the colors`)).toBe(color)
    const made = await convert(folder + name, { format: 'png', choose: 'suggested' })
    expect(made).toMatchObject({ width, height, kind: color ? 'color' : 'values' })
    // A program can have steps that need measured values, so its suggestion is one plane.
    const error = await failure(openImage(folder + name).pixels())
    if (!(error instanceof OpenChoiceError)) throw error
    const { suggested } = error
    expect(suggested.open).toMatchObject({ axes, at: { [axis]: expect.any(Number) } })
    const { data } = await run(folder + name, suggested).pixels()
    const plane = Number(Object.values(suggested.open?.at ?? {})[0])
    expect([...data].map(Number)).toEqual(gray(color ? plane : 0))
  })

  it('reads three positions of an axis as colors', async () => {
    for (const [name, axis] of [
      ['colors.npy', 'axis2'],
      ['colors-fortran.npy', 'axis2'],
      ['colors-first.npy', 'axis0'],
      ['colors-uint16.npy', 'axis2'],
      ['colors-float.npy', 'axis2'],
      ['colors.mat', 'dim3'],
      ['colors.h5', 'axis2'],
    ] as const) {
      const open = { at: { [axis]: 'all' }, kind: 'color' } as const
      const image = await pixelsOf(folder + name, [], open)
      expect(image.components.map(({ id }) => id)).toEqual(['red', 'green', 'blue'])
      expect([...image.data].map(Number), name).toEqual(mixed)
      const { decoded, runs } = image.cost
      const planned = Object.values(runs[0]?.plan.work.stored ?? {})
      if (decoded) expect(planned.reduce((sum, { tiles }) => sum + tiles, 0)).toBe(decoded.tiles)
    }
    const png = await convert(`${folder}colors.npy`, { format: 'png', choose: 'suggested' })
    expect([...(await openImage(png.bytes).pixels()).data]).toEqual(mixed)
    const again = await convert(`${folder}colors.npy`, png.recipe)
    expect(again.bytes).toEqual(png.bytes)
  })

  it('takes the axes that a chosen position leaves', async () => {
    const at = { axis2: 1 }
    const { data } = await openImage(`${folder}colors.npy`, { at }).pixels()
    expect([...data].map(Number)).toEqual(gray(1))
    const made = await convert(`${folder}colors.h5`, { format: 'npy', at })
    expect(Array.from(readNpy(made.bytes).data)).toEqual(gray(1))
  })

  it('refuses colors from another number of positions', async () => {
    const colors = { at: { axis0: 'all' }, kind: 'color' } as const
    await expect(answerOf(`${folder}frames.npy`, [], { kind: 'pixels' }, colors)).rejects.toThrow(
      'Colors need 3 or 4 positions along "axis0", and it has 6.',
    )
    await expect(
      convert(`${folder}colors.npy`, { format: 'png', at: { axis2: 'all' } }),
    ).rejects.toThrow('set "kind" to "color"')
  })
})

it('does not suggest steps of time as the height of a picture', () => {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [indexAxis('time', 9000), indexAxis('a', 70), indexAxis('b', 90)],
    sampleType: 'float32',
    components: [{ id: 'value', kind: 'scalar' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
      seriesReads: { kind: 'any-axis' },
    },
  })
  const [best] = planesOf(descriptor, axesOf(descriptor), 0, false)
  expect(best).toMatchObject({ axes: ['axis-2', 'axis-1'], size: [90, 70] })
})
