import { describe, expect, it } from 'vitest'
import { jobs } from '../scripts/ci-jobs.ts'
import { verifiedMerge } from '../scripts/ci-reuse.ts'
import { globalChange, otherChecks, select, settings } from '../scripts/ci-select.ts'
import { decode, encode, inventory } from '../scripts/ci-store.ts'

describe('CI on pull requests and pushes', () => {
  const names = ['a.test.ts', 'b.test.ts']
  const store = {
    commit: 'a'.repeat(40),
    checks: {
      'a.test.ts': { reads: ['a.test.ts', 'src/a.ts', 'fixtures/'], ms: 100 },
      'b.test.ts': { reads: ['b.test.ts', 'glob:docs/**/*.md'], ms: 200 },
    },
  }
  it('selects exact paths, directory changes, searches and new checks', () => {
    expect(select(names, store, ['src/a.ts']).saved).toBe(200)
    expect(select(names, store, ['fixtures/sub/added']).skipped).toEqual(['b.test.ts'])
    expect(select([...names, 'c.test.ts'], store, ['docs/guide.md']).skipped).toEqual(['a.test.ts'])
    expect(select(names, undefined, []).skipped).toEqual([])
    expect(select(names, store, [], 'full').skipped).toEqual([])
    expect(otherChecks(['src/readers/pdf/file.ts']).formats).toEqual([])
    expect(otherChecks(['docs/ci.md']).pack).toBe(false)
    expect(otherChecks(['docs/locate.md']).pack).toBe(true)
  })
  it('keeps dependency versions and ignores only package versions and scripts', () => {
    expect(settings('package.json', '{"scripts":{"build":"a"},"version":"1"}')).toEqual({})
    expect(
      settings('package-lock.json', '{"packages":{"":{"version":"2"},"a":{"version":"1"}}}'),
    ).toEqual({ packages: { '': {}, a: { version: '1' } } })
    expect(() => settings('package-lock.json', '{}')).toThrow()
    for (const file of [
      'tsconfig.json',
      '.nvmrc',
      'vitest.config.ts',
      'playwright.config.ts',
      'scripts/ci-record.ts',
    ])
      expect(globalChange(file, '')).toBe(true)
    expect(otherChecks(['src/codecs/jpegxl-bitstream.ts']).formats).toEqual([])
    expect(otherChecks(['src/codecs/jpeg.ts']).formats).toContain('jpeg')
  })
  it('rejects damaged records', () => {
    const data = encode(store)
    expect(decode(data)).toEqual(store)
    let seed = 903
    for (let i = 0; i < 500; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const index = seed % data.length
      const damage = `${data.slice(0, index)}!${data.slice(index + 1)}`
      expect(() => decode(damage)).toThrow()
    }
  })
  it('schedules supported browsers and older runtimes only once', () => {
    const checks = inventory([...names, 'browser-tests/benchmark.pw.ts', 'browser-tests/pdf.pw.ts'])
    const { node, browser } = jobs(checks, store, true)
    expect(node.map((job) => job.version)).toEqual([26, 22, 24])
    expect(browser.flatMap((job) => job.files).sort()).toEqual([
      'benchmark.pw.ts',
      'pdf.pw.ts',
      'pdf.pw.ts',
      'pdf.pw.ts',
    ])
    expect(jobs([], undefined, false)).toEqual({ node: [], browser: [] })
  })
  it('only reuses the exact successful PR merge, including both parents', async () => {
    const base = '1'.repeat(40)
    const head = '2'.repeat(40)
    const tree = '3'.repeat(40)
    const sha = '4'.repeat(40)
    const run = {
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      head_sha: head,
      status: 'completed',
      conclusion: 'success',
      display_title: `PR #74 [${sha}] Contributor title`,
    }
    const merge = { sha, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] }
    const check = (runs: unknown, commit: unknown) =>
      verifiedMerge(base, head, tree, async (path) => {
        if (path === `git/commits/${sha}`) return commit
        expect(path).toBe(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}`)
        return { workflow_runs: runs }
      })
    expect(await check([run], merge)).toBe(true)
    for (const change of [
      { conclusion: 'failure' },
      { conclusion: 'cancelled' },
      { status: 'in_progress' },
      { head_sha: base },
      { display_title: `Spoof PR #74 [${sha}]` },
      { event: 'push' },
      { path: 'other.yml' },
    ])
      expect(await check([{ ...run, ...change }, run], merge)).toBe(false)
    for (const change of [
      { sha: head },
      { tree: { sha: base } },
      { parents: [{ sha: base }] },
      { parents: [{ sha: tree }, { sha: head }] },
      { parents: [{ sha: base }, { sha: tree }] },
    ])
      expect(await check([run], { ...merge, ...change })).toBe(false)
    expect(await check([], merge)).toBe(false)
    expect(await check([run], null)).toBe(false)
  })
})
