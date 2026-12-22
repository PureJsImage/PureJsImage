import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import packageJson from '../package.json' with { type: 'json' }

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** The folder that npm packs. The repository root is private and is never published. */
export const stagedPackage = join(root, '.tmp/package')

// Only contributors need these fields. They would hide the rest of the file from a reader.
const contributorFields = new Set([
  'private',
  'files',
  'scripts',
  'overrides',
  'devDependencies',
  'workspaces',
])

/** Collect the built library, its guides and a short package.json. Run `npm run build` first. */
export async function stagePackage(): Promise<string> {
  await rm(stagedPackage, { recursive: true, force: true })
  await mkdir(stagedPackage, { recursive: true })
  for (const path of ['README.md', 'LICENSE', ...packageJson.files]) {
    await cp(join(root, path), join(stagedPackage, path), { recursive: true })
  }
  const fields: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (typeof fields !== 'object' || fields === null) throw new Error('Invalid package.json')
  const kept = Object.entries(fields).filter(([name]) => !contributorFields.has(name))
  await writeFile(
    join(stagedPackage, 'package.json'),
    `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`,
  )
  return stagedPackage
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await stagePackage()
