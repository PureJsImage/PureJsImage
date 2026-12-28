import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readResult } from '../benchmark/isolates/result.ts'

it('records a checked run reproducibly and rejects incomplete trials before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-page-'))
  const output = join(dir, 'recorded.json')
  const input = join(dir, 'sample.json')
  const run = readResult(JSON.parse(readFileSync('benchmark/isolates/site.json', 'utf8')))
  if (!run.label) throw new Error('The sample run has no label')
  const command = ['docs-astro/src/data/write-runtime-memory.ts', input, run.label, output]
  const write = () => execFileSync(process.execPath, command, { stdio: 'pipe' })
  writeFileSync(input, JSON.stringify(run))
  write()
  const first = readFileSync(output, 'utf8')
  const recorded = readResult(JSON.parse(first))
  expect(recorded.rows).toEqual(run.rows)
  expect(recorded.configuration?.commit).toBe(run.label)
  expect(recorded.configuration?.created).toBe(run.configuration?.created)
  expect(recorded.configuration?.command).toBe(
    `npm run bench:isolates -- --jobs cite --modes agent,binding --trials 1 --calls 2 --label ${run.label} --out "$TMPDIR/sample.json"`,
  )
  write()
  expect(readFileSync(output, 'utf8')).toBe(first)
  run.rows.pop()
  writeFileSync(input, JSON.stringify(run))
  expect(write).toThrow(/complete run/)
  expect(readFileSync(output, 'utf8')).toBe(first)
})
