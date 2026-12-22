import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
])('names the main file for %s', async (part, main) => {
  if (part.startsWith('scan/')) await mkdir(join(folder, 'scan'))
  const path = join(folder, part)
  await writeFile(path, new Uint8Array(100))
  expect((await inspect(path)).message).not.toContain('instead')
  await writeFile(join(folder, main), 'header')
  const message = `Open "${part.startsWith('scan/') ? '../' : ''}${main}" instead.`
  await expect(openImage(path)).rejects.toThrow(message)
})

it('does not suggest links or arbitrary files with a matching name', async () => {
  const path = join(folder, 'moon.IMG')
  await writeFile(path, new Uint8Array(100))
  await symlink(path, join(folder, 'moon.LBL'))
  await writeFile(join(folder, 'moon.PAR'), 'header')
  expect((await inspect(path)).message).not.toContain('instead')
})

it('names the missing data for an ENVI header and opens a complete pair', async () => {
  const path = join(folder, 'scene.hdr')
  await writeFile(
    path,
    'ENVI\nsamples = 2\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 2\ninterleave = bsq\nbyte order = 0\n',
  )
  expect(await inspect(path)).toMatchObject({
    code: 'MISSING_COMPANION',
    message: expect.stringContaining('scene.img'),
  })
  await writeFile(join(folder, 'scene.img'), new Uint8Array(4))
  expect((await inspect(path)).status).toBe('open')
})
