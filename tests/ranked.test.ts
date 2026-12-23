import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { findCopies as browserCopies } from '../src/browser.ts'
import { findCopies, inspect } from '../src/index.ts'
import { scan } from '../src/inspect/node.ts'

it('keeps the list name and reopens its path in Node', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'named-'))
  try {
    const input = join(dir, 'original.png')
    const index = join(dir, 'index')
    await writeFile(
      input,
      await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
        .png()
        .toBuffer(),
    )
    const files = [{ name: 'a.png', input }]
    const a = await findCopies(files, { index })
    expect(a.files).toMatchObject([{ name: 'a.png', picture: { file: input } }])
    const b = await findCopies(files, { index, of: input })
    expect(b.reused).toBe(1)
    expect(b.places).toMatchObject([{ kind: 'identical', picture: { file: input } }])
    await expect(findCopies(files, { index: input })).rejects.toThrow('index')
    await expect(findCopies([{ name: 'a.png', input: 'https://example.org/a' }])).rejects.toThrow(
      'URLs',
    )
    await expect(Reflect.apply(browserCopies, undefined, [files])).rejects.toThrow(
      'A browser cannot open a path',
    )
    await expect(Reflect.apply(inspect, undefined, [files])).rejects.toThrow('one path')
    await expect(Reflect.apply(inspect, undefined, [input, { companions: files }])).rejects.toThrow(
      'nearby files',
    )
    await expect(Reflect.apply(scan, undefined, [files])).rejects.toThrow('scanDirectory')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
