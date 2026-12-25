// npm run release:status              which packages need a release
// npm run release:stage               give those to npm, where they wait for approval
// node scripts/release-packages.ts --out DIR    copy their tarballs, for the release workflow
//
// Compares the core and the integrations with npm by their contents. An integration gets new
// versions of the core without a release of its own, so most releases have one package.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { stagedPackage } from './stage-package.ts'

process.chdir(resolve(import.meta.dirname, '..'))
const packed = resolve('.tmp/integrations')
const [action = '--status', out = '', ...extra] = process.argv.slice(2)
const known = action === '--out' ? !!out : !out && (action === '--status' || action === '--stage')
if (!known || extra.length) throw new Error('Expected nothing, --stage or --out DIR')

interface Package {
  readonly name: string
  readonly version: string
}
const read = (path: string): Package => {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (value && typeof value === 'object' && 'name' in value && 'version' in value)
    if (typeof value.name === 'string' && typeof value.version === 'string')
      return { name: value.name, version: value.version }
  throw new Error(`${path} has no name and version`)
}
const fileOf = ({ name, version }: Package) =>
  `${name.replace('@', '').replace('/', '-')}-${version}.tgz`
const integrityOf = (path: string) =>
  `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}`

/** A hash for each file in a tarball, by path. */
function contents(tarball: string, folder: string) {
  mkdirSync(folder)
  execFileSync('tar', ['-xzf', tarball, '-C', folder])
  return new Map(
    globSync('**/*', { cwd: folder, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        return [path.slice(folder.length + 9), integrityOf(path)]
      }),
  )
}

/** The version that npm has as latest, or nothing for a new package. */
function published(name: string) {
  // `npm run --silent` also silences this npm, and then its reason is missing.
  const options = ['view', name, 'version', '--loglevel=error']
  const { status, stdout, stderr } = spawnSync('npm', options, { encoding: 'utf8' })
  if (status === 0) return stdout.trim()
  if (!stderr.includes('E404')) throw new Error(`npm has no answer for ${name}: ${stderr}`)
  return
}

/** Files that differ from the published version with the same number. */
function changes(pkg: Package, folder: string) {
  const options = ['pack', `${pkg.name}@${pkg.version}`, '--silent', '--ignore-scripts']
  execFileSync('npm', [...options, '--pack-destination', folder])
  const file = fileOf(pkg)
  const ours = contents(join(packed, file), join(folder, `${file}-ours`))
  const theirs = contents(join(folder, file), join(folder, `${file}-npm`))
  const paths = new Set([...ours.keys(), ...theirs.keys()])
  return [...paths].filter((path) => ours.get(path) !== theirs.get(path)).sort()
}

const core = read('package.json')
const options = ['--silent', '--ignore-scripts', '--pack-destination', packed]
execFileSync('npm', ['pack', stagedPackage, ...options])

const temporary = mkdtempSync(join(tmpdir(), 'release-packages-'))
const ready: { pkg: Package; isNew: boolean }[] = []
const unfinished: string[] = []
try {
  for (const pkg of [core, ...globSync('packages/!(shared)/package.json').sort().map(read)]) {
    const latest = published(pkg.name)
    const say = (words: string) => console.log(`${pkg.name} ${pkg.version}: ${words}`)
    if (latest !== pkg.version) {
      say(latest ? `needs a release, npm has ${latest}` : 'new on npm')
      ready.push({ pkg, isNew: !latest })
      continue
    }
    const changed = changes(pkg, temporary)
    if (!changed.length) say('nothing to do')
    else {
      const some = changed.slice(0, 5).join(', ')
      say(`changed, but npm has this version (${changed.length} files: ${some})`)
      // The core changes all the time on main. An integration without a new version is a mistake.
      if (pkg.name !== core.name) unfinished.push(pkg.name)
    }
  }
} finally {
  rmSync(temporary, { recursive: true })
}

if (action !== '--status') {
  if (unfinished.length) throw new Error(`Raise the version of ${unfinished.join(', ')} first`)
  if (action === '--out') mkdirSync(out, { recursive: true })
  const refused: string[] = []
  for (const { pkg, isNew } of ready) {
    const tarball = join(packed, fileOf(pkg))
    // npm lets a workflow stage a package only after the package exists.
    if (action === '--out' && isNew) {
      console.log(`::warning::Stage ${pkg.name} from your computer with npm run release:stage`)
      continue
    }
    console.log(`${pkg.name}@${pkg.version} ${integrityOf(tarball)}`)
    if (action === '--out') copyFileSync(tarball, join(out, fileOf(pkg)))
    else {
      const options = ['stage', 'publish', tarball, '--access', 'public']
      const { status } = spawnSync('npm', options, { stdio: 'inherit' })
      // npm also refuses a version that already waits there. The others still need their turn.
      if (status !== 0) refused.push(`${pkg.name}@${pkg.version}`)
    }
  }
  if (refused.length) {
    console.error(`npm did not take ${refused.join(', ')}. All others wait for approval.`)
    process.exitCode = 1
  }
}
