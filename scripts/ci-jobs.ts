import { matchesGlob } from 'node:path'
import { browserFiles } from './browser-files.ts'
import { formats, wasmFormats } from './ci-select.ts'
import { browsers, type Store } from './ci-store.ts'
import { balanceFiles, duration } from './test-schedule.ts'

// Leave about 40 seconds for checkout, install and setup. Long individual files
// get their own worker. Never split a file between recordings.
export function distribute(files: string[], workers: number, estimate: (path: string) => number) {
  if (!files.length) return []
  const limit = 200000
  const total = files.reduce((sum, file) => sum + Math.min(limit, estimate(file)), 0)
  let count = Math.max(1, Math.ceil(total / workers / limit))
  while (true) {
    const shards = balanceFiles(files, count, workers, (file) => Math.min(limit, estimate(file)))
    if (shards.every((shard) => shard.wallMs <= limit) || count === files.length)
      return shards.map((shard) => shard.files)
    count++
  }
}

export function jobs(selected: string[], store: Store | undefined, older: boolean) {
  const tests = selected.filter((file) => !file.includes(':'))
  const shards = distribute(tests, 3, (file) => duration(file) || store?.checks[file]?.ms || 3000)
  const node = (older ? [26, 22, 24] : [26]).flatMap((version) =>
    shards.map((files, index) => ({
      version,
      shard: index + 1,
      files,
    })),
  )
  // Use the previous suite sizes until the first complete list of timings arrives.
  const defaults = browserShards(
    ciPlan([]).matrix,
    process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1',
  )
  const browser = browsers.flatMap((browser) => {
    const specs = selected
      .filter((name) => name.startsWith(`${browser}:`))
      .map((name) => name.slice(browser.length + 1))
    const suites = defaults.filter((job) => job.browser === browser && job.shard === 1)
    return suites.flatMap(({ suite, total }) => {
      const { testMatch, testIgnore } = browserFiles(suite)
      const files = specs.filter(
        (file) =>
          testMatch.some((g) => matchesGlob(file, g)) &&
          !testIgnore.some((g) => matchesGlob(file, g)),
      )
      // PR 117 took about five minutes per compatibility job with four workers
      // and roughly 180 specs across those jobs in each browser.
      const unknown = suite === 'compatibility' ? Math.ceil((total * 300000 * 4) / 180) : 210000
      const estimate = (file: string) => store?.checks[`${browser}:${file}`]?.ms || unknown
      return distribute(files, suite === 'photos' ? 1 : 4, estimate).map((paths, index) => ({
        browser,
        suite,
        shard: index + 1,
        files: paths.map((p) => p.slice('browser-tests/'.length)),
      }))
    })
  })
  return { node, browser }
}

// Suite defaults for callers without timings. Recorded jobs use the per-file schedule.
export function ciPlan(specs: string[]) {
  const suites = specs.length ? ['changed'] : ['compatibility', 'pipeline', 'photos']
  return {
    formats,
    wasmFormats,
    matrix: suites.flatMap((suite) => browsers.map((browser) => ({ browser, suite }))),
  }
}
export function browserShards(
  matrix: readonly { browser: string; suite: string }[],
  exhaustive: boolean,
) {
  return matrix.flatMap(({ browser, suite }) => {
    // The compact photos fit alongside the pipeline. Only combine jobs when
    // both suites were selected for the same browser.
    if (!exhaustive && (suite === 'photos' || suite === 'pipeline')) {
      const other = suite === 'photos' ? 'pipeline' : 'photos'
      if (matrix.some((job) => job.browser === browser && job.suite === other)) {
        if (suite === 'photos') return []
        suite = 'jpegxl'
      }
    }
    const total =
      suite === 'compatibility' && browser === 'webkit'
        ? 3
        : suite === 'compatibility' || suite === 'pipeline' || suite === 'jpegxl'
          ? 2
          : 1
    return Array.from({ length: total }, (_, index) => ({
      browser,
      suite,
      shard: index + 1,
      total,
    }))
  })
}
