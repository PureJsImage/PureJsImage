import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type Check, type CheckFile, parseCheckFile, runCheck } from './support/programs/checks.ts'
import { programsEngine } from './support/programs/programs-engine.ts'

// Other software answered these programs. CI only compares. See scripts/program-checks/make.py.
const root = join(import.meta.dirname, '..')
const files = globSync('tests/fixtures/program-checks/*.check.json', { cwd: root }).sort()
const checks = files.flatMap((path) => {
  const file = parseCheckFile(readFileSync(join(root, path), 'utf8'))
  return file.checks.map((check): [string, CheckFile, Check] => [
    `${path.slice(path.lastIndexOf('/') + 1, -'.check.json'.length)} ${check.name}`,
    file,
    check,
  ])
})
const engine = programsEngine()

it('has the checks', () => {
  for (const path of files)
    expect(readFileSync(join(root, path), 'utf8'), path).not.toMatch(/"rules"\s*:/u)
  expect(checks.length).toBeGreaterThanOrEqual(25)
})

for (const [name, file, check] of checks)
  it(name, async () => {
    const { problems, summary } = await runCheck(engine, file, check, root)
    if (check.defect === undefined) return expect(problems, summary).toEqual([])
    expect(
      problems,
      `Defect ${check.defect} is fixed. Remove it from this check and from KNOWN in scripts/program-checks/make.py.`,
    ).not.toEqual([])
  })
