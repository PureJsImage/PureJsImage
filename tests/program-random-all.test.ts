import { expect, it } from 'vitest'
import { programsEngine } from './support/programs/programs-engine.ts'
import { gridOf, seeded, seedOf, tryRandomProgram } from './support/programs/random.ts'
import { customBlocks, formatFiles } from './support/programs/random-files.ts'

// One random program for a file of every format. tests/program-random.test.ts is the quick part.
const seed = 7

const engine = programsEngine(customBlocks)
it.each(formatFiles(engine, seed))('$id', async ({ id, open }) => {
  const file = await open()
  // Spectra and tables have no picture.
  if (!file) return
  const random = seeded(seedOf(id, seed))
  const { failures, refused } = await tryRandomProgram(engine, file, { random, side: 96 })
  expect(failures.map((failure) => JSON.stringify(failure))).toEqual([])
  expect(refused).toEqual([])
})

it('turns the measurement image with the CHGCAR mask', async () => {
  const file = await formatFiles(engine, seed)
    .find(({ id }) => id === 'purejsimage/chgcar')
    ?.open()
  if (!file) throw Error('Missing CHGCAR fixture')
  const turn = { rotate: { degrees: -90 } }
  const grid = gridOf([{ ...turn, name: 'turned' }, { threshold: { above: -1 } }])
  expect(grid).toEqual([turn])
  const run = (geometry: typeof grid) =>
    engine.run(file.input, [
      {
        open: file.open,
        steps: [
          turn,
          { threshold: { above: -1 } },
          {
            objects: { measure: { steps: [...geometry, { blur: { sigma: 1.5, component: 0 } }] } },
          },
        ],
        want: 'table',
      },
    ])
  const { answers } = await run(grid)
  expect(answers[0]?.result).toMatchObject({
    rows: [{ area: 5, mean: expect.closeTo(1.67557563, 6) }],
  })
})
