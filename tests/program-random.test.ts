import { expect, it } from 'vitest'
import { blocksEngine } from './support/programs/engine.ts'
import { programsEngine } from './support/programs/programs-engine.ts'
import { seeded, seedOf, tryRandomProgram } from './support/programs/random.ts'
import { customBlocks, randomFiles } from './support/programs/random-files.ts'

// One random program for each file and always the same ones. scripts/random-programs.ts runs more.
const seed = 7
const files = randomFiles()

for (const engine of [blocksEngine(customBlocks), programsEngine()])
  it.each(files.map((file, index) => ({ file, index })))(
    `${engine.name}: $file.id`,
    async ({ file, index }) => {
      // Each block is the last step of at least one program.
      const block = engine.blocks[index % engine.blocks.length]?.name
      const random = seeded(seedOf(file.id, seed))
      const { failures, refused } = await tryRandomProgram(engine, file, {
        random,
        side: 96,
        ...(block ? { block } : {}),
      })
      expect(failures.map((failure) => JSON.stringify(failure))).toEqual([])
      expect(refused).toEqual([])
    },
  )
