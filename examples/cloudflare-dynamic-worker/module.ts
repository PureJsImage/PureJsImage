import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

export const jobs = ['thumbnail', 'page', 'cite', 'plane', 'command'] as const
export type Job = (typeof jobs)[number]

export async function library(job: Job, checkout = false) {
  const contents =
    job === 'command'
      ? "export * from 'purejsimage/command'"
      : readFileSync(resolve(import.meta.dirname, 'jobs', `${job}.ts`), 'utf8')
  const { outputFiles, metafile } = await build({
    stdin: {
      contents,
      loader: 'ts',
      resolveDir: checkout ? resolve(import.meta.dirname, '../..') : import.meta.dirname,
    },
    tsconfigRaw: {},
    platform: 'browser',
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2024',
    write: false,
    metafile: true,
  })
  if (checkout)
    assert(
      Object.keys(metafile.inputs).every((p) => !p.includes('node_modules')),
      'Build the checkout first',
    )
  const text = outputFiles[0]?.text
  assert(text)
  for (const out of Object.values(metafile.outputs)) assert.deepEqual(out.imports, [])
  return text
}

if (import.meta.main) {
  const job = jobs.find((name) => name === process.argv[2])
  const path = process.argv[3]
  assert(job && path, `Pass ${jobs.join('|')} and an output path`)
  const text = await library(job, process.argv.includes('--checkout'))
  writeFileSync(path, text)
  console.log(job, Buffer.byteLength(text), 'bytes,', gzipSync(text).length, 'gzip')
}
