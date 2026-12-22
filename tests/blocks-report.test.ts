import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { builtIn } from '../src/blocks/check.ts'
import { run } from '../src/blocks/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { answerOf, npyFile, npyPlane } from './helpers/engine-job.ts'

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
  const chain = () => run(name === 'project' ? stack : file, JSON.parse(programOf(name, steps)))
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
