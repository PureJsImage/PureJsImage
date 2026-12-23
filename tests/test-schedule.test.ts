import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  balanceFiles,
  duration,
  durationKey,
  shardWorkers,
  slowShardCount,
} from '../scripts/test-schedule.ts'
import { slowTests } from '../vitest.config.ts'

describe('test scheduling', () => {
  it.each([slowShardCount, 3])(
    'partitions every slow file exactly once across %i runners',
    (count) => {
      const shards = balanceFiles(slowTests, count, shardWorkers)
      expect(shards).toHaveLength(count)
      expect(shards.flatMap((s) => s.files).sort()).toEqual([...slowTests].sort())
      expect(shards.every((s) => s.files.length > 0)).toBe(true)
      expect(slowTests.every((path) => existsSync(path))).toBe(true)
      expect(shards).toEqual(balanceFiles([...slowTests].reverse(), count, shardWorkers))
      const longest = [...slowTests].sort((a, b) => duration(b) - duration(a)).slice(0, count)
      expect(shards.map((s) => s.files[0]).sort()).toEqual(longest.sort())
    },
  )

  it('keeps compact and exhaustive timing hints independent for JPEG XL only', () => {
    const photo = 'tests/jpegxl-cone-selection.test.ts'
    expect(durationKey(photo, false)).toBe(photo)
    expect(durationKey(photo, true)).toBe(`exhaustive:${photo}`)
    expect(durationKey('tests/jpeg.test.ts', true)).toBe('tests/jpeg.test.ts')
  })

  it('accounts for concurrent workers, ties and newly discovered files', () => {
    const files = ['a', 'b', 'd', 'c', 'new']
    const estimate = (name: string) => (name === 'new' ? 0 : 100_000)
    const shards = balanceFiles(files, 2, 2, estimate)
    expect(shards).toEqual([
      { files: ['a', 'c', 'new'], wallMs: 160_000 },
      { files: ['b', 'd'], wallMs: 100_000 },
    ])
    expect(() => balanceFiles(['a', 'a'], 2, 2)).toThrow(/Duplicate/)
    expect(() => balanceFiles(files, 6, 2)).toThrow(/shards/)
    expect(() => balanceFiles(files, 2, 0)).toThrow(/worker/)
  })
})
