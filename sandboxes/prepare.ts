import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { hash, proofs } from '../benchmark/isolates/check.mts'
import { description, prepare, target } from '../benchmark/isolates/prepare.mts'
import { type Row, readResult, schema } from '../benchmark/isolates/result.ts'

const [, , dir, archive, extra] = process.argv
assert(
  dir && !extra && (!archive || archive.endsWith('.tgz')),
  'node sandboxes/prepare.ts NEW_DIRECTORY [PACK.tgz]',
)
mkdirSync(dir)
const staged = join(dir, 'package.tgz')
if (archive) copyFileSync(archive, staged)
else {
  const filename = execFileSync(
    'npm',
    [
      'pack',
      './.tmp/package',
      '--offline',
      '--ignore-scripts',
      '--loglevel=error',
      '--pack-destination',
      dir,
    ],
    { encoding: 'utf8' },
  ).trim()
  assert(/^purejsimage-[\w.+-]+\.tgz$/.test(filename), 'Unexpected npm pack output')
  renameSync(join(dir, filename), staged)
}
const t = target(staged)
try {
  const job = 'thumbnail'
  const { assets, bundle } = await prepare(t, job, false)
  copyFileSync(join(assets, 'thumbnail.mjs'), join(dir, 'thumbnail.mjs'))
  copyFileSync(join(assets, 'thumbnail.bin'), join(dir, 'geyser.jpg'))
  copyFileSync(join(import.meta.dirname, 'install.sh'), join(dir, 'install.sh'))
  const integrity = `sha512-${createHash('sha512').update(readFileSync(staged)).digest('base64')}`
  const result = await build({
    entryPoints: [join(import.meta.dirname, 'run.ts')],
    outfile: join(dir, 'run.mjs'),
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const runner = result.outputFiles[0]
  assert(runner)
  writeFileSync(runner.path, runner.contents)
  const row: Row = {
    job,
    mode: 'sandbox',
    trial: 1,
    pass: 'time',
    location: 'local',
    status: 'untested',
    expected: true,
    reason: 'Prepared only',
    input: description(job),
    bundle,
    api: 'purejsimage/browser',
    destination: 'collect',
    settings: { calls: 1, sha256: t.sourceHash, integrity, runnerSha256: hash(runner.contents) },
    check: proofs.thumbnail,
    timing: null,
    memory: null,
    unavailable: {},
  }
  const expected = readResult({ schema, rows: [row] })
  writeFileSync(join(dir, 'expected.json'), JSON.stringify(expected, null, 2))
  console.log(JSON.stringify({ bundle, archiveSha256: t.sourceHash, integrity }))
} finally {
  t.close()
}
