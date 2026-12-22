import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { nestedProgram } from '../src/blocks/nested.ts'
import { checkOpen, checkOther } from '../src/blocks/other.ts'
import { shared } from '../src/blocks/shared/align.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { type Opening, openingOf, withSources } from '../src/blocks/sources.ts'
import type { Context, Step } from '../src/blocks/step.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { file, fixture, opening } from './helpers/second-image.ts'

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
    async () => nodePlatform,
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
