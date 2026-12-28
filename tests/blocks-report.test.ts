import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { builtIn } from '../src/blocks/check.ts'
import { type Chain, openImage, run } from '../src/blocks/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { answerOf, npyFile, npyPlane } from './helpers/engine-job.ts'
import { pageExample } from './support/page-example.ts'
import { type Raster, tiff } from './support/programs/files.ts'

const width = 70
const height = 70
/** Two bright spots, one of them at the edge, and some single pixels. */
const spots = Float32Array.from({ length: width * height }, (_, i) => {
  const x = i % width
  const y = Math.floor(i / width)
  const near = Math.min(Math.hypot(x - 20, y - 20), 1.5 * Math.hypot(x - 60, y - 30))
  return near < 9 ? 220 - near : i % 211 === 0 ? 180 : 40 + (i % 5)
})
const size = { xReal: 1e-6, yReal: 1e-6, xyUnit: 'm' }
const file = encodeGsf({ width, height, values: spots, ...size })
const stack = await readFile('tests/fixtures/program-checks/stack.tif')

type Steps = readonly object[]
const programOf = (name: string, steps: Steps) =>
  JSON.stringify({
    version: 1,
    ...(name === 'project' ? { open: { at: { z: 'all', channel: 0 } } } : {}),
    steps,
  })

/** The report of each result, asked for on its own. */
async function reports(name: string, steps: Steps) {
  const chain = () =>
    run(
      name === 'project' ? stack : (pageExample(name) ?? file),
      JSON.parse(programOf(name, steps)),
    )
  const [last] = Object.keys(steps.at(-1) ?? {})
  const table = Object.entries(builtIn).some(([id, item]) => id === last && 'table' in item)
  const { report, changes } = await chain().file({ format: 'npy' })
  const own = changes.map(({ message }) => message)
  return {
    pixels: (await chain().pixels()).report,
    look: (await chain().look({ panelSize: 64 })).report,
    // Only a file has a line about its bytes and lines about what it no longer carries.
    file: report
      .split('\n')
      .filter((line) => !line.startsWith('Wrote ') && !own.includes(line))
      .join('\n'),
    ...(table ? { table: (await chain().table()).report } : {}),
  }
}

describe('the report of a program', () => {
  for (const [name, definition] of Object.entries(builtIn))
    it(`is the same for every result after ${name}`, async () => {
      const { example, gives } = definition
      const programs: Steps[] = [[...example, { statistics: {} }]]
      if ('table' in definition) programs.push(example)
      if (gives === 'mask')
        programs.push([...example, { objects: {} }, { keep: { area: { min: 5 } } }])
      if (gives === 'labels')
        programs.push([...example, { outline: {} }], [...example, { objects: {} }])
      for (const steps of programs) {
        const { pixels, ...others } = await reports(name, steps)
        for (const [result, report] of Object.entries(others))
          expect(report, `${result} of ${JSON.stringify(steps)}`).toBe(pixels)
      }
    })

  it('says that a picture of a part counts the marked pixels of that part', async () => {
    const chain = run(file, { version: 1, steps: [{ threshold: { above: 100 } }] })
    const part = { x: 0, y: 0, width: 40, height: 40 }
    expect((await chain.look({ region: part })).report).toMatch(
      /marked in the part that is shown$/u,
    )
    expect((await chain.look()).report).toMatch(/% marked$/u)
  })
  it('says when the memory had no room for what the steps found', async () => {
    const side = 512
    const values = Uint8Array.from({ length: side * side }, (_, i) => (i * 7) % 251)
    const steps = [{ threshold: { above: 200 } }, { objects: {} }]
    const ends = new Set<string>()
    for (let kib = 1700; kib > 1100; kib -= 40) {
      const limits = { maxWorkingBytes: kib * 1024 }
      const made = await answerOf(
        npyFile(side, values),
        steps,
        { kind: 'table' },
        { ...npyPlane, limits },
      ).catch(() => undefined)
      if (made)
        ends.add(made.report.includes(' found. ') ? 'told' : (made.report.split('\n').at(-1) ?? ''))
    }
    expect([...ends]).toEqual(['told', expect.stringContaining('had no room')])
  })
})

const side = 96
type Sample = (x: number, y: number, channel: number) => number
const image = (sample: Sample, raster: Partial<Raster> = {}) =>
  openImage(tiff({ width: side, height: side, channels: 1, type: 'uint8', sample, ...raster }))
const color = (sample: Sample) => image(sample, { channels: 3 })

const checks = ({ report }: { readonly report: string }) =>
  report.split('\n').flatMap((line) => (line.startsWith('CHECK ') ? [line.slice(6)] : []))

/** The advice in the report, which is the same for a picture of the steps. */
async function advice(chain: Chain, table = true) {
  const found = checks(await (table ? chain.table() : chain.pixels()))
  expect(checks(await chain.look({ panelSize: 64 }))).toEqual(found)
  return found
}

/** 16 discs of radius 5. With `join`, four of them touch two more. */
const discs =
  (join: boolean): Sample =>
  (x, y) => {
    const near = (dx: number, dy: number) => Math.hypot((x % 24) - 6 - dx, (y % 24) - 6 - dy) < 5
    const joined = join && Math.floor(x / 24) === Math.floor(y / 24)
    return near(0, 0) || (joined && (near(9, 0) || near(0, 9))) ? 200 : 20
  }
/** Bright in the first `rows` rows. */
const top =
  (rows: number): Sample =>
  (_, y) =>
    y < rows ? 200 : 20

describe('advice in a report', () => {
  it('names a mask that covers most of the image, sooner when objects are counted', async () => {
    const marked = [expect.stringContaining('of the pixels are marked. Check the value')]
    expect(await advice(image(top(52)).threshold({ above: 99 }), false)).toEqual([])
    expect(await advice(image(top(52)).threshold({ above: 99 }).objects())).toEqual(marked)
    expect(await advice(image(top(60)).threshold({ above: 99 }), false)).toEqual(marked)
  })

  it('names one object with much of the area only when there are enough objects', async () => {
    const boxes = (count: number) => (x: number, y: number) =>
      (y < 30 && x < 30) || (y >= 40 && y < 50 && x % 14 < 10 && x < 14 * count) ? 200 : 20
    const found = (count: number) => advice(image(boxes(count)).threshold({ above: 99 }).objects())
    // 900 of 1,200 pixels in 4 objects is just three times the even share.
    expect(await found(3)).toEqual([])
    expect(await found(6)).toEqual([expect.stringMatching(/^One object holds 60%/u)])
  })

  it('names large objects with dents, which split takes apart', async () => {
    const chain = (join: boolean) => image(discs(join)).threshold({ above: 99 })
    expect(await advice(chain(false).objects())).toEqual([])
    const touching = [expect.stringMatching(/of the marked area is in large objects with dents/u)]
    expect(await advice(chain(true).objects())).toEqual(touching)
    expect(
      await advice(
        chain(true)
          .objects()
          .keep({ area: { min: 20 } }),
      ),
    ).toEqual(touching)
    expect(await advice(chain(true).split().objects())).toEqual([])
  })

  it('names clipped samples only when they are measured', async () => {
    // A 12-bit camera in a file with 16 bits.
    const bright = image(
      (x, y) => (discs(false)(x, y, 0) > 99 ? (x % 24 < 4 ? 4095 : 3000) : 100),
      {
        type: 'uint16',
      },
    )
    const objects = bright.threshold({ above: 999 }).objects()
    expect(await advice(objects)).toEqual([])
    const measured = bright.threshold({ above: 999 }).objects({ measure: 'source' })
    const clipped = [expect.stringMatching(/% of the measured samples are 4,095, the largest/u)]
    expect(await advice(measured)).toEqual(clipped)
    expect(await advice(measured.keep({ area: { min: 20 } }))).toEqual(clipped)
    expect(await advice(bright.statistics())).toEqual(clipped)
    // One bright pixel does not count, and a fact about the file is no advice.
    expect(await advice(image((x, y) => (x + y ? 9 : 255)).statistics())).toEqual([])
    const { report } = await image((x) => (x < 9 ? 255 : 100 + (x % 9)))
      .threshold({ above: 104 })
      .pixels()
    expect(report).toMatch(/^Input .* 9\.4% of the samples are 255, the largest value/u)
    expect(report).not.toContain('CHECK')
  })

  it('says that colors were read as gray, and warns when gray hides them', async () => {
    const read = async (sample: Sample) => {
      const { report } = await color(sample).threshold({ above: 120 }).pixels()
      return report.split('\n').slice(2)
    }
    const fact = 'Step 1 (threshold) read the colors as gray. Set "component" to use red'
    expect(await read((x) => 2 * x)).toEqual([expect.stringMatching(/^Step 1 \(threshold\)/u)])
    // One stain: all colors lie on a line.
    const stain = await read((x, _, channel) => 180 - (x % 60) * ([1, 3, 1.5][channel] ?? 0))
    expect(stain).toEqual([expect.stringContaining(fact)])
    // Red and green of the same brightness.
    const hidden = await read(
      (x, y, channel) => [x < 48 ? 200 : 40, x < 48 ? 100 : 148, y][channel] ?? 0,
    )
    expect(hidden).toEqual([expect.stringMatching(/^CHECK Step 1 .* Some colors look the same/u)])
  })

  it('names missing samples sooner when the result is a share of the image', async () => {
    const gaps = image((x, y) => (y < 20 ? Number.NaN : x), { type: 'float32' })
    expect(await advice(gaps.threshold({ above: 50 }), false)).toEqual([
      expect.stringMatching(
        /^20\.8% of the samples are missing and count as not marked\..* 0\.79/u,
      ),
    ])
    expect(await advice(gaps.threshold({ above: 50 }).objects())).toEqual([])
  })
})

it('does not infer an 8-bit limit from four signed samples', async () => {
  const file = npyFile(2, Int16Array.of(0, 255, 100, 200))
  const image = openImage(file, npyPlane)
  for (const chain of [
    image.statistics(),
    image.threshold({ above: -1 }).objects({ measure: 'source' }),
  ]) {
    expect((await chain.table()).report).not.toContain('largest value')
  }
})
