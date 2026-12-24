// npm run integrations:status
// Compares the packed integrations with npm and says which ones need a release. An integration
// gets new versions of the core without one, so most releases of the core need none.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const packed = resolve('.tmp/integrations')
const temporary = mkdtempSync(join(tmpdir(), 'integration-status-'))

/** A hash for each file in a tarball, by path. */
function contents(tarball: string) {
  const list = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
  return new Map(
    list
      .split('\n')
      .filter((path) => path && !path.endsWith('/'))
      .map((path) => {
        const bytes = execFileSync('tar', ['-xzOf', tarball, path], { maxBuffer: 1 << 26 })
        return [path, createHash('sha256').update(bytes).digest('hex')]
      }),
  )
}

/** The version that npm has as latest, or nothing for a new package. */
async function published(name: string) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`)
  if (response.status === 404) return
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`)
  const value: unknown = await response.json()
  if (value && typeof value === 'object' && 'version' in value && typeof value.version === 'string')
    return value.version
  throw new Error(`npm has no version for ${name}`)
}

try {
  for (const path of globSync('packages/*/package.json').sort()) {
    const pkg: { name: string; version: string } = JSON.parse(readFileSync(path, 'utf8'))
    const file = `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`
    const latest = await published(pkg.name)
    const say = (words: string) => console.log(`${pkg.name} ${pkg.version}: ${words}`)
    if (!latest) {
      say('new, publish it')
    } else if (latest !== pkg.version) {
      say(`publish it, npm has ${latest}`)
    } else {
      const options = ['pack', `${pkg.name}@${latest}`, '--silent', '--ignore-scripts']
      execFileSync('npm', [...options, '--pack-destination', temporary])
      const [ours, theirs] = [packed, temporary].map((folder) => contents(join(folder, file)))
      const paths = new Set([...(ours?.keys() ?? []), ...(theirs?.keys() ?? [])])
      const changed = [...paths].filter((name) => ours?.get(name) !== theirs?.get(name))
      if (changed.length)
        say(`changed since npm got it, raise the version (${changed.sort().join(', ')})`)
      else say('nothing to do')
    }
  }
} finally {
  rmSync(temporary, { recursive: true })
}
