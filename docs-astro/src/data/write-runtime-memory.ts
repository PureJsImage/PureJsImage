// Use --label COMMIT on a local checkout run. Older files need the commit as argument two.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { readResult } from '../../../benchmark/isolates/result.ts'
import { tasks } from '../scripts/runtime-memory.ts'

const [, , file, revision, output] = process.argv
assert(file, 'Pass the JSON file written by npm run bench:isolates.')
const result = readResult(JSON.parse(readFileSync(file, 'utf8')))
const commit = revision ?? result.label
assert(commit && /^[a-f0-9]{7,40}$/.test(commit), 'Supply the measured commit.')
assert(result.label === 'checkout' || result.label === commit, 'Use a checkout or a commit label.')
const config = result.configuration
assert(config && config.planned === result.rows.length, 'Expected a complete run.')
const { jobs, modes, trials, calls, instrument, created } = config
for (const field of ['cpu', 'arch', 'platform', 'kernel', 'node'])
  assert(typeof config[field] === 'string' && config[field], `Missing ${field}`)
assert(typeof created === 'string' && new Date(created).toISOString() === created, 'Invalid date.')
const list = /^[a-z0-9-]+(,[a-z0-9-]+)*$/
assert(
  typeof jobs === 'string' &&
    list.test(jobs) &&
    jobs !== 'stress' &&
    typeof modes === 'string' &&
    list.test(modes),
  'Invalid jobs or modes.',
)
assert(
  typeof instrument === 'boolean' &&
    typeof trials === 'number' &&
    Number.isSafeInteger(trials) &&
    trials > 0 &&
    typeof calls === 'number' &&
    Number.isSafeInteger(calls) &&
    calls > 0,
  'Invalid trial settings.',
)
const groups = new Map<string, Set<number>>()
for (const row of result.rows) {
  assert(
    row.settings?.source === 'checkout' && row.settings.build === 'candidate',
    'Use a single checkout.',
  )
  assert(
    jobs.split(',').includes(row.job) &&
      modes.split(',').includes(row.mode) &&
      row.trial >= 1 &&
      row.trial <= trials,
    'Row outside the run configuration.',
  )
  const key: string = JSON.stringify([row.job, row.mode, row.settings.limitMB, row.pass])
  const seen: Set<number> = groups.get(key) ?? new Set<number>()
  assert(!seen.has(row.trial), 'Duplicate trial.')
  seen.add(row.trial)
  groups.set(key, seen)
}
assert(
  [...groups.values()].every((group) => group.size === trials),
  'Incomplete trials.',
)
const rows = result.rows.filter((row) => tasks.some(([job]) => row.job === job))
assert(rows.length, 'No tasks for the memory page.')
const name = basename(file)
assert(/^[a-zA-Z0-9._-]+$/.test(name), 'Use a simple file name.')
const command = `npm run bench:isolates -- --jobs ${jobs} --modes ${modes} --trials ${trials} --calls ${calls}${instrument ? '' : ' --no-instrument'}${result.label === commit ? ` --label ${commit}` : ''} --out "$TMPDIR/${name}"`
const data = { ...result, configuration: { ...config, commit, command }, rows }
const input = JSON.stringify(data)
assert(
  rows.length <= 1000 && Buffer.byteLength(input) <= 2 * 1024 * 1024,
  'Use a smaller run so the download can be opened locally.',
)
const formatted = execFileSync(
  process.execPath,
  ['node_modules/@biomejs/biome/bin/biome', 'format', '--stdin-file-path=runtime-results.json'],
  { input, maxBuffer: 5 * 1024 * 1024 },
)
writeFileSync(output ?? new URL('./runtime-results.json', import.meta.url), formatted)
