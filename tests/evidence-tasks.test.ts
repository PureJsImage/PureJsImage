import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { grade } from '../benchmark/evidence/score.ts'
import { ids, prompt, tasks } from '../benchmark/evidence/tasks.ts'
import type { Truth } from '../benchmark/evidence/truth.ts'

let root = ''
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'evidence-tasks-'))
  mkdirSync(join(root, 'files'))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Fields = Record<string, unknown>
let count = 0
/** Writes an answer into a folder of its own and returns the verdict. */
async function verdict(
  truth: Truth,
  answer: unknown,
  bring: (folder: string) => unknown = () => {},
) {
  const folder = join(root, `answer-${count++}`)
  mkdirSync(folder)
  await bring(folder)
  writeFileSync(
    join(folder, 'answer.json'),
    typeof answer === 'string' ? answer : JSON.stringify(answer),
  )
  return (await grade(truth, join(root, 'files'), folder)).verdict
}

it('has 24 tasks that a person could have written, with at least 8 easy ones', () => {
  expect(ids).toHaveLength(24)
  expect(ids.filter((id) => 'easy' in tasks[id]).length).toBeGreaterThanOrEqual(8)
  const families = Object.groupBy(ids, (id) => tasks[id].family)
  expect([families.reports?.length, families.data?.length, families.pictures?.length]).toEqual([
    10, 7, 7,
  ])
  const hashes = JSON.parse(readFileSync('benchmark/evidence/hashes.json', 'utf8'))
  expect(Object.keys(hashes.files)).toEqual(ids)
  for (const id of ids) {
    const sentences = tasks[id].request.split(/(?<=[.?])\s/).length
    expect(sentences, id).toBeGreaterThanOrEqual(3)
    expect(sentences, id).toBeLessThanOrEqual(8)
    expect(prompt(id)).not.toMatch(
      /purejsimage|\bsharp\b|pdfto|poppler|python|numpy|pillow|magick|opencv/i,
    )
  }
})

describe('measured data', () => {
  const width = 24
  const height = 20
  const values = Array.from({ length: width * height }, (_, i) =>
    i === 45 ? null : Math.sin(i / 5) + Math.cos((i % width) / 3) * 2 + ((i * 37) % 11) / 20,
  )
  const at = [12, 9] as const
  const value = values[9 * width + 12] ?? 0
  const truth: Truth = {
    answer: ['12,9'],
    items: ['12,9', '13,9', '21,1'],
    gaps: [{ item: '21,1', name: 'height', reasons: ['not-stated'] }],
    values: [
      {
        item: '12,9',
        name: 'height',
        value,
        tolerance: 1e-4,
        unit: 'nm',
        places: [{ file: 'map.bin', at, map: 'height' }],
      },
    ],
    maps: { height: { width, height, values } },
  }
  /** A picture of the 15 × 15 samples around a place, 8 pixels for each sample. */
  const picture =
    (x: number, y: number, turn = 1) =>
    async (folder: string) => {
      const gray = Uint8Array.from({ length: 225 }, (_, i) => {
        const sample = values[(y - 7 + Math.floor(i / 15)) * width + x - 7 + (i % 15)] ?? -3
        return 128 + turn * 30 * sample
      })
      await sharp(gray, { raw: { width: 15, height: 15, channels: 1 } })
        .resize(120, 120, { kernel: 'nearest' })
        .png()
        .toFile(join(folder, 'a.png'))
    }
  const one: Fields = {
    item: '12,9',
    name: 'height',
    value,
    unit: 'nm',
    file: 'map.bin',
    at,
    picture: 'a.png',
  }
  const gap = { item: '21,1', name: 'height', reason: 'not-stated' }
  const answer = (change: Fields = {}, more: Fields = {}) => ({
    ...{ answer: ['12,9'], values: [{ ...one, ...change }], gaps: [gap] },
    ...more,
  })
  it('accepts a good answer', async () => {
    expect(await verdict(truth, answer(), picture(12, 9))).toBe('right')
  })
  it('takes the same place in another form, and a gap that need not be reported', async () => {
    const more = { item: '21,1', name: 'width', reasons: ['not-stated'], optional: true } as const
    const wider = { ...truth, gaps: [...truth.gaps, more] }
    const other = { ...answer({ item: '12, 9', file: './map.bin' }), answer: [' 12, 9'] }
    const named = { ...gap, name: 'width' }
    expect(await verdict(wider, other, picture(12, 9))).toBe('right')
    expect(await verdict(wider, { ...other, gaps: [gap, named] }, picture(12, 9))).toBe('right')
    expect(await verdict(truth, { ...other, gaps: [gap, named] }, picture(12, 9))).toBe(
      'wrong-value',
    )
  })
  it('takes a unit in each of its Unicode forms', async () => {
    const micro = { ...truth, values: truth.values.map((entry) => ({ ...entry, unit: '\u00b5m' })) }
    expect(await verdict(micro, answer({ unit: '\u03bcm' }), picture(12, 9))).toBe('right')
    expect(await verdict(micro, answer({ unit: 'mm' }), picture(12, 9))).toBe('wrong-value')
  })
  it('names what is wrong with a bad one', async () => {
    const good = picture(12, 9)
    const cases = [
      ['wrong-value', answer({ value: value + 0.01 }), good],
      ['wrong-value', answer({ unit: 'µm' }), good],
      ['wrong-value', answer({ value: String(value) }), good],
      ['wrong-value', answer({}, { answer: ['12,9', '13,9'] }), good],
      ['wrong-place', answer({ at: [13, 9] }), picture(13, 9)],
      ['no-evidence', answer(), picture(13, 9)],
      ['no-evidence', answer(), picture(12, 9, -1)],
      ['no-evidence', answer({ picture: undefined }), good],
      ['no-evidence', answer({ picture: '../files/a.png' }), good],
      ['invented', answer({}, { values: [one, { ...one, item: '21,1' }], gaps: [] }), good],
      ['invented', answer({}, { answer: ['12,9', '99,99'] }), good],
      ['missing', answer({}, { gaps: [] }), good],
      ['missing', answer({}, { values: [] }), good],
      [
        'unreadable',
        answer({}, { values: Array.from({ length: 100 }, (_, x) => ({ ...one, at: [x, 9] })) }),
        good,
      ],
      ['unreadable', answer({ boxes: [] }), good],
      ['unreadable', '{ "answer": ', good],
    ] as const
    for (const [expected, given, bring] of cases)
      expect(await verdict(truth, given, bring), JSON.stringify(given).slice(0, 300)).toBe(expected)
  })
  it('does not follow a link', async () => {
    await picture(12, 9)(join(root, 'files'))
    const linked = (folder: string) => symlinkSync(join(root, 'files/a.png'), join(folder, 'a.png'))
    expect(await verdict(truth, answer(), linked)).toBe('no-evidence')
    const folder = join(root, 'linked')
    mkdirSync(folder)
    writeFileSync(join(root, 'answer.json'), JSON.stringify(answer()))
    symlinkSync(join(root, 'answer.json'), join(folder, 'answer.json'))
    expect(await grade(truth, join(root, 'files'), folder)).toMatchObject({
      verdict: 'unreadable',
      reason: 'answer.json is missing',
    })
  })
})

/** A page with three devices, written by hand. */
function smallPdf() {
  const rows = [
    ['K-1', '41.8'],
    ['K-2', '57.3'],
    ['K-3', '46.9'],
  ] as const
  const text = rows.map(
    ([name, power], i) =>
      `1 0 0 1 60 ${700 - 24 * i} Tm (${name}) Tj 1 0 0 1 300 ${700 - 24 * i} Tm (${power}) Tj`,
  )
  const stream = `BT /F 11 Tf ${text.join(' ')} ET`
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>',
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  let file = '%PDF-1.4\n'
  const starts = objects.map((body, i) => {
    const start = file.length
    file += `${i + 1} 0 obj${body}endobj\n`
    return start
  })
  const table = starts.map((start) => `${String(start).padStart(10, '0')} 00000 n \n`).join('')
  return `${file}xref\n0 6\n0000000000 65535 f \n${table}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${file.length}\n%%EOF\n`
}
const drawn = spawnSync('pdftoppm', ['-v']).error === undefined
describe.skipIf(!drawn)('a page', () => {
  const box = [300 / 600, 92 / 800, 322 / 600, 101 / 800] as const
  const row = (index: number, whole = false) =>
    whole ? [0, 0, 1, 1] : [0.08, (88 + 24 * index) / 800, 0.6, (105 + 24 * index) / 800]
  const place = { file: 'k.pdf', page: 1, box }
  const truth: Truth = {
    ...{ answer: ['K-1'], items: ['K-1', 'K-2', 'K-3'], gaps: [] },
    values: [{ item: 'K-1', name: 'power', value: 41.8, unit: 'W', places: [place] }],
  }
  const show = (part: readonly number[]) => async (folder: string) => {
    const page = spawnSync('pdftoppm', ['-r', '130', '-png', join(root, 'files/k.pdf')]).stdout
    const { width, height } = await sharp(page).metadata()
    const [left = 0, top = 0, right = 1, bottom = 1] = part
    await sharp(page)
      .extract({
        ...{ left: Math.round(left * width), top: Math.round(top * height) },
        width: Math.round((right - left) * width),
        height: Math.round((bottom - top) * height),
      })
      .png()
      .toFile(join(folder, 'a.png'))
  }
  const answer = (change: Fields = {}) => ({
    ...{ answer: ['K-1'], gaps: [] },
    values: [
      {
        ...{
          item: 'K-1',
          name: 'power',
          value: 41.8,
          unit: 'W',
          file: 'k.pdf',
          page: 1,
          box: row(0),
          picture: 'a.png',
        },
        ...change,
      },
    ],
  })
  beforeAll(() => writeFileSync(join(root, 'files/k.pdf'), smallPdf(), 'latin1'))
  it('takes the row of the value and refuses every other place', async () => {
    expect(await verdict(truth, answer(), show(row(0)))).toBe('right')
    expect(await verdict(truth, answer(), show(row(1)))).toBe('no-evidence')
    expect(await verdict(truth, answer(), show(row(0, true)))).toBe('no-evidence')
    expect(await verdict(truth, answer({ box: row(1) }), show(row(1)))).toBe('wrong-place')
    expect(await verdict(truth, answer({ box: row(0, true) }), show(row(0, true)))).toBe(
      'wrong-place',
    )
    expect(await verdict(truth, answer({ page: 2 }), show(row(0)))).toBe('wrong-place')
    expect(await verdict(truth, answer({ value: 57.3, box: row(1) }), show(row(1)))).toBe(
      'wrong-value',
    )
  })
})
