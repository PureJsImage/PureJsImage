import { readdirSync, readFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { linksFor, methods } from '../docs-astro/src/data/docs/catalog.ts'
import {
  blockProgram,
  methodPrograms,
  playgroundLink,
} from '../docs-astro/src/data/docs/playground.ts'
import { Newest } from '../docs-astro/src/scripts/app/client.ts'
import { startValues } from '../docs-astro/src/scripts/app/controls.ts'
import { type Surroundings, trackFor } from '../docs-astro/src/scripts/app/fields.ts'
import { keptBars, leastOf } from '../docs-astro/src/scripts/app/histogram.ts'
import { parseShared, readLink, writeLink } from '../docs-astro/src/scripts/app/link.ts'
import { short, unitFor } from '../docs-astro/src/scripts/app/numbers.ts'
import { recipeOfHash } from '../docs-astro/src/scripts/app/old-settings.ts'
import { lossesOf } from '../docs-astro/src/scripts/app/output.ts'
import { shownAt, storedAt } from '../docs-astro/src/scripts/app/picture.ts'
import { programIn } from '../docs-astro/src/scripts/app/png-program.ts'
import {
  commandText,
  fromJson,
  htmlText,
  isValues,
  literal,
  textOf,
  toJson,
} from '../docs-astro/src/scripts/app/program.ts'
import type { Placed } from '../docs-astro/src/scripts/app/protocol.ts'
import { programOfSample, samples } from '../docs-astro/src/scripts/app/samples.ts'
import { areaOf, inOrder, rowAt, tableText } from '../docs-astro/src/scripts/app/table.ts'
import { describeBlocks, type Program, run } from '../src/blocks/node.ts'
import { explainConvert } from '../src/convert/node.ts'

const appFolder = new URL('../docs-astro/src/scripts/app/', import.meta.url)
const blocks = describeBlocks()
/** Enough for the types. `run` checks the rest. */
const isProgram = (value: unknown): value is Program => isValues(value) && 'steps' in value
const checked = (value: unknown) => {
  if (!isProgram(value)) throw new Error('Not a program')
  return run('photo.jpg', value)
}
const wants = { table: true, name: 'photo.jpg' }
const packed = (json: string) => `#v1=${deflateRawSync(json).toString('base64url')}`

/** The programs that people meet: block examples, the guide and the demonstrations. */
const guide = readFileSync(new URL('../docs/blocks.md', import.meta.url), 'utf8')
const known = [
  ...blocks.map(({ name, example }) => [name, { version: 1, steps: example }] as const),
  ...Array.from(guide.matchAll(/```json\n(.*?)```/gsu), ([, json = ''], i) => {
    const { library: _library, open: _open, ...program } = JSON.parse(json)
    return [`guide ${i + 1}`, program] as const
  }),
  ...Object.entries(samples).map(
    ([name, sample]) => [`sample ${name}`, toJson(programOfSample(sample))] as const,
  ),
  [
    'every field',
    {
      version: 1,
      open: { at: { z: 3 }, level: 1 },
      steps: [{ gray: {}, name: 'before' }, { outline: { on: 'before' } }],
      outputs: { picture: { format: 'webp', maxBytes: 100_000 } },
    },
  ] as const,
]

describe('programs of the page', () => {
  it.each(known)('%s comes back the same from a link and from JSON', async (_name, program) => {
    const parsed = fromJson(program)
    expect(toJson(parsed)).toEqual(program)
    expect(toJson((await readLink(await writeLink({ program: parsed }))).program)).toEqual(program)
    const byHand = `#program=${encodeURIComponent(JSON.stringify(program))}`
    expect(toJson((await readLink(byHand)).program)).toEqual(program)
    expect(toJson(parseShared(textOf('json', parsed, wants)).program)).toEqual(program)
  })

  it('opens every example of the docs with the same steps and settings', async () => {
    for (const block of blocks) {
      const program = blockProgram(block)
      const shared = await readLink(playgroundLink(program).slice('/playground/'.length))
      expect(Object.keys(samples)).toContain(shared.sample)
      expect(toJson(shared.program).steps).toEqual(block.example)
    }
    const photo = 'docs-astro/public/assets/readme/whole-slide-viewer.jpg'
    for (const [id, program] of Object.entries(methodPrograms)) {
      const method = methods.find((item) => item.id === id)
      const link = method && linksFor(method).find(({ href }) => href.startsWith('/playground/'))
      const shared = await readLink(link?.href.slice('/playground/'.length) ?? '')
      expect(shared).toMatchObject({ sample: 'docs', recipe: program.recipe })
      // The new file has the size that the text of the example promises.
      const [step] = toJson(shared.program).steps
      const recipe = JSON.parse(JSON.stringify({ ...shared.recipe, ...step }))
      const { width, height } = await explainConvert(photo, recipe)
      expect(`${method?.expected}${method?.example}`).toContain(
        id === 'to-blob' ? `width: ${width}` : `${width} × ${height}`,
      )
    }
  })

  it('reads recipes, and links and JSON of the page that was here before', () => {
    expect(parseShared('{"version":1,"format":"webp","width":800,"at":{"z":3}}')).toEqual({
      program: { open: { at: { z: 3 } }, steps: [] },
      recipe: { format: 'webp', width: 800 },
    })
    const recipe = { format: 'jpeg', width: 160, height: 160, fit: 'cover', quality: 82 }
    expect(recipeOfHash('#width=160&height=160')).toEqual(recipe)
    expect(recipeOfHash('#format=png')).toEqual({
      format: 'png',
      width: 240,
      height: 240,
      fit: 'cover',
    })
    expect(parseShared('{"width":64,"height":64,"format":"png","x":100}').recipe).toEqual({
      format: 'png',
      width: 64,
      height: 64,
      fit: 'cover',
      region: { x: 128, y: 0, width: 256, height: 256 },
    })
    for (const link of ['#width=320&width=16', '#width=2049', '#other=1'])
      expect(() => recipeOfHash(link)).toThrow()
  })

  it('refuses a hostile link and fetches nothing', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const step = '{"gray":{}}'
    const refused: Record<string, string> = {
      'too long': `#program=${'a'.repeat(40_000)}`,
      'more text': packed(`{"steps":[${' '.repeat(20_000_000)}]}`),
      damaged: '#v1=%%%',
      'not JSON': packed('<script>'),
      'no list': packed('{}'),
      'at most 100': packed(`{"steps":[${Array(101).fill(step).join()}]}`),
      'one block': packed('{"steps":[{"gray":{},"blur":{}}]}'),
      'nested too deeply': packed(
        `{"steps":[{"gray":{"a":${'['.repeat(5000)}${']'.repeat(5000)}}}]}`,
      ),
      'nested too': packed(`{"steps":[],"recipe":{"a":${'['.repeat(5000)}${']'.repeat(5000)}}}`),
      'start with https': packed('{"steps":[],"address":"javascript:alert(1)"}'),
      'no password': packed('{"steps":[],"address":"https://a:b@example.org/x.tif"}'),
      'does not exist': packed('{"steps":[],"sample":"../../x"}'),
      'not supported': packed('{"version":2,"steps":[]}'),
    }
    for (const [message, link] of Object.entries(refused))
      await expect(readLink(link), message).rejects.toThrow(message)
    const given = packed('{"steps":[],"address":"https://example.org/x.tif"}')
    expect(await readLink(given)).toMatchObject({ address: 'https://example.org/x.tif' })
    expect(fetched).not.toHaveBeenCalled()
    fetched.mockRestore()
  })

  it('writes hostile text as text', () => {
    const text = `'"\\\n</script><!--\u2028`
    expect(new Function(`return ${literal({ [text]: [text, { __proto__: null }] })}`)()).toEqual({
      [text]: [text, {}],
    })
    const program = fromJson({ steps: [{ 'x</script>': { 'a b': text } }] })
    expect(htmlText(program, wants).match(/<\/script>/gu)).toHaveLength(2)
    expect(commandText(fromJson({ steps: [] }), { ...wants, name: "-a'; rm b" })).toContain(
      `convert './-a'\\''; rm b' `,
    )
  })

  it('reads the program out of a look() picture', async () => {
    const chain = run(
      new URL('../docs-astro/public/assets/readme/hubble-galaxy.jpg', import.meta.url).pathname,
      {
        version: 1,
        steps: [{ region: { x: 0, y: 0, width: 32, height: 32 } }, { gray: {} }],
      },
    )
    const { bytes } = await chain.look()
    const shared = await programIn(new Blob([new Uint8Array(bytes)]))
    expect(shared && toJson(shared.program)).toMatchObject({
      steps: [{ region: { width: 32 } }, { gray: {} }],
    })
    expect(await programIn(new Blob(['no picture']))).toBeUndefined()
  })
})

describe('controls', () => {
  const around: Surroundings = {
    width: 696,
    height: 472,
    channels: 3,
    images: [],
    columns: ['area', 'mean'],
    addFile: async () => undefined,
  }

  it.each(blocks.map((block) => [block.name, block] as const))(
    '%s starts with values that the engine takes',
    (name, block) => {
      const before = block.example.slice(
        0,
        block.example.findIndex((step) => name in step),
      )
      for (const known of [
        around,
        { ...around, samples: { low: -4, high: 9, unit: unitFor('m', 9) } },
      ])
        checked({ version: 1, steps: [...before, { [name]: startValues(block, known) }] })
    },
  )

  it('needs no name of a block in the code of the page', () => {
    // These words also name a kind of picture, a field of a recipe or a column.
    const shared = new Set(['region', 'mask', 'component', 'objects'])
    const names = blocks.map(({ name }) => name).filter((name) => !shared.has(name))
    const files = readdirSync(appFolder).filter((name) => name !== 'samples.ts')
    const found = files.flatMap((file) => {
      const code = readFileSync(new URL(file, appFolder), 'utf8').replaceAll(
        /\/\/.*|\/\*.*?\*\//gsu,
        '',
      )
      return names.flatMap((name) =>
        new RegExp(`(['"\`.])${name}\\b`, 'u').test(code) ? [`${file}: ${name}`] : [],
      )
    })
    expect(found).toEqual([])
  })

  it('gives small numbers room on a wide slider', () => {
    const track = trackFor(0, 64, false, true)
    for (const value of [0.1, 1, 5, 64])
      expect(track.toValue(track.toPlace(value))).toBeCloseTo(value, 2)
    expect(track.toPlace(1)).toBeGreaterThan(track.max / 3)
  })
})

describe('runs while a slider moves', () => {
  /** Changes every 20 ms for two seconds, and what was shown. */
  async function slide(cost: number) {
    vi.useFakeTimers()
    try {
      const pace = new Newest()
      const shown: number[] = []
      let running = 0
      for (let change = 0; change < 100; change++) {
        pace.run(async (signal) => {
          expect(++running).toBe(1)
          await new Promise((done) => {
            const timer = setTimeout(done, cost)
            signal.addEventListener('abort', () => done(clearTimeout(timer)))
          })
          running--
          if (!signal.aborted) shown.push(change)
        })
        await vi.advanceTimersByTimeAsync(20)
      }
      await vi.advanceTimersByTimeAsync(10_000)
      return shown
    } finally {
      vi.useRealTimers()
    }
  }

  it('shows almost every change of a quick program, and the last one', async () => {
    const shown = await slide(15)
    expect(shown).toHaveLength(100)
  })

  it('still shows pictures when every run takes longer than it may', async () => {
    const shown = await slide(400)
    expect(shown.length).toBeGreaterThanOrEqual(3)
    expect(shown.at(-1)).toBe(99)
  })
})

describe('results', () => {
  const area = { x: 10, y: 20, width: 100, height: 60 }
  const turns: readonly Omit<Placed, 'area'>[] = [
    {},
    { flipX: true },
    { flipY: true },
    { swapped: true },
    { flipX: true, swapped: true },
  ]
  it.each(turns)(
    'finds the same place in the file and in a picture that is turned by %o',
    (turn) => {
      const placed = { area, ...turn }
      const part = { x: 12, y: 25, width: 7, height: 3 }
      expect(storedAt(placed, shownAt(placed, part))).toEqual(part)
    },
  )

  it('chooses the smallest object at a place', () => {
    const column = (name: string, ...values: number[]) => ({
      name,
      values: Float64Array.from(values),
    })
    const table = {
      rowCount: 2,
      columns: [
        column('x', 0, 4),
        column('y', 0, 4),
        column('width', 20, 3),
        column('height', 20, 3),
        column('mean', 1, Number.NaN),
      ],
    }
    expect([
      rowAt(table, { x: 5, y: 5 }),
      rowAt(table, { x: 9, y: 9 }),
      rowAt(table, { x: 30, y: 0 }),
    ]).toEqual([1, 0, undefined])
    expect(areaOf(table, 1)).toEqual({ x: 4, y: 4, width: 3, height: 3 })
    expect(tableText(table, 'csv')).toBe('x,y,width,height,mean\n0,0,20,20,1\n4,4,3,3,NaN')
    expect(() => JSON.parse(tableText(table, 'json'))).not.toThrow()
  })

  it('puts values with a unit next to the label', () => {
    const values = new Float64Array(1)
    const names = (...columns: { name: string; unit?: string }[]) =>
      inOrder(columns.map((column) => ({ ...column, values }))).map(({ name }) => name)
    const [x, area] = [
      { name: 'x', unit: 'pixel' },
      { name: 'area', unit: 'pixel²' },
    ]
    const size = { name: 'physicalArea', unit: 'm²' }
    expect(names({ name: 'label' }, x, area, size, { name: 'mean', unit: 'm' })).toEqual([
      'label',
      'mean',
      'physicalArea',
      'x',
      'area',
    ])
    expect(names(x, { name: 'f1' }, area)).toEqual(['x', 'f1', 'area'])
  })

  it('writes code that names every extra file', () => {
    const program = fromJson({ steps: [{ compare: { with: { open: { file: 'labels' } } } }] })
    const more = { ...wants, inputs: ['labels', 'dark frame.tif'] }
    expect(textOf('browser', program, more)).toContain(
      "{ inputs: { labels, 'dark frame.tif': other2 } }",
    )
    expect(textOf('node', program, more)).toContain(
      "{ inputs: { labels: 'labels.tif', 'dark frame.tif': 'dark frame.tif' } }",
    )
    expect(commandText(program, more)).toContain(
      "--input labels=labels.tif --input 'dark frame.tif=dark frame.tif'",
    )
    expect(textOf('html', program, more)).toContain(
      "const [labels] = document.querySelector('#other-1').files",
    )
  })

  it('says that a smaller or compressed file lost something', () => {
    const made = { width: 100, height: 50, unchanged: false, report: '', changes: [], recipe: {} }
    const from = { source: { width: 200, height: 100 }, steps: false }
    expect(lossesOf({ ...made, recipe: { quality: 80 } }, from)).toEqual([
      '200 × 100 pixels became 100 × 50.',
      'Compressed with quality 80. Pixels change a little.',
    ])
    expect(lossesOf({ ...made, width: 200, height: 100 }, from)).toEqual(['Nothing is lost.'])
  })

  it('colors the values between the limits', () => {
    const bars = { low: 0, step: 1, counts: [1, 1, 1, 1] }
    expect(keptBars(bars, { above: 1, below: 3 })).toEqual([false, true, true, false])
    expect(keptBars(bars, { above: 'otsu' })).toEqual([true, true, true, true])
  })

  it('starts the histogram of an 8-bit photo at 0', () => {
    expect(leastOf({ low: -0.00390625, step: 1, counts: [] })).toBe(0)
    expect(leastOf({ low: -1, step: 1, counts: [] })).toBe(0)
    expect(leastOf({ low: -40, step: 2, counts: [] })).toBe(-40)
    expect(leastOf({ low: 12, step: 2, counts: [] })).toBe(12)
  })

  it('shows small heights in nanometres and large counts with commas', () => {
    expect(unitFor('m', 1.363e-6)).toEqual({ name: 'nm', factor: 1e9 })
    expect(unitFor('m²', 4e-12)).toEqual({ name: 'µm²', factor: 1e12 })
    expect([short(12_345), short(0.123456), short(Number.NaN)]).toEqual([
      '12,345',
      '0.1235',
      'missing',
    ])
  })
})

it('keeps stored counts in a recipe and uses the requested OME file after steps', () => {
  expect(parseShared('{"format":"ome-zarr","dataset":0,"stored":true}')).toEqual({
    program: { open: { dataset: 0, stored: true }, steps: [] },
    recipe: { format: 'ome-zarr' },
  })
  const program = fromJson({
    open: { dataset: 0, stored: true },
    steps: [{ rotate: { degrees: 90 } }],
  })
  const settings = { name: 'packed.nc', table: false, recipe: { format: 'ome-zarr' } }
  expect(commandText(program, settings)).toContain('--out picture=picture.zarr.zip')
  expect(textOf('node', program, settings)).toContain("writeFile('picture.zarr.zip'")
})

it('keeps the size after steps in a conversion command', () => {
  const program = fromJson({ steps: [{ rotate: { degrees: 90 } }] })
  const settings = { name: 'packed.nc', table: false, recipe: { format: 'ome-tiff', width: 10 } }
  const command = commandText(program, settings)
  expect(command).toContain('convert(image,')
  expect(command).toContain('width: 10')
})
