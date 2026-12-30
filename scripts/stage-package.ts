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

/** The package.json that npm packs. */
export async function packedManifest(): Promise<string> {
  const fields: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (typeof fields !== 'object' || fields === null) throw new Error('Invalid package.json')
  const kept = Object.entries(fields).filter(([name]) => !contributorFields.has(name))
  return `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`
}

/** Each packed text file and its source. */
export const packedFiles: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    ['README.md', 'LICENSE', ...packageJson.files]
      .filter((path) => path !== 'dist')
      .map((path) => [path, path]),
  ),
  'docs/main-picture.md': 'docs/main-picture.md',
  'docs/uploads.md': 'docs/uploads.md',
  // The AGENTS.md and CLAUDE.md in the repository root are rules for its contributors.
  'AGENTS.md': 'npm/AGENTS.md',
  'CLAUDE.md': 'npm/AGENTS.md',
  // `skills sync` and TanStack Intent look for skills in installed packages.
  ...Object.fromEntries(
    [
      'extract-pictures-from-pdf-with-purejsimage/SKILL.md',
      'find-and-compare-pictures-with-purejsimage/SKILL.md',
      'image-processing-with-purejsimage/SKILL.md',
      'image-processing-with-purejsimage/references/photos.md',
      'image-processing-with-purejsimage/references/samples.md',
    ].map((path) => [`skills/${path}`, `npm/skills/${path}`]),
  ),
}

/** Collect the built library, its guides and a short package.json. Run `npm run build` first. */
export async function stagePackage(): Promise<string> {
  await rm(stagedPackage, { recursive: true, force: true })
  await mkdir(stagedPackage, { recursive: true })
  for (const [name, source] of Object.entries({ ...packedFiles, dist: 'dist' }))
    await cp(join(root, source), join(stagedPackage, name), { recursive: true })
  await writeFile(join(stagedPackage, 'package.json'), await packedManifest())
  return stagedPackage
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await stagePackage()
