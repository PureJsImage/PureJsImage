import { matchesGlob } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import packageJson from '../package.json' with { type: 'json' }
import { record } from './ci-reuse.ts'
import { git, type Store } from './ci-store.ts'

export function changes(base: string, head = 'HEAD') {
  return git('diff', '--no-renames', '--name-only', '-z', base, head, '--')
    .split('\0')
    .filter(Boolean)
}

// npm repeats the package version in the root lock entry. Versions inside installed
// packages, exports, workspaces and all dependency declarations remain significant.
export function settings(path: string, source: string) {
  const json: unknown = JSON.parse(source)
  if (!record(json)) throw new Error('Invalid package metadata')
  delete json.version
  if (path.endsWith('package-lock.json')) {
    if (!record(json.packages) || !record(json.packages[''])) throw new Error('Missing lock root')
    delete json.packages[''].version
  } else delete json.scripts
  return json
}
export function globalChange(path: string, base: string, head = 'HEAD') {
  if (path === 'package.json' || path === 'package-lock.json')
    return !isDeepStrictEqual(
      settings(path, git('show', `${base}:${path}`)),
      settings(path, git('show', `${head}:${path}`)),
    )
  return /^(?:\.nvmrc$|\.npmrc$|tsconfig[^/]*\.json$|(?:vitest|playwright|vite)\.|scripts\/(?:ci-|test-|browser-files|serve-browser|browser-bundles)|\.github\/workflows\/)/u.test(
    path,
  )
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

// These programs use external tools and generated fixtures. Keep their folder
// lists here so the same report explains both recorded and declared reads.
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
  // All corpus jobs build the core pipeline. The harnesses load codecs on demand.
  const pipeline = [
    'glob:src/*.ts',
    'src/codec-entries/',
    'src/codecs/',
    'src/compression/',
    'src/operations/',
    'src/accelerators/',
    'src/accelerator-entries/',
    'src/tiff/',
    'src/hdr/',
    'src/engine/',
    'capabilities/',
    'scripts/',
    'benchmark/',
    'rust/',
    'wasm/',
    'package.json',
  ]
  // The Imazen worker imports the seven decoders together. It has no JPEG XL entry.
  const corpus = check(
    'Imazen',
    pipeline.map((input) => (input === 'src/codecs/' ? 'glob:src/codecs/!(jpegxl*).ts' : input)),
  )
  const smoke = check('JPEG XL smoke', [
    ...pipeline,
    // The integration smoke imports the block entries and measurement ID from src/index.ts.
    'src/blocks/',
    'src/analysis/measurements/build-id.generated.ts',
    'src/inspect/',
    'glob:tests/jpegxl*',
    'tests/helpers/',
    'tests/fixtures/jpegxl/',
    'docs/jpeg-xl.md',
    'docs/architecture/jpegxl/',
  ])
  // Integration consumers and packed declarations install the built package.
  const pkg = [
    'src/',
    'packages/',
    'scripts/',
    'package.json',
    'package-lock.json',
    'types/',
    'npm/',
    'test-fixtures/',
    'examples/',
    'README.md',
    'LICENSE',
    ...packageJson.files,
    'capabilities/',
  ]
  const integrations = check('Integrations', [...pkg, 'docs-astro/public/'])
  const pack = check('Package', pkg)
  // These projects compile against the library, plus their own lane dependencies.
  const lanes = check('Benchmark types', [
    'src/',
    'benchmark/',
    'types/',
    'package.json',
    'scripts/',
  ])
  const site = check('Measurement demos', [
    'src/analysis/',
    'docs-astro/',
    'browser-tests/site/',
    'scripts/',
    'src/scientific/',
    'package.json',
  ])
  return {
    reasons,
    skipped,
    formats: corpus ? formats : [],
    wasmFormats: corpus ? wasmFormats : [],
    smoke,
    integrations,
    pack,
    lanes,
    site,
  }
}
