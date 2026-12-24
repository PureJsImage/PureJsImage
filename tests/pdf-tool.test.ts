import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  pdfBrowserExample,
  pdfNodeExample,
  pdfShellExample,
} from '../docs-astro/src/data/pdf-examples.ts'
import { findPhrase, type Lines } from '../docs-astro/src/scripts/pdf/find.ts'
import { explainPdf, plainNote } from '../docs-astro/src/scripts/pdf/notes.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { pageFile } from './helpers/pdf-page.ts'

/** Words of ten pixels for each letter, ten pixels apart, on lines of twenty pixels. */
const page = (...lines: string[]): Lines =>
  lines.map((line, row) => {
    let x = 0
    return line.split(' ').map((word) => {
      const left = x
      x += 10 * word.length + 10
      return [word, left, 20 * row, 10 * word.length, 15] as const
    })
  })
const found = (lines: Lines, query: string) => findPhrase(lines, query, 100).map((m) => m.found)

it('finds words and phrases without regard to capitals, accents and quotes', () => {
  const lines = page('The café’s Résumé is short.', 'A resume, a CAFE and 1–8 cups')
  expect(found(lines, 'resume')).toEqual(['Résumé', 'resume,'])
  expect(found(lines, "CAFÉ'S")).toEqual(['café’s'])
  expect(found(lines, '1-8 cup')).toEqual(['1–8 cups'])
  expect(found(lines, '  short.  a  ')).toEqual(['short. A'])
  expect(found(lines, 'tea')).toEqual([])
  expect(found(lines, '   ')).toEqual([])
  expect(found(page('ﬁgure 한글'), 'fig')).toEqual(['ﬁgure'])
})

it('gives one box for each line that a phrase covers', () => {
  const [match, ...more] = findPhrase(page('one mean color', 'difference here'), 'color diff', 9)
  expect(more).toEqual([])
  expect(match).toEqual({
    boxes: [
      { x: 90, y: 0, width: 50, height: 15 },
      { x: 0, y: 20, width: 100, height: 15 },
    ],
    before: 'one mean',
    found: 'color difference',
    after: 'here',
  })
})

it('finds a word that is split at the end of a line, with and without its hyphen', () => {
  const lines = page('a photo-', 'graph and well-', 'known')
  expect(found(lines, 'photograph')).toEqual(['photo- graph'])
  expect(found(lines, 'photo-')).toEqual(['photo-'])
  expect(found(lines, 'wellknown')).toEqual(['well- known'])
  expect(found(lines, 'well-known')).toEqual(['well- known'])
  expect(found(page('photo‐', 'graph'), 'photograph')).toEqual(['photo‐ graph'])
  // A capital letter or a number after the hyphen starts another word.
  expect(found(page('page 3-', '4 and A-', 'B'), 'ab')).toEqual([])
})

it('stops at the limit and counts repeated words once', () => {
  expect(findPhrase(page('ab ab ab ab'), 'ab', 3)).toHaveLength(3)
  expect(found(page('banana'), 'an')).toEqual(['banana'])
})

it('explains the notes of a real drawing in plain words', async () => {
  const paper = await openPdfPages(
    pageFile('BT /A 20 Tf 10 10 Td (0110) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>'),
  )
  const { notes } = await paper.draw(1)
  expect(notes.map(plainNote)).toEqual([
    'The font Helvetica is missing or damaged in this file. 4 letters use plain built-in letters. The words keep their places.',
  ])
  expect(plainNote({ kind: 'Damaged font skipped', count: 1 })).toBe('Damaged font skipped.')
  expect(plainNote({ kind: 'Damaged font skipped', count: 2 })).toBe(
    'Damaged font skipped. This happened 2 times.',
  )
})

it('says what to do when a file or a page does not open', async () => {
  const reason = async (bytes: Uint8Array) =>
    openPdfPages(bytes).then(
      () => '',
      (error: unknown) => String(error instanceof Error ? error.message : error),
    )
  const damaged = await reason(Buffer.from('%PDF-1.7\nnothing'))
  expect(explainPdf(damaged, 'a.pdf')).toMatch(/^a\.pdf is damaged.*Download it again/u)
  expect(explainPdf(damaged, 'a.pdf', 4)).toMatch(/^Page 4 is damaged/u)
  expect(explainPdf('This PDF needs a password. Open it', 'a.pdf')).toMatch(/needs a password/u)
  expect(explainPdf('PDF exceeds the size or work limit.', 'a.pdf', 2)).toMatch(/smaller width/u)
})

it('keeps the examples of the page and of the Markdown guide the same', () => {
  const guide = readFileSync('docs/pdf-tool.md', 'utf8')
  for (const code of [pdfNodeExample, pdfBrowserExample, pdfShellExample])
    expect(guide).toContain(`\n${code}\n`)
})
