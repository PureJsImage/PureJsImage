// node scripts/pin-sandboxes.ts 0.31.0
// Run this after npm has the version. It writes the version and its hash into the files for
// sandbox hosts and their guide. A hash exists only after publishing, so release:prepare cannot.
import { execFileSync } from 'node:child_process'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

process.chdir(resolve(import.meta.dirname, '..'))
const [version = '', ...extra] = process.argv.slice(2)
if (extra.length || !/^\d+\.\d+\.\d+$/u.test(version))
  throw new Error('Usage: node scripts/pin-sandboxes.ts 0.31.0')

const view = ['view', `purejsimage@${version}`, 'dist.integrity']
const integrity = execFileSync('npm', view, { encoding: 'utf8' }).trim()
const hash = /^sha512-([\w+/]{86}==)$/u.exec(integrity)?.[1]
if (!hash) throw new Error(`npm has no SHA-512 hash for purejsimage ${version}`)

const script = readFileSync('sandboxes/install.sh', 'utf8')
const old = /^version=(.+)\nintegrity=sha512-(.+)$/mu.exec(script)
if (!old?.[1] || !old[2]) throw new Error('sandboxes/install.sh has no version and integrity')
const hex = (base64: string) => Buffer.from(base64, 'base64').toString('hex')
const hashes = [
  [old[2], hash],
  [hex(old[2]), hex(hash)],
] as const
// The version of the package, a file name or a setting. A sentence such as "This needs version
// 0.31.0 or newer" stays.
const pinned = /(?<=purejsimage[@-]|^version=|"default": ")\d+\.\d+\.\d+/gmu
const files = globSync('sandboxes/**/*', { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
for (const path of [...files, 'docs/offline-install.md']) {
  const text = readFileSync(path, 'utf8')
  const next = hashes
    .reduce((all, [from, to]) => all.replaceAll(from, to), text)
    .replace(pinned, (found) => (found === old[1] ? version : found))
  if (next === text) continue
  writeFileSync(path, next)
  console.log(path)
}
