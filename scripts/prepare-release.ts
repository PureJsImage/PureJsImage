// npm run release:prepare -- 0.30.0
// Writes everything that a new version changes and regenerates the reports that name it. The
// website and the guides read the version from package.json. This never commits, tags or publishes.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import tiffReport from '../benchmark/results/tiff-competitor-conformance.json' with { type: 'json' }
import packageJson from '../package.json' with { type: 'json' }
import { isPlan, readProse, releasedText, waitingLines } from './release-wording.ts'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const old = packageJson.version
const [version = '', ...extra] = process.argv.slice(2)
const parts = (value: string) => value.split('.').map(Number)
const [major = 0, minor = 0, patch = 0] = parts(version)
const [oldMajor = 0, oldMinor = 0, oldPatch = 0] = parts(old)
if (extra.length || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version))
  throw new Error('Usage: npm run release:prepare -- 0.30.0')
if ((major - oldMajor || minor - oldMinor || patch - oldPatch) <= 0)
  throw new Error(`${version} must be newer than ${old}`)
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' })
if (git('status', '--porcelain')) throw new Error('Commit or put away your changes first')

const now = new Date()
const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  .map((part) => String(part).padStart(2, '0'))
  .join('-')

/** Replace text that must occur, so that a changed file stops the release instead of being skipped. */
const edit = (path: string, changes: readonly (readonly [string | RegExp, string])[]) => {
  let text = readFileSync(path, 'utf8')
  for (const [from, to] of changes) {
    if (typeof from === 'string' ? !text.includes(from) : !from.test(text))
      throw new Error(`${path} has no ${from}`)
    text = text.replace(from, () => to)
  }
  writeFileSync(path, text)
}

// A guide must not say that a call is missing from the version that has it.
const left = [...readProse()].flatMap(([path, text]) =>
  isPlan(path)
    ? []
    : waitingLines(releasedText(text, old, version)).map((line) => `  ${path}:${line}`),
)
if (left.length)
  throw new Error(`These lines would be wrong once ${version} is on npm:\n${left.join('\n')}`)

// The changelog comes first: without entries there is nothing to release.
const changelog = readFileSync('CHANGELOG.md', 'utf8')
if (!/^## \[Unreleased\]\n+(?!## \[)\S/mu.test(changelog))
  throw new Error('CHANGELOG.md has no entries under [Unreleased]')
const compare = 'https://github.com/PureJsImage/PureJsImage/compare'
edit('CHANGELOG.md', [
  ['## [Unreleased]\n', `## [Unreleased]\n\n## [${version}] - ${date}\n`],
  [
    `[Unreleased]: ${compare}/v${old}...HEAD`,
    `[${version}]: ${compare}/v${old}...v${version}\n[Unreleased]: ${compare}/v${version}...HEAD`,
  ],
])

// Save the reference of the last release under its own address while package.json still names it.
const { methods, pageFor } = await import('../docs-astro/src/data/docs/catalog.ts')
const { pageMarkdown, reference } = await import('../docs-astro/src/data/docs/markdown.ts')
const { previousVersions } = await import('../docs-astro/src/data/docs/version.ts')
const files = {
  'api.md': methods
    .filter((method) => !method.unreleased)
    .map((method) => pageMarkdown(pageFor(method), true))
    .join('\n---\n\n'),
  'index.json': JSON.stringify(reference(true)),
}
// The text of an old method can mention something that only the new version has.
const { exports }: { exports: object } = JSON.parse(git('show', `v${old}:package.json`))
const patterns = Object.keys(exports).map((path) => path.replace('.', 'purejsimage').split('*'))
for (const [name, text] of Object.entries(files))
  for (const [path] of text.matchAll(/(?<=['`])purejsimage\/[\w/-]+(?=['`])/gu))
    if (
      !patterns.some(([start = '', end]) =>
        end === undefined ? path === start : path.startsWith(start) && path.endsWith(end),
      )
    )
      throw new Error(`${name} of ${old} names ${path}, which ${old} does not have`)
const folder = join('docs-astro/public/docs/v', old)
mkdirSync(folder)
const digests: Record<string, string> = {}
for (const [name, text] of Object.entries(files)) {
  writeFileSync(join(folder, name), text)
  digests[name] = createHash('sha256').update(text).digest('hex')
}
writeFileSync(
  'docs-astro/src/data/docs/previous-versions.json',
  `${JSON.stringify({ ...previousVersions, [old]: digests }, null, 2)}\n`,
)

// Methods and sentences that waited for this release.
for (const [path, text] of readProse()) {
  const released = releasedText(text, old, version)
  if (released !== text) writeFileSync(path, released)
}
// The blog post about this version gets the day of the release.
const post = `docs-astro/src/pages/blog/purejsimage-${major}-${minor}.astro`
if (patch === 0 && existsSync(post))
  edit(post, [
    [/datePublished: '[^']+'/u, `datePublished: '${date}'`],
    [
      /(?<=PureJsImage blog<\/a> · )[A-Z][a-z]+ \d+, \d+/u,
      now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
    ],
  ])

const run = (command: string, ...args: string[]) => {
  console.log(`\n> ${command} ${args.join(' ')}`)
  execFileSync(command, args, { stdio: 'inherit' })
}
run('npm', 'version', version, '--no-git-tag-version', '--ignore-scripts', '--workspaces=false')
edit('CITATION.cff', [
  [`version: "${old}"`, `version: "${version}"`],
  [/^date-released: .+$/mu, `date-released: "${date}"`],
  [`/v/${old}"`, `/v/${version}"`],
])
edit('codemeta.json', [
  [`purejsimage-${old}.tgz`, `purejsimage-${version}.tgz`],
  [`/v/${old}"`, `/v/${version}"`],
  [`"version": "${old}"`, `"version": "${version}"`],
  [/"datePublished": "[^"]+"/u, `"datePublished": "${date}"`],
  [`/releases/tag/v${old}"`, `/releases/tag/v${version}"`],
])
edit('examples/jpeg-upload/package.json', [
  [`"purejsimage": "${old}"`, `"purejsimage": "${version}"`],
])

// These name the version or contain the changed files.
// Later versions must run the programs of this one.
run('node', 'scripts/saved-programs.ts')
run('npx', 'biome', 'format', '--write', 'tests/fixtures/saved-programs')
run('npm', 'run', 'measurement:build-id')
// The citations on the website name the version that made them. This needs Tesseract.
run('node', 'scripts/lamp-samples.ts')
run('npm', 'run', 'capabilities:generate')
run('npm', 'run', 'comparison:generate')
run('npm', 'run', 'size')
// Not documentation:write, which also needs the raw benchmark results of the last measurement.
run('node', 'scripts/render-documentation.ts', '--write')
run('npx', 'biome', 'format', '--write', 'docs-astro/src/data/documentation-data.json')

console.log(`\nPrepared ${version}. Nothing is committed.\n`)
console.log(git('diff', '--stat', 'HEAD'))
const measured = tiffReport.purejsimage.gitCommit
const tiff = git('diff', '--stat', measured, 'HEAD', '--', 'src/codecs')
if (tiff)
  console.log(
    `The codecs changed since the TIFF comparison at ${measured.slice(0, 7)}. If TIFF results can differ, run npm run corpus:tiff:competitors and npm run comparison:generate.\n`,
  )
console.log('Next: npm run check:full, then follow .agents/skills/release-purejsimage/SKILL.md')
