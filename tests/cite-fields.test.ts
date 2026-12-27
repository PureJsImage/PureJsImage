import { describe, expect, it } from 'vitest'
import { openCitation } from '../src/cite/node.ts'
import { collect } from '../src/collect/index.ts'
import { drawn, sheet, type Written } from './helpers/cite.ts'

async function field(input: Uint8Array) {
  for await (const { lines } of collect([{ name: 'form.pdf', input }], {
    values: { part: { row: 'Part' } },
  }))
    return lines[0]
  return
}

describe('words beside a field name', () => {
  it.each([
    ['Part: Code: ZX9', 'another field'],
    ['Part: North Wing Owner: Mira', 'another field'],
    ['Part: ZX17 continues on this page.', 'sentence'],
    ['Part: Displays the part name', 'repeats'],
  ])('asks for a check of %s', async (text, note) => {
    const input = sheet([[text, 70, 700]])
    const result = await field(input)
    expect(result?.state).toBe('look')
    expect(result?.notes.join()).toContain(note)
    const citation = result?.citations[0]
    if (!citation) throw Error('Missing citation')
    expect((await openCitation(citation, { file: input })).same).toBe('yes')
  })

  it('leaves a time in one piece', async () => {
    expect(await field(sheet([['Part: Shift 12:45', 70, 700]]))).toMatchObject({
      state: 'yes',
      value: 'Shift 12:45',
    })
  })

  it('keeps the next field out of an empty field', async () => {
    for (const y of [700, 686]) {
      const input = sheet([
        ['Part:', 70, 700],
        ['Owner: Mira', 150, y],
      ])
      expect((await field(input))?.state).not.toBe('yes')
    }
  })

  it('warns about a value whose other line is above or below it', async () => {
    for (const y of [688, 712]) {
      const words: Written[] = [
        ['Part: North Wing', 70, 700],
        ['South Hall', 93, y],
      ]
      expect(await field(sheet(words))).toMatchObject({
        state: 'look',
        notes: expect.arrayContaining([expect.stringContaining('Another line')]),
      })
    }
  })

  it('checks the first row for a second heading', async () => {
    const { words, lines } = drawn([60, 200, 350], 700, [
      ['Part', 'Class'],
      ['Spool 3', 'Z42'],
    ])
    expect(await field(sheet(words, lines))).toMatchObject({
      state: 'look',
      notes: expect.arrayContaining([expect.stringContaining('first row')]),
    })
  })

  it('flags a description in the title block of a drawing', async () => {
    const { words, lines } = drawn(
      [360, 420, 560],
      150,
      [
        ['Part', 'Front plate for ZX5'],
        ['', 'left side'],
        ['Draft', 'V2'],
        ['Author', 'Jane'],
      ],
      [
        [0, 0],
        [0, 1],
      ],
    )
    const block: Written[] = words.map(([text, x, y]) => [
      text,
      x,
      text === 'Part' ? 130 : text === 'left side' ? 125 : y,
    ])
    expect(await field(sheet(block, lines))).toMatchObject({
      state: 'look',
      notes: expect.arrayContaining([expect.stringContaining('description')]),
    })
  })

  it('flags a code stored in touching pieces', async () => {
    expect(
      await field(
        sheet([
          ['Part: ZX7', 70, 700],
          ['-AB', 113, 700, 9],
        ]),
      ),
    ).toMatchObject({
      state: 'look',
      notes: expect.arrayContaining([expect.stringContaining('touch')]),
    })
  })
})
