import { appendFileSync, readFileSync } from 'node:fs'
import { jobs } from './ci-jobs.ts'
import { canReuseChecks } from './ci-reuse.ts'
import {
  changedScripts,
  changes,
  globalChange,
  otherChecks,
  select,
  unchangedFolders,
} from './ci-select.ts'
import { currentTests, decode, git, inventory, type Store } from './ci-store.ts'

function plan() {
  const names = currentTests()
  let store: Store | undefined
  let paths: string[] = []
  let full: string | undefined
  try {
    store = decode(readFileSync(process.argv[2] ?? '.ci/store.json', 'utf8'))
    // The two commits can be on different branches. Only the difference of their files counts.
    const previous = inventory(git('ls-tree', '-rz', '--name-only', store.commit).split('\0'))
    if (previous.some((name) => !store?.checks[name])) throw new Error('Missing check in store')
    paths = changes(store.commit)
    full = paths.find((path) => globalChange(path, store?.commit ?? ''))
    if (paths.includes('package.json')) paths.push(...changedScripts(store.commit))
  } catch (error) {
    console.warn('Running all checks.', String(error))
    store = undefined
    full = 'No usable store'
  }
  if (process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1') full = 'Full run'
  if (paths.some((path) => path.includes('\uFFFD'))) full = 'Unknown path encoding'
  let selection: ReturnType<typeof select>
  try {
    selection = select(names, store, paths, full)
  } catch {
    full = 'Cannot match a recorded path'
    selection = select(names, undefined, [], full)
  }
  const other = otherChecks(paths, full)
  const selected = [...selection.reasons.keys()]
  const older =
    Boolean(full) || paths.some((path) => /^(?:src\/|tests\/|package\.json$)/u.test(path))
  const { node, browser } = jobs(selected, store, older)
  // CodeQL has no recorded inputs. Compare with the pull request's base or the previous push.
  let sources = paths
  try {
    if (process.env.BASE_SHA) sources = changes(process.env.BASE_SHA)
    else if (process.env.GITHUB_EVENT_NAME) sources = ['nightly.ts']
  } catch {
    sources = ['unknown.ts']
  }
  const codeFile = sources.find((path) => /\.(?:[cm]?[jt]sx?|astro)$|\/codeql\.yml$/u.test(path))
  const { reasons, skipped, ...flags } = other
  // A pull request reports only alerts in its own lines. So leave out tests and benchmarks that it
  // does not change. Main and the nightly run scan everything.
  const unchanged =
    process.env.GITHUB_EVENT_NAME === 'pull_request' ? unchangedFolders(sources) : []
  if (codeFile) reasons.set('CodeQL', codeFile)
  else skipped.push('CodeQL')
  const markdownName = (s: string) => s.replaceAll(/[<>&`\r\n]/gu, '_')
  const report = [
    '## Selected checks',
    `Base commit ${store?.commit ?? 'unavailable'}. Always check generated files, types, style and docs.`,
    ...[...selection.reasons, ...reasons].map(
      ([name, why]) => `- \`${markdownName(name)}\` reads \`${markdownName(why)}\``,
    ),
    '',
    `Skipped ${selection.skipped.length} test files. Saved about ${Math.round(selection.saved / 60000)} minutes of test time across workers.`,
    '<details><summary>Skipped checks</summary>',
    '',
    ...[...selection.skipped, ...skipped].map((name) => `- \`${markdownName(name)}\``),
    '</details>',
    '',
  ].join('\n')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report)
  else console.log(report)
  return {
    node,
    browser,
    selected,
    codeql: Boolean(codeFile),
    codeqlIgnore: unchanged,
    full: Boolean(full),
    ...flags,
  }
}

if (import.meta.main) {
  const result = plan()
  const reused = !result.full && (await canReuseChecks())
  if (reused) {
    // Only the primary Node runtime and browser specs need fresh records.
    result.node = result.node.filter((job) => job.version === 26)
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '\nReusing package checks on older Node versions, integrations, benchmark types and the demo smoke test from the verified pull request.\n',
      )
  }
  if (process.env.GITHUB_OUTPUT)
    for (const [key, value] of Object.entries({ ...result, reused })) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${JSON.stringify(value)}\n`)
    }
}
