import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readJobJson, readMeasurementDirectory } from '../src/analysis/measurements/directory.ts'

it('bounds job files and accepts only regular files without symbolic links', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'measurement input '))
  try {
    const path = join(dir, 'job.json')
    await writeFile(path, '{"schemaVersion":1}')
    await expect(readJobJson(path, {})).resolves.toEqual({ schemaVersion: 1 })
    const link = join(dir, 'alias')
    await symlink(path, link)
    await expect(readJobJson(link, {})).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(readJobJson(dir, {})).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await writeFile(path, new Uint8Array(1024 * 1024 + 1))
    await expect(readJobJson(path, {})).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('explains which folder to give verify for incomplete or unrelated files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'measurement bundle '))
  try {
    await expect(readMeasurementDirectory(dir)).rejects.toThrow(
      /Missing complete.json.*complete measurement folder/,
    )
    const file = join(dir, 'other.txt')
    await writeFile(file, '')
    await expect(readMeasurementDirectory(file)).rejects.toThrow(/contains complete.json/)
    await expect(readMeasurementDirectory(dir)).rejects.toThrow(
      /Unexpected entry ".*as it was written/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
