// node scripts/pin-sandboxes.ts 0.31.0
// Run this after npm has the version. It writes the version and its hash into the files for
// sandbox hosts and their guide. A hash exists only after publishing, so release:prepare cannot.
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

process.chdir(resolve(import.meta.dirname, '..'))
const [version = '', ...extra] = process.argv.slice(2)
if (extra.length || !/^\d+\.\d+\.\d+$/u.test(version))
  throw new Error('Usage: node scripts/pin-sandboxes.ts 0.31.0')

const response = await fetch(`https://registry.npmjs.org/purejsimage/${version}`)
if (!response.ok) throw new Error(`npm answered ${response.status} for purejsimage ${version}`)
const published: unknown = await response.json()
const dist =
  published && typeof published === 'object' && 'dist' in published ? published.dist : undefined
const integrity = dist && typeof dist === 'object' && 'integrity' in dist ? dist.integrity : ''
const hash = typeof integrity === 'string' ? /^sha512-([\w+/]{86}==)$/u.exec(integrity)?.[1] : ''
if (!hash) throw new Error(`npm has no SHA-512 hash for purejsimage ${version}`)

const script = readFileSync('sandboxes/install.sh', 'utf8')
const old = /^version=(.+)\nintegrity=sha512-(.+)$/mu.exec(script)
if (!old?.[1] || !old[2]) throw new Error('sandboxes/install.sh has no version and integrity')
const hex = (base64: string) => Buffer.from(base64, 'base64').toString('hex')
const changes = [
  [old[1], version],
  [old[2], hash],
  [hex(old[2]), hex(hash)],
] as const
const files = globSync('sandboxes/**/*', { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
for (const path of [...files, 'docs/offline-install.md']) {
  const text = readFileSync(path, 'utf8')
  const next = changes.reduce((all, [from, to]) => all.replaceAll(from, to), text)
  if (next === text) continue
  writeFileSync(path, next)
  console.log(path)
}
