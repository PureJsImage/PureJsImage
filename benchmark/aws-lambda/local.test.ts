import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageDimensionsFromData } from 'image-dimensions'
import { PNG } from 'pngjs'
import { expect, test } from 'vitest'
import { hash } from '../isolates/check.mts'
import { failureOf, readReport } from './hosted-plan.ts'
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

test('reads the report of a Lambda call and why a call failed', () => {
  const report =
    'REPORT RequestId: 1f\tDuration: 812.52 ms\tBilled Duration: 1251 ms\tMemory Size: 256 MB\tMax Memory Used: 141 MB\t'
  const log = (end: string) => `START RequestId: 1f\nEND RequestId: 1f\n${report}${end}\n`
  const warm = { durationMs: 812.52, billedMs: 1251, memoryMB: 256, maxMemoryMB: 141 }
  expect(readReport(log(''))).toEqual(warm)
  expect(readReport(log('Init Duration: 438.11 ms\t'))).toEqual({ ...warm, initMs: 438.11 })
  expect(readReport('START RequestId: 1f\n')).toBeUndefined()
  expect(
    failureOf('{"errorType":"Runtime.ExitError","errorMessage":"signal: killed"}').status,
  ).toBe('killed')
  expect(failureOf('Task timed out after 120.00 seconds').status).toBe('timeout')
  expect(failureOf('arn:aws:lambda:us-east-1:123456789012:function').reason).not.toContain('1234')
})
