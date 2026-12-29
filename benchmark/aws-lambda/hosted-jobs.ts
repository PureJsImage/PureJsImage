import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isUint8Array } from 'node:util/types'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { hash } from '../isolates/check.mts'
import { inputs } from '../isolates/inputs.mts'
import { target } from '../isolates/prepare.mts'
import { record } from '../isolates/result.ts'
import type { Build } from './hosted-plan.ts'

const samples = new URL('../../docs-astro/public/demo-data/app/', import.meta.url)
const sample = (name: string) => readFileSync(new URL(name, samples))
const photo = () => inputs.thumbnail

/** Two files in one input. The first four bytes give the length of the first. */
function pair(first: Uint8Array, second: Uint8Array) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(first.length)
  return Buffer.concat([length, first, second])
}

interface Job {
  readonly module: string
  readonly input: string
  readonly bytes: () => Uint8Array | Promise<Uint8Array>
  /** How often a small photo runs before the first call. */
  readonly warmup?: number
}
/** Each module exports `run(input)`. The comparison skips a job that the older version cannot run. */
export const jobs = {
  thumbnail: { module: 'thumbnail', input: 'geyser', bytes: photo },
  'thumbnail-warmup': { module: 'thumbnail', input: 'geyser', bytes: photo, warmup: 3 },
  sizes: { module: 'sizes', input: 'geyser', bytes: photo },
  limit: { module: 'limit', input: 'geyser', bytes: photo },
  'png-resize-jpeg': {
    module: 'png',
    input: 'rgba-gradient-4000x3000',
    bytes: () =>
      readFileSync(new URL('../corpus/files/rgba-gradient-4000x3000.png', import.meta.url)),
  },
  page: { module: 'page', input: 'report', bytes: () => inputs.page },
  cite: { module: 'cite', input: 'fans', bytes: () => sample('cite/fans-1.pdf') },
  questions: { module: 'questions', input: 'fans', bytes: () => sample('cite/fans-1.pdf') },
  plane: { module: 'plane', input: 'deflate-stack', bytes: () => inputs.plane },
  compare: {
    module: 'compare',
    input: 'settings',
    bytes: () => pair(sample('changes/settings-before.png'), sample('changes/settings-after.png')),
  },
  locate: {
    module: 'locate',
    input: 'geyser-crop',
    async bytes() {
      const { default: sharp } = await import('sharp')
      const crop = { left: 2200, top: 1500, width: 900, height: 600 }
      return pair(await sharp(photo()).extract(crop).jpeg({ quality: 90 }).toBuffer(), photo())
    },
  },
} satisfies Record<string, Job>
export type HostedJob = keyof typeof jobs
export const isJob = (name: string): name is HostedJob => Object.hasOwn(jobs, name)
export const warmupOf = (job: HostedJob) => ('warmup' in jobs[job] ? jobs[job].warmup : 0)

/** The answer and the pixels. The bytes of a PNG file can differ between versions of zlib. */
export function digest(result: unknown) {
  assert(record(result) && Array.isArray(result.pictures))
  const pictures = result.pictures.map((picture: unknown) => {
    assert(isUint8Array(picture) && picture.length)
    if (picture[0] !== 0x89) return hash(picture)
    const { width, height, data } = PNG.sync.read(Buffer.from(picture))
    return `${width}x${height}:${hash(data)}`
  })
  return hash(JSON.stringify([result.answer, pictures]))
}

async function small() {
  const { default: sharp } = await import('sharp')
  return sharp(photo()).resize(1000).jpeg({ quality: 80, chromaSubsampling: '4:2:0' }).toBuffer()
}

/** Install an archive beside the jobs, as an application would, and run each job once here. */
export async function stage(
  kind: Build,
  archive: string,
  names: readonly HostedJob[],
  app: string,
) {
  const t = target(archive)
  try {
    const library = join(app, 'node_modules/purejsimage')
    mkdirSync(library, { recursive: true })
    for (const name of ['package.json', 'dist'])
      cpSync(join(t.root, name), join(library, name), { recursive: true })
    const manifest: unknown = JSON.parse(readFileSync(join(library, 'package.json'), 'utf8'))
    assert(record(manifest) && record(manifest.exports))
    const source = join(app, 'source')
    cpSync(join(import.meta.dirname, 'jobs'), source, { recursive: true })
    for (const name of ['png.ts', 'resize.ts'])
      cpSync(join(import.meta.dirname, name), join(source, name))
    cpSync(
      join(import.meta.dirname, '../../examples/cloudflare-dynamic-worker/jobs/plane.ts'),
      join(source, 'plane.ts'),
    )
    if (!manifest.exports['./cite/pdf']) {
      const file = join(source, 'cite.ts')
      writeFileSync(file, readFileSync(file, 'utf8').replace('/cite/pdf', '/cite'))
    }
    const shared = {
      tsconfigRaw: {},
      bundle: true,
      minify: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      logLevel: 'error',
      banner: {
        js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);",
      },
    } as const
    await build({
      ...shared,
      entryPoints: [join(import.meta.dirname, 'hosted-handler.ts')],
      outfile: join(app, 'index.mjs'),
    })
    writeFileSync(join(app, 'small.jpg'), await small())
    const staged = []
    for (const job of names) {
      const { module, input } = jobs[job]
      const file = join(app, `${job}.mjs`)
      await build({
        ...shared,
        entryPoints: [join(source, `${module}.ts`)],
        outfile: file,
        ...(kind !== 'bundled' && { packages: 'external' }),
      })
      const bytes = new Uint8Array(await jobs[job].bytes())
      const code = readFileSync(file)
      const { run }: { run(bytes: Uint8Array): Promise<unknown> } = await import(
        pathToFileURL(file).href
      )
      // An older version may not have the option or import that a job uses.
      const expected = await run(bytes.slice()).then(digest, (error: unknown) =>
        error instanceof Error ? error : Error(String(error)),
      )
      if (expected instanceof Error && kind !== 'baseline') throw expected
      staged.push({
        job,
        expected,
        bytes,
        input: { id: input, bytes: bytes.length, sha256: hash(bytes) },
        bundle: { bytes: code.length, sha256: hash(code), path: module, version: t.version },
      })
    }
    return { sha256: t.sourceHash, staged }
  } finally {
    t.close()
  }
}
