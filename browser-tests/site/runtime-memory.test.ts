import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readResult } from '../../benchmark/isolates/result.ts'

test('records a checked run reproducibly and rejects incomplete trials before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-page-'))
  const output = join(dir, 'recorded.json')
  const input = join(dir, 'sample.json')
  const run = readResult(JSON.parse(readFileSync('benchmark/isolates/site.json', 'utf8')))
  assert(run.label)
  const command = ['docs-astro/src/data/write-runtime-memory.ts', input, run.label, output]
  const write = () => execFileSync(process.execPath, command, { stdio: 'pipe' })
  writeFileSync(input, JSON.stringify(run))
  write()
  const first = readFileSync(output, 'utf8')
  const recorded = readResult(JSON.parse(first))
  assert.deepEqual(recorded.rows, run.rows)
  assert.equal(recorded.configuration?.commit, run.label)
  assert.equal(recorded.configuration?.created, run.configuration?.created)
  assert.equal(
    recorded.configuration?.command,
    `npm run bench:isolates -- --jobs cite --modes agent,binding --trials 1 --calls 2 --label ${run.label} --out "$TMPDIR/sample.json"`,
  )
  write()
  assert.equal(readFileSync(output, 'utf8'), first)
  run.rows.pop()
  writeFileSync(input, JSON.stringify(run))
  assert.throws(write, /complete run/)
  assert.equal(readFileSync(output, 'utf8'), first)
})
