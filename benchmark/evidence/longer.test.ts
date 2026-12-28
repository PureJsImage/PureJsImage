import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { grade } from './score.ts'
import { allIds, longerIds, prompt } from './tasks.ts'
import type { Truth } from './truth.ts'

const root = mkdtempSync(join(tmpdir(), 'evidence-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
function score(truth: Truth, answer: unknown) {
  writeFileSync(join(root, 'answer.json'), JSON.stringify(answer))
  return grade(truth, root, root)
}

it('offers eight more tasks with pinned inputs and no tool hints', () => {
  const hashes = JSON.parse(readFileSync(join(import.meta.dirname, 'longer-hashes.json'), 'utf8'))
  expect(Object.keys(hashes.files)).toEqual(longerIds)
  expect(longerIds).toHaveLength(8)
  expect(new Set(allIds).size).toBe(32)
  for (const id of longerIds) {
    const text = prompt(id)
    expect(text).toContain('answer.json')
    expect(text).not.toMatch(/purejsimage|pdfto|poppler|tesseract|sharp|python/i)
  }
})

const item = '8174.pdf',
  name = 'limit',
  unit = 'W',
  file = 'reports/8174.pdf'
const truth: Truth = {
  answer: [item],
  items: [item, 'B'],
  gaps: [],
  values: [
    { item, name, unit, value: '7.70', decimal: true, source: { file, page: 1 }, places: [] },
  ],
}
function submit(value: string | number, page = 1, extra: string[] = []) {
  return score(truth, {
    answer: [item, ...extra],
    values: [{ item, name, unit, file, page, value }],
    gaps: [],
  })
}
it('reports changes to printed digits separately from wrong values and places', async () => {
  expect((await submit('7.70')).changedDigits).toEqual([])
  for (const v of ['7.7', 7.7]) {
    const result = await submit(v)
    expect(result.verdict).toBe('right')
    expect(result.changedDigits).toHaveLength(1)
    expect(result.items).toEqual({ expected: 1, found: 1, false: 0, wrongPlace: 0 })
  }
  for (const v of [77, '7.71', '7.7000000000000001', '0x7']) {
    expect((await submit(v)).items).toEqual({ expected: 1, found: 0, false: 1, wrongPlace: 0 })
  }
  const result = await submit('7.70', 2, ['B', 'invented'])
  expect(result.verdict).toBe('invented')
  expect(result.items).toEqual({ expected: 1, found: 1, false: 2, wrongPlace: 1 })
})

it('checks the last CSV row, repeated places, missing data and extra channels', async () => {
  const map: Truth = {
    items: ['0,0', '1,0', '2,0'],
    answer: ['0,0', '2,0'],
    gaps: [],
    ratios: { width: 3, height: 1, values: [1.6, null, 2] },
    values: [
      {
        item: '2,0',
        name: 'spectrum',
        source: { file: 'a.wdf', at: [2, 0] },
        table: [[100, 234]],
        value: 2,
        places: [],
      },
    ],
  }
  const value = {
    item: '2,0',
    name: 'spectrum',
    value: 2,
    file: 'a.wdf',
    at: [2, 0],
    table: 'peak.csv',
  }
  const check = async (last: string, table = '100,234') => {
    writeFileSync(join(root, 'peak.csv'), `shift,counts\n${table}`)
    writeFileSync(join(root, 'places.csv'), `x,y,ratio\n0,0,1.6\n${last}`)
    return (await score(map, { answer: ['places.csv'], values: [value], gaps: [] })).verdict
  }
  expect(await check('"2","0","2"')).toBe('right')
  expect(await check('2,0,2.1')).toBe('wrong-value')
  expect(await check('1,0,2')).toBe('invented')
  expect(await check('0,0,1.6')).toBe('unreadable')
  expect(await check('2,0,2\nbad')).toBe('unreadable')
  expect(await check('2,0,2', '100,234\n101,0')).toBe('no-evidence')
})
