import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import packageJson from '../package.json' with { type: 'json' }
import { record } from './ci-reuse.ts'
import { git, type Store } from './ci-store.ts'

export function changes(base: string, head = 'HEAD') {
  return git('diff', '--no-renames', '--name-only', '-z', base, head, '--')
    .split('\0')
    .filter(Boolean)
}

// These scripts prepare or run every check. The others belong to the checks that name them.
const shared = ['build', 'measurement:build-id:check', 'test:all', 'browser:test']

// Versions of this repository's own packages and the other scripts cannot change a test.
export function settings(path: string, source: string) {
  const json: unknown = JSON.parse(source)
  if (!record(json)) throw new Error('Invalid package metadata')
  delete json.version
  if (path.endsWith('package-lock.json')) {
    if (!record(json.packages) || !record(json.packages[''])) throw new Error('Missing lock root')
    for (const [name, entry] of Object.entries(json.packages))
      if (!name.includes('node_modules/') && record(entry)) delete entry.version
  } else {
    const scripts = record(json.scripts) ? json.scripts : {}
    json.scripts = shared.map((name) => scripts[name])
  }
  return json
}
export function globalChange(path: string, base: string, head = 'HEAD') {
  if (path === 'package.json' || path === 'package-lock.json')
    return !isDeepStrictEqual(
      settings(path, git('show', `${base}:${path}`)),
      settings(path, git('show', `${head}:${path}`)),
    )
  // Tests record their own runner settings. Only the selection itself concerns every check.
  return /^(?:\.nvmrc$|\.npmrc$|tsconfig[^/]*\.json$|scripts\/ci-|\.github\/workflows\/ci\.yml$)/u.test(
    path,
  )
}
/** Name the changed scripts, so that a check can depend on its own script only. */
export function changedScripts(base: string, head = 'HEAD') {
  const [old, now] = [base, head].map((commit) => {
    const json: unknown = JSON.parse(git('show', `${commit}:package.json`))
    return record(json) && record(json.scripts) ? json.scripts : {}
  })
  return Object.keys({ ...old, ...now })
    .filter((name) => old?.[name] !== now?.[name])
    .map((name) => `package.json#${name}`)
}

export function matches(read: string, path: string) {
  if (read.startsWith('glob:')) return matchesGlob(path, read.slice(5))
  if (read.endsWith('/')) return read === '/' || path.startsWith(read) || path === read.slice(0, -1)
  return read === path
}

export function select(names: string[], store: Store | undefined, paths: string[], full?: string) {
  const reasons = new Map<string, string>()
  const skipped: string[] = []
  let saved = 0
  const changed = new Map<string, string>()
  for (const path of paths) {
    // Git reports files. A newly created directory can satisfy an earlier existsSync.
    changed.set(path, path)
    for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1))
      changed.set(path.slice(0, i), path)
  }
  for (const name of names) {
    const row = store?.checks[name]
    let reason = full
    if (!reason && !row) reason = store ? name.slice(name.indexOf(':') + 1) : 'No usable store'
    if (!reason && row) {
      for (const read of row.reads) {
        reason =
          read.endsWith('/') || read.startsWith('glob:')
            ? paths.find((path) => matches(read, path))
            : changed.get(read)
        if (reason) break
      }
    }
    if (reason) reasons.set(name, reason)
    else {
      skipped.push(name)
      saved += row?.ms ?? 0
    }
  }
  return { reasons, skipped, saved }
}

const source =
  /(\b(?:import|export)\s+type\s+(?:\{[^}]*\}|[\w$*]+)(?:\s+as\s+[\w$]+)?\s+from\s*|\bfrom\s*|\bimport\s*|\bimport\(\s*|\bURL\(\s*)['"](\.[^'"]+)['"]/gu
const links = new Map<string, { kind: string; path: string }[]>()
function linksOf(file: string) {
  let found = links.get(file)
  if (!found) {
    const code = /\.[cm]?[jt]sx?$/u.test(file) && existsSync(file) ? readFileSync(file, 'utf8') : ''
    found = [...code.matchAll(source)].map(([, kind = '', name = '']) => ({
      kind,
      path: join(dirname(file), name),
    }))
    links.set(file, found)
  }
  return found
}
/**
 * Follow the relative imports of these files. A program runs few of its dynamic imports, for
 * example one reader of many. So follow them only inside one folder, like the parts of a codec.
 */
export function imports(files: string[], { types = false, skip = /^$/u } = {}) {
  const seen = new Set(files)
  for (const file of seen) {
    for (const { kind, path } of linksOf(file)) {
      if (!types && /^\w+\s+type\s/u.test(kind)) continue
      if (kind.startsWith('import(') && dirname(path) !== dirname(file)) continue
      // Its version does not matter here, and globalChange() looks at the dependencies.
      if (path !== 'package.json' && !skip.test(path)) seen.add(path)
    }
  }
  return [...seen]
}
const code = (folder: string) =>
  globSync(`${folder}/**/*.{ts,mts,js,mjs,astro}`, {
    exclude: (path) => /(?:^|\/)(?:node_modules|dist)$/u.test(path),
  })
const scripts: Record<string, string> = packageJson.scripts
/** The programs that npm scripts start, and the scripts themselves. */
function programs(...names: string[]) {
  const files = names.flatMap((name) => scripts[name]?.match(/[\w./-]+\.ts\b/gu) ?? [])
  return [...imports(files), ...names.map((name) => `package.json#${name}`)]
}

/** Folders of tests and benchmarks without any of these paths. */
export const unchangedFolders = (paths: string[]) =>
  ['tests', 'browser-tests', 'benchmark'].filter(
    (folder) => !paths.some((path) => path.startsWith(`${folder}/`)),
  )

// The checks below do not run in Vitest or Playwright, so nothing records them. Their inputs come
// from their imports and from the files that they name.
export const formats = ['jpeg', 'png', 'webp', 'tiff', 'gif', 'bmp', 'heic']
export const wasmFormats = ['jpeg', 'png', 'webp']
export function otherChecks(paths: string[], full?: string) {
  const reasons = new Map<string, string>()
  const skipped: string[] = []
  function check(name: string, inputs: string[]) {
    const why = full ?? paths.find((path) => inputs.some((input) => matches(input, path)))
    if (why) reasons.set(name, why)
    else skipped.push(name)
    return Boolean(why)
  }

  // One worker imports every codec. A run for one format also writes and reads PNG.
  const corpus = '.github/workflows/imazen-corpus.yml'
  const codec = (name: string) =>
    `src/codec-entries/${name === 'heic' ? 'experimental/heic' : name}.ts`
  const harness = [
    corpus,
    'package.json#corpus:imazen',
    ...imports(['scripts/validate-imazen-corpus.ts', codec('png')], {
      skip: /^src\/(?:codecs\/(?:avif|bmp|gif|jpeg|tiff|webp)|codec-entries\/experimental\/heic)\.ts$/u,
    }),
  ]
  const corpora = formats.filter((format) =>
    check(`Imazen ${format}`, [
      ...harness,
      ...imports([codec(format), ...(format === 'tiff' ? [codec('webp')] : [])]),
      `benchmark/results/imazen-${format}-conformance.json`,
    ]),
  )
  const wasm = [
    corpus,
    'package.json#corpus:imazen:wasm',
    ...imports(['scripts/validate-webp-wasm-corpus.ts'], { skip: /-worker\.ts$/u }),
  ]
  const wasmCorpora = wasmFormats.filter((format) =>
    check(`Imazen WASM ${format}`, [
      ...wasm,
      ...imports([`scripts/validate-${format}-wasm-worker.ts`]),
    ]),
  )
  const smoke = check('JPEG XL smoke', [
    '.github/workflows/jpegxl-corpus.yml',
    ...programs(
      'jpegxl:program:baseline',
      'jpegxl:program:conformance',
      'jpegxl:m9:integration',
      'jpegxl:m9:fuzz-resource',
    ),
    // The feature inventory proves each claim with the sources, tests and sizes of the codec.
    'glob:src/codecs/jpegxl*.ts',
    'glob:tests/jpegxl*.ts',
    'tests/fixtures/jpegxl/',
    'benchmark/fixtures/jpegxl/',
    'benchmark/jpegxl/',
    'glob:benchmark/results/jpegxl*',
    'capabilities/manifest.json',
    'browser-tests/jpegxl-workbench.pw.ts',
    'glob:scripts/bundle-size-*.ts',
    'scripts/check-package-types.ts',
  ])
  // The package needs Node 22. Tests on Node 22 and 24 build it too. So repeat the package check
  // there only for its own programs, and not for every source.
  const pack = check('Package on Node 22 and 24', [
    ...programs('build', 'package:types'),
    'tests/project-contract.test.ts',
    'types/',
    'npm/',
    'examples/image-js/',
  ])
  const used = new Set<string>()
  for (const file of code('packages')) {
    for (const [, name = ''] of readFileSync(file, 'utf8').matchAll(
      /['"]purejsimage([\w./-]*)['"]/gu,
    ))
      used.add(`.${name}`)
  }
  // This can miss a reader change that breaks the agent tools. The nightly run and each release cover it.
  used.delete('./inspect')
  const entries = Object.entries<unknown>(packageJson.exports)
    .filter(([name]) => used.has(name))
    .flatMap(([, entry]) => [...JSON.stringify(entry).matchAll(/dist\/([\w./-]+)\.js/gu)])
    .map(([, name]) => `src/${name}.ts`)
  const integrations = check('Integrations', [
    'packages/',
    // The tools draw PDF pages and never read folders of pictures, which needs every codec.
    ...imports(entries, { types: true, skip: /^src\/pdf-pages\/text-picture\.ts$/u }),
    ...programs('build', 'integrations:pack', 'integrations:check'),
  ])
  // Compile the harnesses that import packages of their own lanes.
  const lane = 'glob:benchmark/{competitors-js,viewers}/**/!(*.md)'
  const harnesses = [...code('benchmark/competitors-js'), ...code('benchmark/viewers')]
  const lanes = check('Benchmark types', [
    lane,
    'types/',
    'package.json#typecheck:lanes',
    ...imports(['browser-tests/types.ts', ...harnesses], { types: true }),
  ])
  // These tests open the home page and follow links to the measurement pages.
  const demos = [...code('browser-tests/site'), ...code('docs-astro/src/scripts/measurements')]
  const site = check('Measurement demos', [
    'src/analysis/',
    'src/scientific/',
    'docs-astro/',
    'browser-tests/site/',
    'scripts/build-docs-site.ts',
    'package.json#test:measurement-site',
    ...imports(demos),
  ])
  return {
    reasons,
    skipped,
    formats: corpora,
    wasmFormats: wasmCorpora,
    smoke,
    integrations,
    pack,
    lanes,
    site,
  }
}
