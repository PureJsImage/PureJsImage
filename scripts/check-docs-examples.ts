// After npm run build, run node scripts/check-docs-examples.ts.
// Add --published <consumer directory> to check published examples against its
// installed purejsimage. Development examples always use this checkout.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import {
  docsVersion,
  lake,
  methodById,
  pages,
  sample,
} from '../docs-astro/src/data/docs/catalog.ts'
import { homeExample, homeExampleOutput } from '../docs-astro/src/data/home-example.ts'
import {
  pdfNodeExample,
  pdfNodeOutput,
  pdfShellExample,
} from '../docs-astro/src/data/pdf-examples.ts'
import { gsfHeights, gsfHeightsBrowser, gsfHeightsOutput } from '../docs-astro/src/data/recipes.ts'
import {
  claimExample,
  claimOutput,
  nucleiExample,
  nucleiOutput,
} from '../docs-astro/src/data/release-examples.ts'
import { problems, problemUrl } from '../docs-astro/src/data/troubleshooting/index.ts'
import { syntheticAnimatedGif, syntheticPhotoPng } from '../tests/helpers/animated-fixtures.ts'
import { textFontFixture } from '../tests/text-font-fixture.ts'
import { guidePrograms } from './package-guides.ts'

const root = resolve(import.meta.dirname, '..')
if (!existsSync(join(root, 'dist/index.js'))) throw new Error('Run npm run build first')
const [flag, consumer, ...extra] = process.argv.slice(2)
if (flag !== undefined && (flag !== '--published' || !consumer || extra.length > 0))
  throw new Error('Usage: node scripts/check-docs-examples.ts [--published <consumer directory>]')

const published = consumer && realpathSync(resolve(consumer, 'node_modules/purejsimage'))
if (published) {
  const pkg: unknown = JSON.parse(readFileSync(join(published, 'package.json'), 'utf8'))
  if (
    published === root ||
    !pkg ||
    typeof pkg !== 'object' ||
    !('name' in pkg) ||
    pkg.name !== 'purejsimage' ||
    !('version' in pkg) ||
    pkg.version !== docsVersion
  )
    throw new Error(`Expected an independent install of purejsimage@${docsVersion} in ${consumer}`)
}

// An upcoming release can update docs before its npm tarball exists. Report stale
// pins without requiring an unpublished version in the example lockfiles.
for (const file of globSync('examples/**/{package,deno}.json', {
  cwd: root,
  exclude: ['**/node_modules/**', '**/dist/**', '**/.*/**'],
})) {
  const manifest: unknown = JSON.parse(readFileSync(join(root, file), 'utf8'))
  if (!manifest || typeof manifest !== 'object') continue
  const pins =
    'devDependencies' in manifest
      ? manifest.devDependencies
      : 'imports' in manifest
        ? manifest.imports
        : undefined
  if (!pins || typeof pins !== 'object' || !('purejsimage' in pins)) continue
  const expected = file.endsWith('deno.json') ? `npm:purejsimage@${docsVersion}` : docsVersion
  if (pins.purejsimage !== expected)
    console.warn(`Check ${file} against PureJsImage ${docsVersion} and refresh its lockfile.`)
}

const inputs = new Map<string, Uint8Array>([
  ['photo.jpg', readFileSync(join(root, 'docs-astro/public', sample))],
  ['lake.jpg', readFileSync(join(root, 'docs-astro/public', lake))],
  ['caption.ttf', textFontFixture()],
])
const temp = mkdtempSync(join(tmpdir(), 'purejsimage-docs-'))

// The pages promise sizes and other measured results without naming a version. A changed encoder
// or decoder must update them. Shorter numbers are often settings, so check four digits and more.
const stale: string[] = []
const checkPromise = (label: string, promise: string | undefined, stdout: string) => {
  const printed = stdout.replaceAll(',', '')
  for (const quoted of promise?.match(/`[^`]+`/gu) ?? [])
    for (const number of quoted.replaceAll(',', '').match(/\d{4,}/gu) ?? [])
      if (!printed.includes(number))
        stale.push(
          `${label} promises ${quoted}. The example prints ${JSON.stringify(stdout.trim())}`,
        )
}
let count = 0
let development = 0
try {
  const run = (
    label: string,
    code: string,
    unreleased = false,
    file = 'example.mjs',
    args: readonly string[] = [],
  ) => {
    const cwd = join(temp, String(++count))
    if (unreleased) development++
    mkdirSync(join(cwd, 'node_modules'), { recursive: true })
    symlinkSync(
      unreleased || !published ? root : published,
      join(cwd, 'node_modules/purejsimage'),
      'junction',
    )
    for (const [name, bytes] of inputs) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true })
      writeFileSync(join(cwd, name), bytes)
    }
    writeFileSync(join(cwd, file), code)

    const result = spawnSync(process.execPath, [file, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
    })
    if (result.error || result.status !== 0)
      throw new Error(`${label} failed\n${result.error?.message ?? result.stderr}`)
    const outputs = readdirSync(cwd).filter(
      (name) => !['node_modules', 'scan', file].includes(name) && !inputs.has(name),
    )
    if (!result.stdout.trim() && outputs.length === 0)
      throw new Error(`${label} produced no output`)
    for (const name of outputs)
      if (!statSync(join(cwd, name)).size) throw new Error(`${label} wrote an empty ${name}`)
    return { cwd, stdout: result.stdout, stderr: result.stderr }
  }
  const uploads = readFileSync(join(root, 'docs/uploads.md'), 'utf8')
  const [handler] = guidePrograms('uploads', uploads)
  if (!handler) throw new Error('Missing upload example')
  inputs.set('geyser.jpg', readFileSync(join(root, 'benchmark/agent-tasks/inputs/geyser.jpg')))
  inputs.set('retry.gif', syntheticAnimatedGif())
  const uploadResult = run(
    handler.name,
    `${handler.code}
import assert from 'node:assert/strict'
await assert.rejects(upload('retry.gif'), {
  code: 'UNSUPPORTED_OPERATION'
})
const retry = await upload('retry.gif', true)
for (const file of Object.values(retry)) {
  assert.equal(file.source.kind, 'animation')
  assert.ok(file.checks.some(check => check.name === 'decodes' && check.ok))
}`,
    true,
  )
  const [ordinary, stream, fast] = guidePrograms(
    'image-memory',
    readFileSync(join(root, 'docs/image-memory.md'), 'utf8'),
  )
  if (!ordinary || !stream || !fast) throw new Error('Missing memory guide example')
  const streamed = run(stream.name, stream.code, true)
  if (streamed.stdout.trim() !== '800 533') throw new Error(streamed.stdout)
  const baseline = run(ordinary.name, ordinary.code, true)
  const accelerated = run(fast.name, fast.code, true)
  const jpeg = readFileSync(join(baseline.cwd, 'ordinary.jpg'))
  if (!jpeg.equals(readFileSync(join(accelerated.cwd, 'fast.jpg'))))
    throw new Error('Unexpected accelerated JPEG bytes')
  const svg = guidePrograms('convert', readFileSync(join(root, 'docs/convert.md'), 'utf8')).find(
    (program) => program.code.includes('rasterizeSvg'),
  )
  if (!svg || run(svg.name, svg.code, true).stdout.trim() !== '8')
    throw new Error('Expected an 8 pixel wide rasterized SVG')
  inputs.delete('geyser.jpg')
  inputs.delete('retry.gif')
  const [picture] = guidePrograms(
    'main-picture',
    readFileSync(join(root, 'docs/main-picture.md'), 'utf8'),
  )
  if (!picture) throw new Error('Missing frame example')
  inputs.set('logo.png', readFileSync(join(root, 'tests/fixtures/apng/valid/rgba_8bit.png')))
  const still = run(picture.name, picture.code, true)
  inputs.delete('logo.png')
  if (still.stdout.trim() !== '4 4') throw new Error(`Unexpected frame size: ${still.stdout}`)
  if (uploadResult.stdout.trim() !== 'thumb 320 213 true\ncard 800 533 true\npage 1600 1067 true')
    throw new Error(`Unexpected upload results: ${uploadResult.stdout}`)
  // The GSF examples, including the unreleased readScientificValue() page, read this scan.
  inputs.set(
    'hela-z.gsf',
    readFileSync(join(root, 'docs-astro/public/demo-data/scientific/hela/hela-z.gsf')),
  )
  const samples = [
    ['galaxy.jpg', 'docs-astro/public/assets/readme/hubble-galaxy.jpg'],
    ['crop.jpg', 'docs-astro/public/demo-data/app/copies/crop.jpg'],
    ['paper.pdf', 'docs-astro/public/demo-data/app/copies/paper.pdf'],
    ['before.png', 'docs-astro/public/demo-data/app/before.png'],
    ['after.png', 'docs-astro/public/demo-data/app/after.png'],
    ['ct-phantom.dcm', 'docs-astro/public/demo-data/scientific/ct-phantom.dcm'],
    ['red.tif', 'docs-astro/public/demo-data/app/vegetation/red.tif'],
    ['nir.tif', 'docs-astro/public/demo-data/app/vegetation/nir.tif'],
    ...['slice-a.dcm', 'slice-b.dcm', 'slice-c.dcm'].map(
      (name) => [`scan/${name}`, `tests/fixtures/scientific-containers/${name}`] as const,
    ),
  ] as const
  for (const [name, path] of samples) inputs.set(name, readFileSync(join(root, path)))
  for (const { data, path } of pages) {
    if (data.runtime !== 'Node.js') continue
    if ('example' in data) {
      const { stdout } = run(path, data.example, data.unreleased)
      checkPromise(path, data.expected, stdout)
      if (data.id === 'read-scientific-value' && stdout.trim() !== gsfHeightsOutput)
        throw new Error(`${path} printed ${JSON.stringify(stdout)}`)
      continue
    }
    for (const { id, code, expected } of data.sections) {
      if (code === undefined) continue
      const { stdout } = run(`${path}#${id}`, code, data.unreleased)
      checkPromise(`${path}#${id}`, expected, stdout)
      // The guides for medical images and maps state every line that their code prints.
      if (!['medical-images', 'maps'].includes(data.id)) continue
      for (const line of stdout.trim().split('\n'))
        if (!expected?.includes(`\`${line}\``))
          throw new Error(`${path}#${id} does not mention ${JSON.stringify(line)}`)
    }
  }
  // Each line of llms-full.txt that ends in a comment says what it prints.
  const llmsFull = readFileSync(join(root, 'docs-astro/src/data/llms-full.txt'), 'utf8')
  const calls = llmsFull.split(/^## /mu).find((part) => part.startsWith('Start with these calls\n'))
  const blocks = Array.from(
    calls?.matchAll(/^```js\n([\s\S]+?)\n```$/gmu) ?? [],
    ([, code]) => code,
  )
  if (blocks.length !== 2) throw new Error('llms-full.txt does not show the new functions')
  for (const code of blocks) {
    const printed = run('llms-full.txt', code ?? '').stdout.split('\n')
    for (const [, text] of (code ?? '').matchAll(/^console\.log\(.*\) \/\/ (.+)$/gmu))
      if (!printed.includes(text ?? ''))
        throw new Error(`llms-full.txt promises ${JSON.stringify(text)} but prints ${printed}`)
  }
  /** These calls are newer than the package on npm. */
  const waits = methodById('find-copies').unreleased
  const next = llmsFull
    .split(/^## /mu)
    .find((part) => part.startsWith('Find, compare and read PDFs\n'))
  const code = next?.match(/^```js\n([\s\S]+?)\n```$/mu)?.[1]
  if (!code) throw new Error('llms-full.txt does not show how to find a picture')
  const printed = run('llms-full.txt, find a picture', code, waits).stdout.split('\n')
  for (const [, text] of code.matchAll(/^console\.log\(.*\) \/\/ (.+)$/gmu))
    if (!printed.includes(text ?? ''))
      throw new Error(`llms-full.txt promises ${JSON.stringify(text)} but prints ${printed}`)
  const found = run('Homepage, find a picture', homeExample, waits).stdout.trim()
  if (found !== homeExampleOutput)
    throw new Error(`The homepage example printed ${JSON.stringify(found)}`)
  const partial = run(
    'Homepage, one file is missing',
    homeExample.replace('paper.pdf', 'missing.pdf'),
    waits,
  )
  // The box can move by a pixel when the search has fewer files.
  if (
    !/^\{ file: 'galaxy\.jpg' \} \{[^\n]+\}\n$/u.test(partial.stdout) ||
    !partial.stderr.includes('missing.pdf')
  )
    throw new Error(`The homepage example hides a missing file: ${JSON.stringify(partial)}`)
  inputs.set(
    'sample.pdf',
    readFileSync(join(root, 'docs-astro/public/demo-data/app/pdf/sample.pdf')),
  )
  const pdf = run('/pdf/', pdfNodeExample, waits)
  if (pdf.stdout.trim() !== pdfNodeOutput)
    throw new Error(`/pdf/ printed ${JSON.stringify(pdf.stdout)}`)
  for (const line of pdfShellExample.split('\n')) {
    const [npx, name, ...args] = line.split(' ')
    if (npx !== 'npx' || name !== 'purejsimage') throw new Error(`Cannot run ${line}`)
    const cli = join(root, 'dist/analysis/measurements/cli.js')
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: pdf.cwd,
      encoding: 'utf8',
      timeout: 60_000,
    })
    if (result.status !== 0) throw new Error(`${line} failed\n${result.stderr}`)
    // The boxes of the words must fit the picture that the other line writes.
    if (!result.stdout.includes('"width":952,"height":1232,'))
      throw new Error(`${line} printed ${result.stdout.slice(0, 200)}`)
  }
  for (const name of ['harbor.png', 'nuclei.tif'])
    inputs.set(name, readFileSync(join(root, 'docs-astro/public/demo-data/app', name)))
  for (const [code, output] of [
    [claimExample, claimOutput],
    [nucleiExample, nucleiOutput],
  ] as const) {
    const { stdout } = run('/blog/purejsimage-0-30/', code, waits)
    if (stdout.trim() !== output)
      throw new Error(`/blog/purejsimage-0-30/ printed ${JSON.stringify(stdout)}`)
  }
  for (const name of ['sample.pdf', 'harbor.png', 'nuclei.tif']) inputs.delete(name)
  for (const [name] of samples) inputs.delete(name)
  for (const problem of problems) {
    if (problem.runtime !== 'Node.js') continue
    if (problem.id === 'heic-to-jpeg') {
      inputs.set(
        'phone.heic',
        readFileSync(join(root, 'benchmark/corpus/files/iphone12-greyhounds-4032x3024.heic')),
      )
    }
    const { stdout } = run(problemUrl(problem.id), problem.code)
    checkPromise(problemUrl(problem.id), problem.check, stdout)
    if (problem.id === 'http-413' && !/^JPEG \d+ true\nMultipart \d+ false$/u.test(stdout.trim()))
      stale.push(`The JPEG must fit and the multipart form must exceed the limit. Got ${stdout}`)
    if (problem.id === 'heic-to-jpeg') inputs.delete('phone.heic')
  }
  // The compression page prints one result for each of these two limits.
  const upload = readFileSync(join(root, 'examples/jpeg-upload/upload.ts'), 'utf8')
  const uploadPage = readFileSync(
    join(root, 'docs-astro/src/pages/compress-image-before-upload.astro'),
    'utf8',
  )
  for (const code of [upload, upload.replace('500_000', '100_000')]) {
    const { stdout } = run('/compress-image-before-upload/', code, false, 'upload.mjs', [
      'photo.jpg',
    ])
    if (!uploadPage.includes(`<code>${stdout.trim()}</code>`))
      stale.push(`/compress-image-before-upload/ does not have the result ${stdout.trim()}`)
  }
  run('FITS channel cutout', readFileSync(join(root, 'examples/recipes/fits-channel.ts'), 'utf8'))
  const preview = readFileSync(join(root, 'examples/recipes/fits-preview.ts'), 'utf8')
  for (const [file, width, height] of [
    ['demo-data/scientific/synthetic-cube.fits', 128, 96],
    ['fixtures/astronomy/m51-f555w.fits', 384, 320],
  ] as const) {
    inputs.set('observation.fits', readFileSync(join(root, 'docs-astro/public', file)))
    const { cwd } = run(`FITS preview of ${file}`, preview)
    const png = PNG.sync.read(readFileSync(join(cwd, 'preview.png')))
    if (png.width !== width || png.height !== height)
      throw new Error(`Wrong FITS preview dimensions for ${file}`)
  }
  if (!count) throw new Error('Missing Node.js examples')

  // docs/scientific-datasets.md and the GSF page show gsfHeights. The homepage shows its browser form,
  // run here with fetch reading the local file.
  const gsfRuns = [
    run('GSF heights', gsfHeights, false, 'heights.mts'),
    run(
      'GSF heights in the browser form',
      `import { readFileSync } from 'node:fs'
globalThis.fetch = async () => new Response(readFileSync('hela-z.gsf'))
${gsfHeightsBrowser}`,
    ),
  ]
  for (const { stdout } of gsfRuns)
    if (stdout.trim() !== gsfHeightsOutput)
      throw new Error(`GSF heights printed ${JSON.stringify(stdout)}`)
  inputs.delete('hela-z.gsf')

  // Run each standalone editing recipe exactly as copied from the guide.
  const guide = readFileSync(join(root, 'docs/image-pipeline.md'), 'utf8')
    .replaceAll('\r\n', '\n')
    .split(/^### /mu)
  const png = syntheticPhotoPng(96, 64)
  for (const name of ['logo.png', 'scan.png', 'photo.png']) inputs.set(name, png)
  inputs.set('clip.gif', syntheticAnimatedGif())
  inputs.set(
    'galaxy.jpg',
    readFileSync(join(root, 'docs-astro/public/assets/readme/hubble-galaxy.jpg')),
  )
  for (const title of [
    'Make a JPEG thumbnail',
    'Create a canvas and add a border',
    'Trim a background and export a channel',
    'Get encoded output details or a data URL',
    'Resize without enlarging small uploads and write a stream',
    'Draw a badge and place several overlays',
    'Warp an image',
    'Clean up a scan or mask',
    'Measure an image and choose a threshold',
    'Adjust color and opacity',
    'Edit a range of animation frames',
  ]) {
    const section = guide.find((part) => part.startsWith(`${title}\n`))
    const code = section?.match(/^```[jt]s\n([\s\S]+?)\n```$/mu)?.[1]
    if (!code) throw new Error(`docs/image-pipeline.md has no example for ${title}`)
    run(`Image pipeline: ${title}`, code)
  }
  if (stale.length) throw new Error(`Update these results:\n${stale.join('\n')}`)
  const target = published ? `npm ${docsVersion}` : 'checkout'
  console.log(
    `Passed ${count} Node.js docs examples (${count - development} on ${target}, ${development} unreleased on checkout).`,
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
