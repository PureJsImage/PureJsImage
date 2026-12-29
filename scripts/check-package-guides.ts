import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { powerReport } from '../tests/helpers/merged-table.ts'
import { type GuideProgram, guideCommands, guidePrograms } from './package-guides.ts'

// The guides name these files.
const samples = {
  'galaxy.jpg': 'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'logo.png': 'tests/fixtures/apng/valid/rgba_8bit.png',
  'photo.jpg': 'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'hela-z.gsf': 'docs-astro/public/demo-data/scientific/hela/hela-z.gsf',
  'raman.wdf': 'tests/fixtures/scientific-containers/raman.wdf',
  'raman.json': 'examples/verified-measurements/raman.json',
  'ct-phantom.dcm': 'docs-astro/public/demo-data/scientific/ct-phantom.dcm',
  'colors.npy': 'tests/fixtures/arrays/colors.npy',
  'crop.jpg': 'docs-astro/public/demo-data/app/copies/crop.jpg',
  'crop.png': 'docs-astro/public/demo-data/app/copies/crop.jpg',
  'detail.jpg': 'docs-astro/public/demo-data/app/copies/crop.jpg',
  'before.jpg': 'docs-astro/public/demo-data/app/before.png',
  'after.png': 'docs-astro/public/demo-data/app/after.png',
  'scans/galaxy.jpg': 'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'scans/hela-z.gsf': 'docs-astro/public/demo-data/scientific/hela/hela-z.gsf',
  'photos/first.jpg': 'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'photos/second.jpg': 'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'photos-2025/A-104.jpg': 'docs-astro/public/demo-data/app/before.png',
  'photos-2026/A-104.jpg': 'docs-astro/public/demo-data/app/after.png',
  'manual-1.pdf': 'docs-astro/public/demo-data/app/pdf/sample.pdf',
  'manual-2.pdf': 'docs-astro/public/demo-data/app/pdf/sample.pdf',
  'report.pdf': 'docs-astro/public/demo-data/app/pdf/sample.pdf',
  'reports/fans-1.pdf': 'docs-astro/public/demo-data/app/cite/fans-1.pdf',
  'reports/fans-2.pdf': 'docs-astro/public/demo-data/app/cite/fans-2.pdf',
  'power.json': 'examples/evidence/fans.json',
  'papers/paper.pdf': 'docs-astro/public/demo-data/app/copies/paper.pdf',
}

// Enough of a page for an example that waits for a file from an input element.
const page = `
import { readFileSync } from 'node:fs'
const element = { files: [new File([readFileSync('galaxy.jpg')], 'galaxy.jpg')] }
globalThis.document = { querySelector: () => element }
await import('./program.js')
await element.onchange()
if (element.src && !element.src.startsWith('blob:')) throw new Error('No picture was shown')
process.exit()
`

async function runProgram(directory: string, { language, code, output, name }: GuideProgram) {
  let entry = join(directory, `program.m${language}`)
  await writeFile(entry, code)
  if (code.includes('document.')) {
    await build({
      absWorkingDir: directory,
      entryPoints: [entry],
      outfile: join(directory, 'program.js'),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      tsconfigRaw: {},
    })
    entry = join(directory, 'page.mjs')
    await writeFile(entry, page)
  }
  let printed: string
  try {
    printed = execFileSync(process.execPath, [entry], { cwd: directory, encoding: 'utf8' })
  } catch (error) {
    throw new Error(`${name} failed`, { cause: error })
  }
  const lines = printed.split('\n')
  for (const expected of output)
    assert.ok(lines.includes(expected), `${name} did not print "${expected}":\n${printed}`)
}

/** Run every example of the installed guides as a reader would, from the packed files alone. */
export async function checkPackageGuides(consumerDirectory: string): Promise<void> {
  const installed = join(consumerDirectory, 'node_modules/purejsimage')
  const guides = [
    'AGENTS.md',
    'README.md',
    ...(await readdir(join(installed, 'docs'))).map((name) => `docs/${name}`),
  ]
  let examples = 0
  for (const guide of guides) {
    const markdown = await readFile(join(installed, guide), 'utf8')
    const directory = join(consumerDirectory, 'guides', guide)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), '{ "type": "module" }\n')
    for (const [name, source] of Object.entries(samples)) await cp(source, join(directory, name))
    if (guide === 'docs/image-memory.md' || guide === 'docs/uploads.md')
      await cp('benchmark/agent-tasks/inputs/geyser.jpg', join(directory, 'geyser.jpg'))
    await writeFile(join(directory, 'power-report.pdf'), powerReport())
    await mkdir(join(directory, 'labs'))
    await writeFile(join(directory, 'labs/lab-1.pdf'), powerReport())
    for (const program of guidePrograms(guide, markdown)) {
      await runProgram(directory, program)
      examples++
    }
    for (const args of guideCommands(markdown)) {
      const command = join(consumerDirectory, 'node_modules/.bin/purejsimage')
      const printed = execFileSync(command, args, { cwd: directory, encoding: 'utf8' })
      // `tables` and `text` print lines for a reader. With --output they can print one line.
      const saved = args.includes('--output')
      let lines: RegExp | undefined
      if (args.includes('--names')) lines = /^All \d/u
      else if (args[0] === 'tables' && !saved) lines = /^Page \d/u
      else if (args[0] === 'text' && !args.includes('--json'))
        lines = saved ? /^\d+ pages written\. 0 errors\./u : /^=== /u
      if (lines) assert.match(printed, lines, args.join(' '))
      else assert.equal(typeof JSON.parse(printed), 'object', args.join(' '))
      examples++
    }
  }
  console.log(`Guides: ${examples} examples in ${guides.length} files ran from the packed files`)
}
