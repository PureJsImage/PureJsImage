import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseCheckFile, runCheck } from './support/programs/checks.ts'
import { programsEngine } from './support/programs/programs-engine.ts'

// `program-checks.test.ts` compares these programs with other software at the usual tile size. The
// answer must not depend on it.
const root = join(import.meta.dirname, '..')
const engine = programsEngine()
for (const path of globSync('tests/fixtures/program-checks/*.check.json', { cwd: root }).sort()) {
  const file = parseCheckFile(readFileSync(join(root, path), 'utf8'))
  if (!file.answeredBy.script.endsWith('combine.py')) continue
  for (const check of file.checks)
    it.each([32, 100])(
      `${check.name} in ${path.split('/').at(-1)} with tiles of %i`,
      async (tile) => {
        const { problems, summary } = await runCheck(engine, file, check, root, { tile })
        expect(problems, summary).toEqual([])
      },
    )
}
