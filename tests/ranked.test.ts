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

it('counts identical misses once before trying the next picture', async () => {
  const tiny = (light: number) =>
    sharp(Uint8Array.of(0, light, 0, light), { raw: { width: 2, height: 2, channels: 1 } })
      .png()
      .toBuffer()
  const a = await tiny(150),
    b = await tiny(220)
  const checked: string[] = []
  const result = await findCopies(
    Array.from({ length: 36 }, (_, i) => ({
      name: `${String(i).padStart(2, '0')}.png`,
      input: i < 30 ? a : b,
    })),
    {
      of: await tiny(180),
      onProgress(e) {
        if (e.phase === 'verify') checked.push(e.file)
      },
    },
  )
  expect(checked).toEqual(['00.png', '30.png'])
  expect(result.unchecked).toBe(0)
  expect(result.places).toEqual([])
})

it('distinguishes a repeated pattern from a grid with distinct cells', async () => {
  const { locate } = await import('../src/index.ts')
  function board(step: number, distinct = false) {
    const width = distinct ? 192 : 960,
      height = 144
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = Math.floor((i % width) / step),
        y = Math.floor(i / width / step)
      return distinct ? (x * 19 + y * 71 + x * y * 43) % 256 : ((x + y) % 2) * 255
    })
    return sharp(pixels, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer()
  }
  expect(await locate(await board(12), { in: await board(13) })).toMatchObject({
    answer: 'unclear',
    reason: expect.stringMatching(/repeat/),
  })
  const grid = await board(12, true)
  const jpg = await sharp(grid).resize(160).jpeg().toBuffer()
  expect(await locate(grid, { in: jpg })).toMatchObject({ answer: 'yes', kind: 'copy' })
})

it('keeps each sample when a crop already fits the preview bounds', async () => {
  const width = 45,
    height = 30
  const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 57)
  const png = await sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  const region = { x: 2, y: 1, width: 40, height: 26 }
  const expected = await sharp(png)
    .extract({ left: 2, top: 1, width: 40, height: 26 })
    .raw()
    .toBuffer()
  const { preview } = await import('../src/inspect/node.ts')
  const image = await preview(png, { width: 40, height: 26, region })
  expect(await sharp(image.bytes).removeAlpha().raw().toBuffer()).toEqual(expected)
})
