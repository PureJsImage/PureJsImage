import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { convert } from '../src/convert/node.ts'
import { inspect, readPoint, scanDirectory } from '../src/inspect/node.ts'
import { replaceManaged, writeNewFiles } from '../src/inspect/output.ts'

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const header =
  'ENVI\nsamples = 1\nlines = 1\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n'

let folder = ''
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'purejsimage-paths-'))
  await mkdir(join(folder, 'real'))
  await mkdir(join(folder, 'out'))
  await mkdir(join(folder, 'split'))
  await writeFile(join(folder, 'real', 'a.png'), pixel)
  await writeFile(join(folder, 'real', '4f1c'), pixel)
  await writeFile(join(folder, 'real', 'scan.dat'), Uint8Array.of(7))
  await writeFile(join(folder, 'real', 'scan.hdr'), header)
  await symlink(join(folder, 'real'), join(folder, 'linked'))
  await symlink(join(folder, 'out'), join(folder, 'linked-out'))
  await symlink(join(folder, 'real', 'a.png'), join(folder, 'link.png'))
  await symlink(join(folder, 'real', '4f1c'), join(folder, 'stored.png'))
  await writeFile(join(folder, 'split', 'scan.dat'), Uint8Array.of(7))
  await symlink(join(folder, 'real', 'scan.hdr'), join(folder, 'split', 'scan.hdr'))
})
afterAll(() => rm(folder, { recursive: true }))

it.each(['linked/a.png', 'link.png', 'stored.png'])('opens %s through a link', async (name) => {
  expect(await inspect(join(folder, name))).toMatchObject({ status: 'open', format: 'PNG' })
  expect((await convert(join(folder, name), { format: 'webp' })).width).toBe(1)
})

it('reads companions of a file in a linked folder, but no companion that is a link', async () => {
  expect((await readPoint(join(folder, 'linked', 'scan.dat'), { x: 0, y: 0 })).value).toBe(7)
  await expect(readPoint(join(folder, 'split', 'scan.dat'), { x: 0, y: 0 })).rejects.toThrow(
    'A companion file is a symbolic link.',
  )
})

it('scans a linked folder and writes to one', async () => {
  const { entries } = await scanDirectory(join(folder, 'linked'))
  expect(entries.length).toBeGreaterThan(1)
  const path = join(folder, 'linked-out', 'new.png')
  await writeNewFiles([{ path, data: pixel }])
  expect(await readdir(join(folder, 'out'))).toEqual(['new.png'])
  await expect(writeNewFiles([{ path, data: pixel }])).rejects.toThrow('exists already')
  await expect(writeNewFiles([{ path: join(folder, 'no', 'a.png'), data: pixel }])).rejects.toThrow(
    'There is no folder at',
  )
})

it.each([0o600, 0o666])('keeps permissions %i when replacing a file', async (mode) => {
  const rights = async (name: string) => (await stat(join(folder, 'real', name))).mode & 0o777
  const path = join(folder, 'real', `made-${mode}.png`)
  await writeNewFiles([{ path, data: pixel }])
  expect(await rights(`made-${mode}.png`)).toBe(await rights('a.png'))
  await chmod(path, mode)
  const before = await rights(`made-${mode}.png`)
  await replaceManaged(path, pixel)
  expect(await rights(`made-${mode}.png`)).toBe(before)
})

it('says which file does not exist', async () => {
  for (const name of ['missing.png', 'no/folder/missing.png']) {
    const path = join(folder, name)
    await expect(inspect(path)).rejects.toThrow(`There is no file at "${path}"`)
  }
  await expect(inspect(folder)).rejects.toThrow('is a folder')
})
