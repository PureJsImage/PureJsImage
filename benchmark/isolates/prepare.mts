import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { build, version as esbuild } from 'esbuild'
import { hash, type Job } from './check.mts'
import { extra, optional } from './extra.mts'
import { inputs } from './inputs.mts'
import { picture, scanSource } from './pictures.mts'
import { record } from './result.ts'

const report = '68bb0466ed0b293fe75a4a5d610ab58995db5150ca0f3e6c03e6e111da682e58'
const pinned = {
  empty: '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d',
  thumbnail: 'a0350082cc3561ecae3c776ed32eb82becc5e27907a7a9d99d0916d959d1c6fc',
  page: report,
  cite: report,
  plane: 'bda9413254c3a904109a0d423c0a5927b6d126d1aa3e217bc9f8d29021ed707f',
}
const ids = {
  empty: 'one-byte',
  thumbnail: 'geyser',
  page: 'sample-report',
  cite: 'sample-report',
  plane: 'deflate-stack',
}
const cache = join(tmpdir(), `purejsimage-isolates-${process.getuid?.()}`)
const example = resolve(import.meta.dirname, '../../examples/cloudflare-dynamic-worker')
const sizes = { empty: 1, thumbnail: 1534636, page: 768, cite: 768, plane: 348510 }
export function description(job: Job) {
  if (optional(job)) return extra[job].input
  return { id: ids[job], sha256: pinned[job], bytes: sizes[job] }
}
async function fixture(job: Job) {
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  const { sha256, id, bytes } = description(job)
  const file = join(cache, `${sha256}.bin`)
  if (!optional(job) && job !== 'plane')
    assert.equal(hash(inputs[job]), sha256, 'Source fixture changed')
  if (job === 'filing') assert.equal(hash(await picture(id)), sha256, 'Wrong filing')
  if (!existsSync(file)) {
    const data = optional(job) ? await picture(id) : inputs[job]
    assert.equal(hash(data), sha256, 'Fixture changed')
    const part = `${file}.${process.pid}`
    writeFileSync(part, data, { flag: 'wx', mode: 0o600 })
    renameSync(part, file)
  } else if (job === 'scan-page') scanSource()
  const data = readFileSync(file)
  assert.equal(hash(data), sha256, 'Cached fixture changed')
  assert.equal(data.length, bytes)
  return file
}

// Hash actual package contents. A commit or a version cannot identify a local build.
function fingerprint(root: string) {
  const digest = createHash('sha256').update(readFileSync(join(root, 'package.json')))
  const dist = join(root, 'dist')
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(m?js|json|wasm)$/.test(name))
    .sort()
  assert(files.length, 'Build the checkout first')
  for (const file of files) digest.update(file).update(hash(readFileSync(join(dist, file))))
  return digest.digest('hex')
}

export function target(source: string) {
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  const packed = source.endsWith('.tgz')
  const root = packed ? mkdtempSync(join(cache, 'pack-')) : resolve(source)
  const consumer = mkdtempSync(join(cache, 'consumer-'))
  const close = () => {
    rmSync(consumer, { recursive: true, force: true })
    if (packed) rmSync(root, { recursive: true, force: true })
  }
  try {
    if (packed)
      execFileSync('tar', [
        '-xzf',
        resolve(source),
        '-C',
        root,
        '--strip-components=1',
        'package/package.json',
        'package/dist',
      ])
    else {
      const built = statSync(join(root, 'dist/browser.js')).mtimeMs
      const src = join(root, 'src')
      for (const path of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        if (path.endsWith('.ts') && statSync(join(src, path)).mtimeMs > built)
          throw Error('Source changed since build. Run npm run build first.')
      }
    }
    const pkg: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    assert(record(pkg) && pkg.name === 'purejsimage' && typeof pkg.version === 'string')
    const identity = fingerprint(root)
    mkdirSync(join(consumer, 'node_modules'))
    symlinkSync(root, join(consumer, 'node_modules/purejsimage'), 'dir')
    return {
      consumer,
      root,
      close,
      identity,
      version: pkg.version,
      packed,
      sourceHash: packed ? hash(readFileSync(source)) : identity,
    }
  } catch (error) {
    close()
    throw error
  }
}
export type Target = ReturnType<typeof target>

export async function prepare(
  t: Target,
  job: Job | 'stress',
  native: boolean,
  convenience = false,
) {
  const contents = convenience
    ? job === 'inspect-large'
      ? "export {inspect} from 'purejsimage/browser'"
      : "export {convert,explainConvert,Uint8ArraySink} from 'purejsimage/browser'"
    : optional(job)
      ? extra[job].operation + hash(readFileSync(join(import.meta.dirname, 'operations.mts')))
      : job === 'empty'
        ? "export function run(){return {answer:'ok',pictures:[]}}"
        : readFileSync(
            job === 'stress'
              ? join(import.meta.dirname, 'stress-job.ts')
              : join(example, 'jobs', `${job}.ts`),
            'utf8',
          )
  const key = hash(
    JSON.stringify([
      t.identity,
      contents,
      native,
      esbuild,
      hash(readFileSync(import.meta.filename)),
    ]),
  )
  const dir = join(cache, key)
  const manifest = join(dir, 'manifest.json')
  const file = join(dir, 'job.mjs')
  if (!existsSync(manifest)) {
    const result = await build({
      absWorkingDir: t.root,
      stdin: {
        contents: !convenience && optional(job) ? await operation(extra[job].operation) : contents,
        loader: 'ts',
        resolveDir: t.root,
      },
      tsconfigRaw: {},
      platform: native ? 'node' : 'browser',
      bundle: true,
      format: 'esm',
      target: 'es2024',
      minify: true,
      write: false,
      metafile: true,
      ...(native && { packages: 'external' }),
    })
    const code = result.outputFiles[0]?.contents
    assert(code)
    const sources = Object.keys(result.metafile.inputs).filter((name) => name !== '<stdin>')
    const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports)
    assert(
      sources.every((name) => name.startsWith('dist/')),
      'Job resolved outside candidate',
    )
    if (!native) assert.equal(imports.length, 0)
    const entries = native
      ? imports.map((item) => item.path)
      : result.metafile.inputs['<stdin>']?.imports.map((item) => item.path)
    assert(entries && (job === 'empty' || entries.length))
    assert.equal(fingerprint(t.root), t.identity, 'Build changed during preparation')
    const staging = mkdtempSync(join(cache, 'building-'))
    try {
      writeFileSync(join(staging, 'job.mjs'), code)
      writeFileSync(
        join(staging, 'manifest.json'),
        JSON.stringify({
          key,
          sha256: hash(code),
          path: [...new Set(entries)].join(', ') || 'empty',
        }),
      )
      try {
        renameSync(staging, dir)
      } catch (error) {
        if (!existsSync(manifest)) throw error
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
  const metadata: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
  const data = readFileSync(file)
  const sha256 = hash(data)
  assert(
    record(metadata) &&
      metadata.key === key &&
      metadata.sha256 === sha256 &&
      typeof metadata.path === 'string',
    'Cached bundle changed',
  )
  const assets = join(t.consumer, native ? 'public' : 'browser')
  mkdirSync(assets, { recursive: true })
  const name = job === 'stress' ? 'thumbnail' : job
  const input = await fixture(name)
  const bin = join(assets, `${name}.bin`)
  if (!existsSync(bin)) symlinkSync(input, bin)
  const dest = join(assets, `${name}.mjs`)
  let path = metadata.path
  if (native && job !== 'empty') {
    const resolvePublic = createRequire(dest).resolve
    path = path
      .split(', ')
      .map((specifier) => {
        const entry = relative(t.root, resolvePublic(specifier))
        assert(entry.startsWith('dist/'), 'Public import resolved outside candidate')
        return entry
      })
      .join(', ')
  }
  try {
    writeFileSync(dest, data, { flag: 'wx' })
  } catch (error) {
    if (!record(error) || error.code !== 'EEXIST') throw error
    assert(hash(readFileSync(dest)) === sha256, 'Prepared module changed')
  }
  return { assets, bundle: { bytes: data.length, sha256, path, version: t.version } }
}

// Strip unused job exports before resolving imports against the selected package.
async function operation(name: string) {
  const result = await build({
    stdin: {
      contents: `export {${name} as run} from './operations.mts'`,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    format: 'esm',
    tsconfigRaw: {},
    external: ['purejsimage/*'],
    write: false,
  })
  const text = result.outputFiles[0]?.text
  assert(text)
  return text
}
