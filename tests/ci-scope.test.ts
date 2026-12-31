import { dirname } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { jobs } from '../scripts/ci-jobs.ts'
import { verifiedMerge } from '../scripts/ci-reuse.ts'
import {
  formats,
  globalChange,
  imports,
  otherChecks,
  select,
  settings,
  unchangedFolders,
  wasmFormats,
} from '../scripts/ci-select.ts'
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
  })
  it('selects the other checks for the files that they use', () => {
    const checks = (path: string) => [...otherChecks([path]).reasons.keys()]
    for (const path of ['docs/pdf.md', 'src/svg/layers.ts', 'benchmark/README.md'])
      expect(checks(path)).toEqual([])
    // The tools for agents draw and search PDF pages.
    expect(checks('src/readers/pdf/pages.ts')).toEqual(['Integrations'])
    // They open scientific files too, but one of these readers alone does not select the check.
    // The nightly run, a tag, and the new sizes in a release do.
    expect(checks('src/scientific/readers/gsf.ts')).not.toContain('Integrations')
    expect(checks('benchmark/generated/package-metrics.json')).toEqual(['Integrations'])
    expect(otherChecks([], 'Full run').integrations).toBe(true)
    expect(checks('src/codecs/webp-lossless.ts')).toEqual([
      'Imazen webp',
      'Imazen tiff',
      'Imazen WASM webp',
      'JPEG XL smoke',
    ])
    expect(checks('src/accelerator-entries/png-codec.wasm')).toEqual(['Imazen WASM png'])
    expect(checks('package.json#corpus:imazen:wasm')).toHaveLength(wasmFormats.length)
    expect(checks('packages/vite/src/index.ts')).toEqual(['Integrations'])
    expect(checks('scripts/build-cdn.ts')).toEqual(['Package on Node 22 and 24', 'Integrations'])
    expect(checks('benchmark/viewers/package-lock.json')).toEqual(['Benchmark types'])
    expect(checks('src/codecs/jpegxl-bitstream.ts')).toContain('JPEG XL smoke')
    expect(otherChecks(['src/errors.ts'])).toMatchObject({
      formats,
      wasmFormats,
      smoke: true,
      integrations: true,
      lanes: true,
      site: true,
      pack: false,
    })
  })
  it('finds the same imports as esbuild', async () => {
    const entries = ['src/node-image.ts', ...formats.map((name) => `src/codecs/${name}.ts`)]
    entries[entries.indexOf('src/codecs/heic.ts')] = 'src/codec-entries/experimental/heic.ts'
    const { metafile } = await build({
      entryPoints: entries,
      bundle: true,
      write: false,
      metafile: true,
      outdir: 'out',
      platform: 'node',
      loader: { '.wasm': 'empty' },
      external: ['./inspect/*', './convert/*'],
      logLevel: 'error',
    })
    for (const entry of entries) {
      const used = new Set([entry])
      for (const file of used)
        for (const { path, kind, external } of metafile.inputs[file]?.imports ?? [])
          if (!external && (kind !== 'dynamic-import' || dirname(path) === dirname(file)))
            used.add(path)
      expect(used.size).toBeGreaterThan(5)
      expect(imports([entry])).toEqual(expect.arrayContaining([...used]))
    }
  })
  it('runs everything after a change of a dependency, the compiler or this selection', () => {
    expect(settings('package.json', '{"scripts":{"build":"a","bench":"b"},"version":"1"}')).toEqual(
      { scripts: ['a', undefined, undefined, undefined] },
    )
    expect(
      settings(
        'package-lock.json',
        '{"packages":{"":{"version":"2"},"packages/a":{"version":"1"},"node_modules/a":{"version":"1"}}}',
      ),
    ).toEqual({ packages: { '': {}, 'packages/a': {}, 'node_modules/a': { version: '1' } } })
    expect(() => settings('package-lock.json', '{}')).toThrow()
    for (const file of [
      'tsconfig.json',
      '.nvmrc',
      'scripts/ci-record.ts',
      '.github/workflows/ci.yml',
    ])
      expect(globalChange(file, '')).toBe(true)
    // The records of the tests and the lists of the other checks have these files.
    for (const file of [
      'vitest.config.ts',
      'playwright.config.ts',
      'scripts/test-durations.json',
      '.github/workflows/imazen-corpus.yml',
    ])
      expect(globalChange(file, '')).toBe(false)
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
  it('counts the whole time of a long browser spec and starts WebKit first', () => {
    const times = { long: 600_000, a: 300_000, b: 300_000, c: 300_000, d: 300_000 }
    const checks = Object.fromEntries(
      Object.entries(times).map(([name, ms]) => {
        const file = `browser-tests/${name}.pw.ts`
        return [`webkit:${file}`, { reads: [file], ms }]
      }),
    )
    const chromium = 'chromium:browser-tests/a.pw.ts'
    const { browser } = jobs([chromium, ...Object.keys(checks)], { ...store, checks }, false)
    // 1,800 seconds of tests on four workers need two jobs of 225 seconds.
    expect(browser.map(({ browser, files }) => [browser, files.length])).toEqual([
      ['webkit', 2],
      ['webkit', 3],
      ['chromium', 1],
    ])
    expect(browser[0]?.files).toContain('long.pw.ts')
  })
  it('leaves only unchanged test and benchmark folders out of the scan of a pull request', () => {
    expect(unchangedFolders(['src/image.ts'])).toEqual(['tests', 'browser-tests', 'benchmark'])
    expect(unchangedFolders(['tests/png.test.ts', 'benchmarks.md'])).toEqual([
      'browser-tests',
      'benchmark',
    ])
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
