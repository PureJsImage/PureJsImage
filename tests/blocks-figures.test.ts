import { describe, expect, it } from 'vitest'
import { drawing, npy, pixels, table, textOf } from './support/blocks-run.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

const letter = drawing(`
  .......
  .####..
  .#.....
  .###...
  .#.....
  .......`)

describe('flip', () => {
  const flip = (direction: string) => ({ flip: { direction } })
  const mark = { threshold: { above: 0 } }

  it('mirrors, and undoes itself', async () => {
    const rows = textOf(await pixels(letter.file, []))
    const across = await pixels(letter.file, [flip('horizontal')])
    expect(textOf(across)).toEqual(rows.map((row) => [...row].reverse().join('')))
    expect(textOf(await pixels(letter.file, [flip('vertical')]))).toEqual([...rows].reverse())
    const both = [flip('vertical'), flip('horizontal'), flip('vertical'), flip('horizontal')]
    expect(textOf(await pixels(letter.file, both))).toEqual(rows)
  })

  it('keeps every position in the source, so a row of the table still is a region', async () => {
    const { rows } = await table(letter.file, [mark, { objects: {} }])
    const turned = await table(letter.file, [flip('horizontal'), mark, { objects: {} }])
    expect(turned.rows).toEqual(rows)
    const { x, y, width, height } = rows[0] ?? {}
    const cut = await pixels(letter.file, [flip('horizontal'), { region: { x, y, width, height } }])
    expect(textOf(cut)).toEqual(['1111', '...1', '.111', '...1'])
  })

  it('gives the coordinates of each pixel in the new order', async () => {
    const values = npy(4, Float32Array.from([1, 2, 3, 4]))
    const { axes } = await pixels(values, [
      flip('horizontal'),
      { region: { x: 0, y: 0, width: 3, height: 1 } },
    ])
    expect(axes[0]).toMatchObject({ length: 3, coordinates: { origin: 2, step: -1 } })
  })

  it('turns the earlier images too, so an outline can be drawn on them', async () => {
    const find = [mark, { objects: {} }]
    const outline = { outline: { on: 'source', width: 1 } }
    const after = await pixels(letter.file, [flip('horizontal'), ...find, outline])
    const before = await pixels(letter.file, [...find, outline, flip('horizontal')])
    const between = await pixels(letter.file, [...find, flip('horizontal'), outline])
    expect(after.data).toEqual(before.data)
    expect(between.data).toEqual(before.data)
  })
})
