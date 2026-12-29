import assert from 'node:assert/strict'
import { readFileSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { isUint8Array } from 'node:util/types'
import { build } from 'esbuild'
import { hash, verify } from '../isolates/check.mts'
import { description, prepare, type Target } from '../isolates/prepare.mts'
import { record } from '../isolates/result.ts'

export const jobs = ['thumbnail', 'png-resize-jpeg', 'page'] as const
export type Job = (typeof jobs)[number]
export const apis = {
  thumbnail: 'purejsimage/browser',
  'png-resize-jpeg': 'purejsimage',
  page: 'purejsimage/pdf-pages',
} as const
export const pngProof = {
  kind: 'jpeg',
  digest: 'a9ba0567f97ff893275600066b9a783f7fac4269aae192ff1580d7192bce5879',
}

export function checkedOutput(job: Job, result: unknown) {
  assert(record(result) && Array.isArray(result.pictures) && result.pictures.length === 1)
  const output: unknown = result.pictures[0]
  assert(isUint8Array(output))
  if (job === 'png-resize-jpeg') {
    assert.equal(result.answer, 'image/jpeg')
    assert.equal(hash(output), pngProof.digest)
  } else verify(job, result)
  return output
}

/** Build one job against an unpacked package. The input lies beside it as JOB.bin. */
export async function prepareJob(t: Target, job: Job, gradient: string) {
  return job === 'png-resize-jpeg'
    ? png(t, gradient)
    : { ...(await prepare(t, job, true)), input: description(job) }
}

async function png(t: Target, input: string) {
  const data = readFileSync(input)
  const sha256 = hash(data)
  assert.equal(
    sha256,
    '3cb67d0ce361dbbf1d44b8e280db8a7bb68fe4e33566837ddfe64809d38e60c5',
    'Expected rgba-gradient-4000x3000.png',
  )
  const assets = t.consumer
  symlinkSync(resolve(input), join(assets, 'png-resize-jpeg.bin'))
  const file = join(assets, 'png-resize-jpeg.mjs')
  const result = await build({
    entryPoints: [join(import.meta.dirname, 'png.ts')],
    outfile: file,
    tsconfigRaw: {},
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    metafile: true,
  })
  const code = readFileSync(file)
  const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports)
  assert(imports.length)
  const entries = imports.map((item) => {
    const path = relative(t.root, createRequire(file).resolve(item.path))
    assert(path.startsWith('dist/'), 'PNG job resolved outside candidate')
    return path
  })
  return {
    assets,
    bundle: {
      version: t.version,
      path: entries.join(', '),
      sha256: hash(code),
      bytes: code.length,
    },
    input: { id: 'rgba-gradient-4000x3000', bytes: data.length, sha256 },
  }
}
