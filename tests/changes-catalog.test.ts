import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'
import type { DocumentChanges } from '../src/changes/types.ts'
import { paper, scene, signed } from './helpers/changes.ts'

interface Product {
  readonly code?: string
  readonly price: string
  readonly note?: string
  readonly photo: number
}

const photos = new Map<string, Promise<Buffer>>()
/** A photo as each edition saves it. */
function photo(seed: number, quality: number) {
  const key = `${seed} ${quality}`
  const known = photos.get(key) ?? scene(seed).jpeg({ quality }).toBuffer()
  photos.set(key, known)
  return known
}

interface Layout {
  readonly quality: number
  /** Left end of the lines. */
  readonly left: number
  /** From the end of a product to the next one. */
  readonly gap?: number
  readonly codeAbove?: boolean
}

/** Two products on each page: a photo with the code, the price and a note below it. */
async function catalog(
  products: readonly Product[],
  { quality, left, gap = 100, codeAbove }: Layout,
) {
  const pages = []
  for (let i = 0; i < products.length; i += 2) {
    const lines: [number, number, string][] = [[left, 30, 'Home collection']]
    const pictures: [number, number, Buffer][] = []
    let y = 60
    for (const { code, price, note, photo: seed } of products.slice(i, i + 2)) {
      const texts = [code, price, note].filter((text) => text !== undefined)
      if (codeAbove) lines.push([left, y, texts.shift() ?? ''])
      pictures.push([left, y + 140, await photo(seed, quality)])
      y += 140
      for (const text of texts) {
        y += 14
        lines.push([left, y, text])
      }
      y += gap
    }
    pages.push({ lines, pictures })
  }
  return paper(pages)
}

const compare = async (old: Buffer, next: Buffer) => {
  const report = await findChanges(old, next)
  if (report.kind !== 'documents') throw new Error('Two PDF files are compared as documents.')
  return report
}
const words = ({ words }: DocumentChanges) =>
  words.map(({ kind, near, old, new: next, part }) => ({
    kind,
    near,
    ...(old && { old: old.text }),
    ...(next && { new: next.text }),
    ...(part && { part }),
  }))
const pictures = ({ figures }: DocumentChanges) =>
  figures
    .filter(({ verdict }) => verdict !== 'moved' && verdict !== 'same')
    .map(({ name, verdict, was }) => [name, verdict, ...(was ? [was.name] : [])])
    .toSorted()

const old: readonly Product[] = [
  { code: 'P-5171 / 20 cm', price: 'USD 31.96', note: '* Ships in 7 days.', photo: 1 },
  { code: 'P-5178 / 30 cm', price: 'USD 49.15', note: '* Ships in 3 days.', photo: 2 },
  { code: 'P-5185 / 20 cm', price: 'USD 68.42', note: '* Ships in 7 days.', photo: 3 },
  { code: 'P-5192 / 40 cm', price: 'USD 31.96', note: '* Ships in 3 days.', photo: 4 },
]
const [a, b, c, d] = old as [Product, Product, Product, Product]

describe('catalogs whose products moved', () => {
  it('pairs the products by the line that names them, in both directions', async () => {
    const added = {
      code: 'P-5213 / 20 cm',
      price: 'USD 49.15',
      note: '* Ships in 7 days.',
      photo: 8,
    }
    const news = [{ ...d, price: 'USD 33.55' }, added, { ...c, photo: 1 }]
    const last = { ...a, note: '* Ships in 8 days.', photo: 3 }
    const files = [
      await catalog(old, { quality: 90, left: 60 }),
      await catalog([...news, last], { quality: 75, left: 80 }),
    ] as const
    const report = await compare(...files)
    const note = {
      kind: 'value',
      near: 'P-5171 / 20 cm',
      old: '* Ships in 7 days.',
      new: '* Ships in 8 days.',
      part: { old: '7', new: '8' },
    }
    const price = {
      kind: 'value',
      near: 'P-5192 / 40 cm',
      old: 'USD 31.96',
      new: 'USD 33.55',
      part: { old: '31.96', new: '33.55' },
    }
    expect(words(report)).toEqual([
      note,
      { kind: 'gone', near: b.code, old: 'P-5178 / 30 cm USD 49.15 * Ships in 3 days.' },
      price,
      { kind: 'new', near: added.code, new: 'P-5213 / 20 cm USD 49.15 * Ships in 7 days.' },
    ])
    expect(pictures(report)).toEqual([
      ['P-5171 / 20 cm', 'other', 'P-5185 / 20 cm'],
      ['P-5178 / 30 cm', 'gone'],
      ['P-5185 / 20 cm', 'other', 'P-5171 / 20 cm'],
      ['P-5213 / 20 cm', 'new'],
    ])
    expect(report.summary).toMatch(
      /^5 items: 1 with changed words, 1 with a changed picture, 1 with both changed, 1 new, 1 gone\./,
    )
    const back = await compare(files[1], files[0])
    expect(back.items).toEqual({ words: 1, picture: 1, both: 1, new: 1, gone: 1 })
    expect(report.items).toEqual(back.items)
    const turned = ({ part, ...one }: typeof note) => ({
      ...one,
      old: one.new,
      new: one.old,
      part: { old: part.new, new: part.old },
    })
    expect(words(back)).toEqual(expect.arrayContaining([turned(note), turned(price)]))
  })

  it('keeps the products apart when the next one follows closely', async () => {
    const codes = old.map(({ note, ...product }) => product)
    const news = codes
      .toReversed()
      .map((one) => (one.photo === 3 ? { ...one, price: 'USD 9.90' } : one))
    const tight = { left: 60, codeAbove: true }
    const report = await compare(
      await catalog(codes, { ...tight, quality: 90, gap: 22 }),
      await catalog(news, { ...tight, quality: 80, gap: 20 }),
    )
    expect(words(report)).toEqual([
      expect.objectContaining({ near: 'P-5185 / 20 cm', old: 'USD 68.42', new: 'USD 9.90' }),
    ])
    expect(pictures(report)).toEqual([])
  })

  it('reads lines that a writer broke, and three products in a row', async () => {
    const page = (codes: readonly [string, string, string], days: string, broken: boolean) => {
      const lines = codes.flatMap((code, i): [number, number, string][] => {
        const left = 20 + 195 * i
        const texts = [`Code ${code}`, 'Oak wood', 'Two parts', 'With screws', 'USD 12.50']
        const note = `* Ships in ${i === 1 ? days : 3} days.`
        const cut = note.length - 5
        texts.push(...(broken ? [note.slice(0, cut).trim(), note.slice(cut)] : [note]))
        return texts.map((text, n) => [left, 254 + 14 * n, text])
      })
      return lines
    }
    const seeds = [1, 2, 3]
    const file = async (days: string, broken: boolean, turn: number) => {
      const codes = ['P-5171', 'P-5178', 'P-5185', 'P-5192', 'P-5199', 'P-5206']
      const groups = [codes.slice(0, 3), codes.slice(3)] as [string, string, string][]
      const pictures = await Promise.all(
        seeds.map(async (seed, i) => [20 + 195 * i, 240, await photo(seed, 85)] as const),
      )
      const pages = groups.map((own, i) => ({
        pictures,
        lines: page(own as [string, string, string], i ? '3' : days, broken),
      }))
      return paper(turn ? pages.toReversed() : pages)
    }
    const report = await compare(await file('7', false, 0), await file('9', true, 1))
    expect(words(report)).toEqual([
      {
        kind: 'value',
        near: 'Code P-5178',
        old: '* Ships in 7 days.',
        new: '* Ships in 9 days.',
        part: { old: '7', new: '9' },
      },
    ])
    expect(report.items).toEqual({ moved: 5, words: 1 })
  })

  it('lists a product as gone when another one shows the same photo on its place', async () => {
    const shared = { ...c, photo: 1 }
    const report = await compare(
      await catalog([a, b, shared, d], { quality: 90, left: 60 }),
      await catalog([shared, b, d], { quality: 90, left: 60 }),
    )
    expect(pictures(report)).toEqual([['P-5171 / 20 cm', 'gone']])
    expect(report.items).toEqual(expect.objectContaining({ gone: 1 }))
  })

  it('does not guess when no line names a product', async () => {
    const plain = [a, b, c, { price: '80.10', photo: 6 }]
    const news = [c, a, b, { price: '15.75', photo: 9 }]
    const report = await compare(
      await catalog(plain, { quality: 90, left: 60 }),
      await catalog(news, { quality: 75, left: 80 }),
    )
    expect(pictures(report).map(([, verdict]) => verdict)).toEqual(['unclear', 'unclear'])
    expect(words(report)).toEqual([
      expect.objectContaining({ kind: 'gone', old: '80.10' }),
      expect.objectContaining({ kind: 'new', new: '15.75' }),
    ])
  })

  it('tells words on top of a picture and the picture itself apart', async () => {
    const file = async (picture: Buffer, count: number, top: number) =>
      paper([
        {
          lines: [
            [60, 30, 'All values were read twice.'],
            [90, top - 100, `Sold ${count} of them`],
            [60, top + 20, 'Figure 1. The river at noon'],
          ],
          pictures: [[60, top, picture]],
        },
      ])
    const save = async (word: string, quality: number) =>
      (await signed(3, word)).jpeg({ quality }).toBuffer()
    const before = await file(await save('A', 92), 40, 240)
    const same = await compare(before, await file(await save('A', 80), 75, 400))
    expect(pictures(same)).toEqual([])
    const edited = await compare(before, await file(await save('H', 80), 75, 400))
    expect(pictures(edited)).toEqual([['Figure 1. The river at noon', 'edited']])
    expect(edited.figures.flatMap(({ changes }) => changes ?? [])).toHaveLength(1)
    for (const report of [same, edited])
      expect(words(report)).toEqual([expect.objectContaining({ old: '40', new: '75' })])
  })

  it('leaves the numbered figures of a report to the comparison of reports', async () => {
    const report = [1, 2, 3, 4].map((i) => ({
      code: `Figure ${i}. View of the river`,
      price: `measured in ${2010 + i}`,
      photo: i,
    }))
    const next = report.map((one) =>
      one.photo === 2 ? { ...one, price: 'measured in 2015' } : one,
    )
    const found = await compare(
      await catalog(report, { quality: 90, left: 60 }),
      await catalog(next, { quality: 75, left: 60 }),
    )
    expect(found.items).toBeUndefined()
    expect(words(found)).toEqual([
      expect.objectContaining({ kind: 'value', old: '2012', new: '2015' }),
    ])
  })
})
