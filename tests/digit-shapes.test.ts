import { expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/index.ts'
import { type Turn, turnedBack } from '../src/cite/turn.ts'
import { type ReadWord, readText } from '../src/pdf-pages/node.ts'
import { drawn, sheet } from './helpers/cite.ts'
import { readerOf, scanOf } from './helpers/scan.ts'
import { stackTiff } from './helpers/stack-tiff.ts'

it('keeps both readings of 310 and marks only the one printed as 370', async () => {
  const table = drawn([5, 75, 145], 190, [
    ['Fan', 'Power'],
    ['High', '370'],
    ['Low', '310'],
    ['A', '717'],
    ['B', '171'],
    ['C', '771'],
    ['D', '117'],
  ])
  const original = sheet(table.words, table.lines, '', '168 204')
  const words = readerOf(original, (word) =>
    word.text === '370' ? { ...word, text: '310', confidence: 0.87 } : word,
  )
  const input = await scanOf(original)
  const answer = await cite(input, { row: 'High', heading: 'Power', words })
  expect(answer.found).toBe('unclear')
  expect(answer.reason).toContain('The "1" in "310" looks like a "7" elsewhere on this page.')
  const correct = await cite(input, { row: 'Low', heading: 'Power', words })
  expect(correct.reason).not.toContain('looks like')
  const tables = await readTables(input, { words })
  const values = tables.tables
    .flatMap((t) => t.rows.flatMap((row) => row.values))
    .filter((v) => v.text === '310')
  expect(values[0]?.sure).toBe(false)
  expect(values[0]?.notes.join(' ')).toContain('looks like a "7"')
})

/** White digits in a caption strip along the bottom. */
function picture(pages: string[][], turn: Turn = 0) {
  const width = 240
  const size = { width, height: width }
  const words: ReadWord[][] = []
  const input = stackTiff(pages.length, width, (frame, data) => {
    const row: ReadWord[] = []
    words.push(row)
    function put(x: number, y: number, shade: number) {
      const p = turnedBack({ x, y, width: 1, height: 1 }, size, turn)
      data[p.y * width + p.x] = shade
    }
    for (let y = 0; y < 180; y++) for (let x = 0; x < width; x++) put(x, y, 80 + ((x * y) % 120))
    for (const [j, text] of (pages[frame] ?? []).entries()) {
      const left = 6 + (j % 4) * 58
      const top = j < 4 ? 190 : 213
      row.push({
        text,
        ...turnedBack({ x: left, y: top, width: text.length * 14 - 3, height: 18 }, size, turn),
      })
      for (let i = 0; i < text.length; i++) {
        const first = left + i * 14
        for (let y = 0; y < 18; y++) {
          const seven = text[i] === '7'
          const x = seven ? first + 8 - Math.floor(y / 2) : first + 4
          if (y < 2 && seven) for (let c = 0; c < 10; c++) put(first + c, top + y, 255)
          else if (!seven && y >= 16) for (let c = 1; c < 9; c++) put(first + c, top + y, 255)
          else {
            put(x, top + y, 255)
            put(x + 1, top + y, 255)
          }
        }
      }
    }
  })
  return { name: 'digits.tif', input, words }
}

async function doubts(files: ReturnType<typeof picture>[], read: string) {
  const rows = files.flatMap((f) => f.words)
  const results = []
  for await (const page of readText(files, {
    words: () => ({
      by: 'reader',
      words: (rows.shift() ?? []).map((w) => (w.text === '171' ? { ...w, text: read } : w)),
    }),
  })) {
    if ('error' in page) throw Error(page.error)
    expect(page.lines.flat().map((w) => w[0])).not.toContain('171')
    results.push(page.doubts.map((d) => d.reason))
  }
  return results
}

it.each([0, 90, 180, 270] as const)('checks a caption turned by %i degrees', async (turn) => {
  const caption = picture([['717', '171', '117', '771', '711', '177', '717', '111']], turn)
  expect(await doubts([caption], '111')).toEqual([
    ['The "1" in "111" looks like a "7" elsewhere on this page.'],
  ])
})

it('uses other pages of one file and leaves a new file alone', async () => {
  const first = picture([['717', '117', '771'], ['171']])
  const next = picture([['171']])
  expect(await doubts([first, next], '111')).toEqual([
    [],
    ['The "1" in "111" looks like a "7" elsewhere in this file.'],
    [],
  ])
})

it('warns when the box has one more full digit', async () => {
  expect(await doubts([picture([['171']])], '11')).toEqual([
    ['The number of digits in "11" does not match the picture.'],
  ])
})

it.each([1, 3])('checks a point of %i pixels against the baseline', async (height) => {
  const input = stackTiff(1, 90, (_, data) => {
    data.fill(255)
    for (let y = 0; y < 12; y++) {
      for (const x of [10, 25]) data.fill(0, (20 + y) * 90 + x, (20 + y) * 90 + x + 3)
      if (y >= 12 - height) data[(20 + y) * 90 + 19] = 0
    }
  })
  for (const text of ['1.1', '11', '1,1']) {
    const words = () => ({ by: 'reader', words: [{ x: 10, y: 20, width: 18, height: 12, text }] })
    for await (const page of readText([{ name: 'point.tif', input }], { words })) {
      if ('error' in page) throw Error(page.error)
      expect(page.doubts.length).toBe(text === '1.1' ? 0 : 1)
    }
  }
})

it('does not count the two sides of a faint zero as separate digits', async () => {
  const input = stackTiff(1, 60, (_, data) => {
    data.fill(255)
    for (let y = 20; y < 32; y++) {
      const start = y * 60 + 10
      data[start] = 0
      data[start + 6] = 0
      if (y === 20 || y === 31) {
        data.fill(0, start, start + 7)
        data[start + 3] = 200
      }
    }
  })
  const words = () => ({ by: 'reader', words: [{ text: '0', x: 10, y: 20, width: 7, height: 12 }] })
  for await (const page of readText([{ name: 'zero.tif', input }], { words })) {
    if ('error' in page) throw Error(page.error)
    expect(page.doubts).toEqual([])
  }
})
