import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { purejsimage } from '@purejsimage/just-bash'
import { Bash, OverlayFs, type SecurityViolation } from 'just-bash'
import { fixture, pdf } from './files.ts'

const picture = await fixture('tests/fixtures/format-check/gimp.psd')
const folder = await mkdtemp(join(tmpdir(), 'purejsimage-just-bash-'))
after(() => rm(folder, { recursive: true, force: true }))
const secret = join(folder, 'secret.psd')
await writeFile(secret, picture)

let requests = 0
const server = createServer((_, response) => {
  requests++
  response.end(picture)
}).listen(0, '127.0.0.1')
after(() => server.close())
await new Promise((ready) => server.once('listening', ready))
const { port } = server.address() as AddressInfo

const violations: SecurityViolation[] = []
const defenseInDepth = { enabled: true, onViolation: (v: SecurityViolation) => violations.push(v) }

/** Every command that opens a file. */
const uses = (path: string) => [
  `purejsimage inspect '${path}'`,
  `purejsimage view '${path}' --output v.png`,
  `purejsimage text '${path}'`,
  `purejsimage convert '${path}' c.png`,
]

test('a file of the computer cannot be reached', async () => {
  const bash = new Bash({
    cwd: '/work',
    files: { '/work/own.psd': picture },
    customCommands: [purejsimage()],
    defenseInDepth,
  })
  assert.equal((await bash.exec('purejsimage inspect own.psd')).exitCode, 0)
  await bash.exec(
    `ln -s '${secret}' link.psd; ln -s '../..${secret}' up.psd; ln -s '${folder}' out`,
  )
  for (const path of [
    secret,
    `../../../..${secret}`,
    `/work/../..${secret}`,
    'link.psd',
    'up.psd',
    'out/secret.psd',
    `file://${secret}`,
    `http://127.0.0.1:${port}/secret.psd`,
  ])
    for (const line of uses(path)) {
      const { exitCode, stdout, stderr } = await bash.exec(line)
      assert.equal(exitCode, 1, line)
      assert.equal(stdout, '')
      assert.match(stderr, /There is no file at|does not use the network|cannot be opened/)
      assert.equal(stderr.trim().split('\n').length, 1)
    }
  // Writing outside stays in the memory of the shell.
  const real = join(folder, 'made.png')
  assert.equal((await bash.exec(`purejsimage convert own.psd '${real}'`)).exitCode, 0)
  assert.deepEqual(await readdir(folder), ['secret.psd'])
  assert.equal(requests, 0)
})

test('a folder of the computer that is mounted for reading stays as it is', async () => {
  const project = join(folder, 'project')
  await mkdir(project)
  await writeFile(join(project, 'own.psd'), picture)
  await symlink(secret, join(project, 'link.psd'))
  const overlay = new OverlayFs({ root: project })
  const bash = new Bash({
    fs: overlay,
    cwd: overlay.getMountPoint(),
    customCommands: [purejsimage()],
    defenseInDepth,
  })
  const made = await bash.exec('purejsimage view own.psd && ls')
  assert.equal(made.exitCode, 0, made.stderr)
  assert.match(made.stdout, /own-view\.png\n/)
  for (const path of ['link.psd', '../secret.psd', secret])
    for (const line of uses(path)) assert.equal((await bash.exec(line)).exitCode, 1, line)
  assert.deepEqual((await readdir(project)).sort(), ['link.psd', 'own.psd'])

  // The file system has a limit of its own, and the error names it.
  const strict = new OverlayFs({ root: project, maxFileReadSize: 100 })
  const small = new Bash({
    fs: strict,
    cwd: strict.getMountPoint(),
    customCommands: [purejsimage()],
    defenseInDepth,
  })
  const large = await small.exec('purejsimage view own.psd')
  assert.equal(large.exitCode, 1)
  assert.match(
    large.stderr,
    /cannot be read: it is larger than maxFileReadSize of this file system/,
  )
  await rm(project, { recursive: true })
})

test('the parts that a file needs load while the protection of just-bash is on', async () => {
  const files = {
    'a.avif': 'tests/fixtures/values/10.avif',
    'a.dcm': 'tests/fixtures/dicom/synthetic-explicit-le.dcm',
    'a.exr': 'tests/fixtures/exr/0-f2.exr',
    'a.jp2': 'tests/fixtures/jpeg2000/terminal-ff.jp2',
    'a.jpg': 'tests/fixtures/geo/synthetic-rmf-tile.jpg',
    'a.jxl': 'benchmark/fixtures/jpegxl/conformance-alpha-triangles.jxl',
    'a.psd': 'tests/fixtures/format-check/im.psd',
    'a.qoi': 'tests/fixtures/small-codecs/city-16x16-reference.qoi',
    'a.tif': 'tests/fixtures/cog/classic-deflate-rgb-nodata.tif',
    'a.webp': 'tests/fixtures/webp/simple-filter-256x160.webp',
  }
  const bash = new Bash({ customCommands: [purejsimage()], defenseInDepth, cwd: '/work' })
  for (const [name, path] of Object.entries(files))
    await bash.fs.writeFile(`/work/${name}`, await fixture(path))
  await bash.fs.writeFile('/work/a.pdf', pdf('One', 'Two'))
  for (const name of [...Object.keys(files), 'a.pdf --page 2']) {
    const { exitCode, stderr } = await bash.exec(
      `purejsimage view ${name} --max-edge 256 --output view.png --overwrite && file view.png`,
    )
    assert.equal(exitCode, 0, `${name} ${stderr}`)
  }
  assert.deepEqual(violations, [])
})
