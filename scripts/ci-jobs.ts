import { matchesGlob } from 'node:path'
import { browserFiles } from './browser-files.ts'
import { browsers, type Store } from './ci-store.ts'
import { balanceFiles, duration } from './test-schedule.ts'

// Leave about 40 seconds for checkout, install and setup. Long individual files
// get their own worker. Never split a file between recordings.
export function distribute(files: string[], workers: number, estimate: (path: string) => number) {
  if (!files.length) return []
  const limit = 240000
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
  const exhaustive = process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1'
  const tests = selected.filter((file) => !file.includes(':'))
  // The store has times of the short inputs. The hints also cover the full-size ones.
  const recorded = (name: string) => store?.checks[name]?.ms ?? 0
  const shards = distribute(tests, 3, (file) =>
    exhaustive
      ? duration(file) || recorded(file) || 3000
      : recorded(file) || duration(file) || 3000,
  )
  const node = (older ? [26, 22, 24] : [26]).flatMap((version) =>
    shards.map((files, index) => ({ version, shard: index + 1, files })),
  )
  // The nightly run gives the original photos a job with one worker.
  const suites = exhaustive ? ['compatibility', 'pipeline', 'photos'] : ['compatibility', 'jpegxl']
  // WebKit is the slowest, so its jobs come first. GitHub runs only 20 jobs at the same time.
  const browser = browsers.toReversed().flatMap((browser) =>
    suites.flatMap((suite) => {
      const { testMatch, testIgnore } = browserFiles(suite)
      const files = selected
        .filter((name) => name.startsWith(`${browser}:`))
        .map((name) => name.slice(browser.length + 1))
        .filter(
          (file) =>
            testMatch.some((glob) => matchesGlob(file, glob)) &&
            !testIgnore.some((glob) => matchesGlob(file, glob)),
        )
      // Without a store, two compatibility jobs with four workers take about five minutes.
      const estimate = (file: string) =>
        recorded(`${browser}:${file}`) || (suite === 'compatibility' ? 13_000 : 210_000)
      // Playwright spreads the tests of one spec over the four workers of its job.
      const share = suite === 'photos' ? 1 : 4
      return distribute(files, 1, (file) => estimate(file) / share).map((paths, index) => ({
        browser,
        suite,
        shard: index + 1,
        files: paths.map((path) => path.slice('browser-tests/'.length)),
      }))
    }),
  )
  return { node, browser }
}
