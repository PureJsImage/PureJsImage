import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'
import { browserFiles, chromiumOnly } from './browser-files.ts'
import { record } from './ci-reuse.ts'

export interface Reading {
  reads: string[]
  ms: number
}
export interface Store {
  commit: string
  checks: Record<string, Reading>
}
export const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd()
export const browsers = ['chromium', 'firefox', 'webkit']
export function inventory(paths: string[]) {
  const names: string[] = []
  for (const path of paths) {
    // The job that checks types and style always runs this test.
    if (path === 'tests/project-contract.test.ts') continue
    if (path.startsWith('browser-tests/') && path.endsWith('.pw.ts')) {
      if (browserFiles().testIgnore.some((glob) => matchesGlob(path, glob))) continue
      for (const browser of browsers) {
        if (browser !== 'chromium' && chromiumOnly.some((glob) => matchesGlob(path, glob))) continue
        names.push(`${browser}:${path}`)
      }
    } else if (
      /\.(test|spec)\.[cm]?[jt]sx?$/u.test(path) &&
      !path.startsWith('browser-tests/site/')
    )
      names.push(path)
  }
  return names
}
export const currentTests = () => inventory(git('ls-files', '-z').split('\0'))
function reading(value: unknown): value is Reading {
  return (
    record(value) &&
    typeof value.ms === 'number' &&
    Number.isSafeInteger(value.ms) &&
    value.ms >= 0 &&
    Array.isArray(value.reads) &&
    value.reads.length > 0 &&
    value.reads.every((item: unknown) => typeof item === 'string')
  )
}
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export function encode(store: Store) {
  return JSON.stringify({ ...store, digest: digest(store) })
}
export function decode(data: string): Store {
  const value: unknown = JSON.parse(data)
  if (
    !record(value) ||
    typeof value.commit !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(value.commit) ||
    !record(value.checks) ||
    digest({ commit: value.commit, checks: value.checks }) !== value.digest
  )
    throw new Error('Invalid check store')
  const checks: Record<string, Reading> = {}
  for (const [name, result] of Object.entries(value.checks)) {
    if (!reading(result) || !result.reads.includes(name.slice(name.indexOf(':') + 1)))
      throw new Error('Incomplete check record')
    checks[name] = result
  }
  if (!Object.keys(checks).length) throw new Error('Empty check store')
  return { commit: value.commit, checks }
}

export function merge(
  commit: string,
  names: string[],
  previous: Store | undefined,
  selected: string[],
  directory: string,
) {
  const fresh = new Map<string, { reads: Set<string>; ms: number }>()
  for (const file of readdirSync(directory)) {
    if (!file.endsWith('.json')) continue
    const row: unknown = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    if (!record(row) || typeof row.test !== 'string' || !reading(row))
      throw new Error('Invalid recorded check')
    const item = fresh.get(row.test) ?? { reads: new Set<string>(), ms: 0 }
    for (const path of row.reads) item.reads.add(path)
    const journal = join(directory, file.replace(/\.json$/u, '.log'))
    if (existsSync(journal)) {
      for (const line of readFileSync(journal, 'utf8').trimEnd().split('\n')) {
        // A killed process can leave half a line. Then its reads are unknown.
        item.reads.add(/^"[^"\\]*"$/u.test(line) ? line.slice(1, -1) : '/')
      }
    }
    item.ms += row.ms
    fresh.set(row.test, item)
  }
  const checks: Record<string, Reading> = {}
  const rerun = new Set(selected)
  for (const name of names) {
    const result = fresh.get(name)
    const old = previous?.checks[name]
    if (result?.ms) checks[name] = { reads: [...result.reads].sort(), ms: result.ms }
    else if (old && !rerun.has(name)) checks[name] = old
    else if (name.includes(':')) {
      // A whole spec may be disabled by test.skip before Playwright starts its fixtures.
      console.warn(`No requests for ${name}. Running it on every change.`)
      checks[name] = { reads: [name.slice(name.indexOf(':') + 1), '/'], ms: 1 }
    } else
      throw new Error(`Missing recording for ${name}. Keep the previous store and run full CI.`)
  }
  return { commit, checks }
}
if (import.meta.main) {
  const selected: unknown = JSON.parse(process.env.SELECTED ?? '')
  if (!Array.isArray(selected) || !selected.every((name: unknown) => typeof name === 'string'))
    throw new Error('Missing CI selection')
  const previous =
    process.env.FULL === 'true' ? undefined : decode(readFileSync('.ci/store.json', 'utf8'))
  const store = merge(git('rev-parse', 'HEAD'), currentTests(), previous, selected, '.ci/reads')
  const data = encode(store)
  decode(data)
  writeFileSync('.ci/store.json', data)
}
