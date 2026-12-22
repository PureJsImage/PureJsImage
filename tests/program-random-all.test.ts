import { expect, it } from 'vitest'
import { blocksEngine } from './support/programs/engine.ts'
import { programsEngine } from './support/programs/programs-engine.ts'
import { seeded, seedOf, tryRandomProgram } from './support/programs/random.ts'
import { customBlocks, formatFiles } from './support/programs/random-files.ts'

// One random program for a file of every format. tests/program-random.test.ts is the quick part.
const seed = 7

for (const engine of [blocksEngine(customBlocks), programsEngine()])
  it.each(formatFiles(engine, seed))(`${engine.name}: $id`, async ({ id, open }) => {
    const file = await open()
    // Spectra and tables have no picture.
    if (!file) return
    const random = seeded(seedOf(id, seed))
    const { failures, refused } = await tryRandomProgram(engine, file, { random, side: 96 })
    expect(failures.map((failure) => JSON.stringify(failure))).toEqual([])
    expect(refused).toEqual([])
  })
