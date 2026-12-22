import { expect, it } from 'vitest'
import { labelsOfMask, scoreLabels } from './support/programs/labels.ts'

/** One letter for each object. A dot is background. */
const image = (...rows: string[]) =>
  [...rows.join('')].map((letter) => (letter === '.' ? 0 : letter.charCodeAt(0)))

const people = image(
  'aaaa..bb', //
  'aaaa..bb',
  '........',
  'cccc..dd',
  'cccc..dd',
)

it('counts an object only when it overlaps by more than half', () => {
  const found = image(
    'xxx...yy', // x shares 6 of 8 pixels with a. y is b.
    'xxx...yy',
    '........',
    'zz....ww', // z shares 4 of 8 with c, which is exactly half and not enough.
    'zz.....w', // w shares 3 of 4 with d.
  )
  // 3 matched, 4 found, 4 expected: 2 x 3 / 8.
  expect(scoreLabels(found, people)).toEqual({ f1: 0.75, matched: 3, found: 4, expected: 4 })
})

it('does not reward joined, split, missed or extra objects', () => {
  expect(scoreLabels(people, people)).toMatchObject({ f1: 1, matched: 4 })
  // One object over a, b and the gap has 16 pixels. a is exactly half of it, so both are lost.
  const joined = image('aaaaaaaa', 'aaaaaaaa', '........', 'cccc..dd', 'cccc..dd')
  expect(scoreLabels(joined, people)).toEqual({ f1: 4 / 7, matched: 2, found: 3, expected: 4 })
  const split = image('aaee..bb', 'aaee..bb', '........', 'cccc..dd', 'cccc..dd')
  expect(scoreLabels(split, people)).toEqual({ f1: 6 / 9, matched: 3, found: 5, expected: 4 })
  const nothing = people.map(() => 0)
  expect(scoreLabels(nothing, people)).toEqual({ f1: 0, matched: 0, found: 0, expected: 4 })
  expect(scoreLabels(nothing, nothing).f1).toBe(1)
  expect(() => scoreLabels([1], [1, 1])).toThrow('1 and 2 pixels')
})

it('scores masks by their groups of touching pixels', () => {
  const mask = image(
    'x..x', //
    '.x.x',
    '...x',
  ).map((value) => (value ? 1 : 0))
  expect([...labelsOfMask(mask, 4)]).toEqual([1, 0, 0, 2, 0, 1, 0, 2, 0, 0, 0, 2])
  expect(Math.max(...labelsOfMask(mask, 4, false))).toBe(3)
  const other = mask.with(0, 0)
  // The left group keeps 1 of 2 pixels, which is exactly half.
  const score = scoreLabels(labelsOfMask(other, 4), labelsOfMask(mask, 4))
  expect(score).toEqual({ f1: 0.5, matched: 1, found: 2, expected: 2 })
})
