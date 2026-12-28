import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageDimensionsFromData } from 'image-dimensions'
import { PNG } from 'pngjs'
import { expect, test } from 'vitest'
import { hash } from '../isolates/check.mts'
import { handler, limits } from './local-handler.ts'
import { run } from './png.ts'

test('requires the requested cgroup, one CPU and no swap', () => {
  const settings = { 'memory.max': '134217728', 'memory.swap.max': '0', 'cpu.max': '100000 100000' }
  const read = (file: string) => Object.entries(settings).find(([key]) => key === file)?.[1] ?? ''
  expect(limits(read, 128)).toBe(128 * 1024 ** 2)
  expect(() => limits(read, 256)).toThrow()
  settings['memory.swap.max'] = 'max'
  expect(() => limits(read, 128)).toThrow()
  settings['memory.swap.max'] = '0'
  settings['cpu.max'] = 'max 100000'
  expect(() => limits(read, 128)).toThrow()
})

test('resizes PNG to JPEG and keeps small inputs at their original size', async () => {
  for (const [width, expected] of [
    [2048, 1024],
    [2, 2],
  ] as const) {
    const image = new PNG({ width, height: 4, fill: true })
    const result = await run(PNG.sync.write(image))
    expect(result.answer).toBe('image/jpeg')
    const jpeg = result.pictures[0]
    if (!jpeg) throw Error('No JPEG')
    expect(imageDimensionsFromData(jpeg)).toMatchObject({
      width: expected,
      height: width === 2 ? 4 : 2,
    })
  }
})

test('a changed input or wrong answer never reaches the destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lambda-test-'))
  try {
    const input = join(dir, 'input')
    const out = join(dir, 'out')
    writeFileSync(input, 'test')
    const wrong = async () => ({ answer: 'image/jpeg', pictures: [Uint8Array.of(0)] })
    for (const job of ['thumbnail', 'png-resize-jpeg', 'page'] as const) {
      await expect(handler(job, wrong, input, hash('other'), out)).rejects.toThrow('Input changed')
      await expect(handler(job, wrong, input, hash('test'), out)).rejects.toMatchObject({
        code: 'WRONG',
      })
      expect(existsSync(out)).toBe(false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
