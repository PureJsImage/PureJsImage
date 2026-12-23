import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openImage } from '../src/blocks/open-node.ts'
import { inspect } from '../src/inspect/node.ts'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'main-file-'))
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

it.each([
  ['brain+orig.BRIK.gz', 'brain+orig.HEAD'],
  ['phantom.REC', 'phantom.PAR'],
  ['moon.IMG', 'moon.LBL'],
  ['LDEM_4.IMG', 'ldem_4.lbl'],
  ['mars.cub', 'mars.lbl'],
  ['scan/Data0000.dat', 'scan.mrxs'],
  ['scan/Index.dat', 'scan.mrxs'],
  ['heights.hdr', 'heights.bil'],
  ['detector.hdr', 'detector.mib'],
  ['a/b/MTD_TL.xml', 'MTD_MSIL2A.xml'],
  ['annotation/s1a-ew-grd-hh-001.xml', 'manifest.safe'],
])('names the main file for %s', async (part, main) => {
  await mkdir(join(folder, dirname(part)), { recursive: true })
  const path = join(folder, part)
  await writeFile(path, new Uint8Array(100))
  expect((await inspect(path)).message).not.toContain('instead')
  await writeFile(join(folder, main), 'header')
  const message = `Open "${'../'.repeat(part.split('/').length - 1)}${main}" instead.`
  await expect(openImage(path)).rejects.toThrow(message)
})

it('does not suggest links or arbitrary files with a matching name', async () => {
  const path = join(folder, 'moon.IMG')
  await writeFile(path, new Uint8Array(100))
  await symlink(path, join(folder, 'moon.LBL'))
  await writeFile(join(folder, 'moon.PAR'), 'header')
  expect((await inspect(path)).message).not.toContain('instead')
})

it('does not choose between two main files', async () => {
  const path = join(folder, 'heights.hdr')
  await writeFile(path, new Uint8Array(100))
  await writeFile(join(folder, 'heights.bil'), 'data')
  await writeFile(join(folder, 'heights.bip'), 'data')
  expect((await inspect(path)).message).not.toContain('instead')
})

it('names the missing data for an ENVI header and opens a complete pair', async () => {
  const path = join(folder, 'scene.hdr')
  const header =
    'ENVI\nsamples = 2\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 2\ninterleave = bsq\nbyte order = 0\n'
  await writeFile(path, header)
  expect(await inspect(path)).toMatchObject({
    code: 'MISSING_COMPANION',
    message: expect.stringContaining('scene.img'),
  })
  await writeFile(join(folder, 'scene.img'), new Uint8Array(4))
  expect((await inspect(path)).status).toBe('open')
  // A compressed file has an unexpected size, so it does not find its header by itself.
  await writeFile(path, `${header}file compression = 1\n`)
  await writeFile(join(folder, 'scene.img'), gzipSync(new Uint8Array(4)))
  expect((await inspect(join(folder, 'scene.img'))).message).toContain('Open "scene.hdr" instead.')
  // A header of another format is no main file.
  await writeFile(path, 'NROWS 1')
  expect((await inspect(join(folder, 'scene.img'))).message).not.toContain('instead')
})

it.each(['bsq', 'bil', 'bip', 'sli'])('finds ENVI data named .%s', async (kind) => {
  const path = join(folder, 'scene.hdr')
  await writeFile(
    path,
    `ENVI\nsamples = 2\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n`,
  )
  await writeFile(join(folder, `scene.${kind}`), new Uint8Array([3, 4]))
  expect([...(await openImage(path).pixels()).data]).toEqual([3, 4])
  // The usual name still wins, and two files named after an order need a choice.
  await writeFile(join(folder, kind === 'bip' ? 'scene.bil' : 'scene.bip'), new Uint8Array([5, 6]))
  expect((await inspect(path)).status).not.toBe('open')
  await writeFile(join(folder, 'scene.img'), new Uint8Array([7, 8]))
  expect([...(await openImage(path).pixels()).data]).toEqual([7, 8])
})
