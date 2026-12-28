import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { readResult, schema } from './result.ts'

test('reads the website example and rejects malformed results', () => {
  const file: unknown = JSON.parse(readFileSync(new URL('./example.json', import.meta.url), 'utf8'))
  const result = readResult(file)
  expect(result).toEqual(file)
  expect(result.rows.map((row) => row.status)).toEqual(['ok', 'untested'])
  expect(() => readResult({ ...result, schema: 'unknown' })).toThrow()
  const row = result.rows[0]
  for (const change of [
    { status: 'success' },
    { expected: 1 },
    { trial: 0 },
    { check: null },
    { bundle: { ...row?.bundle, sha256: 'bad' } },
    { timing: { ...row?.timing, warmMs: [Infinity] } },
    { memory: { ...row?.memory, guestSampleBytes: 1.5 } },
    { unavailable: { firstMs: 1 } },
  ]) {
    expect(() => readResult({ schema, rows: [{ ...row, ...change }] })).toThrow(/row 1/)
  }
})
