import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'
import { paper } from './helpers/changes.ts'

type Lines = readonly (readonly [number, number, string])[]

async function words(old: Lines, next: Lines) {
  const changes = await findChanges(paper([{ lines: old }]), paper([{ lines: next }]))
  if (changes.kind !== 'documents') throw new Error('Expected documents')
  return changes.words.map(({ kind, old, new: next }) => [kind, old?.text, next?.text])
}

/** One line for each text, with a word in front that both files have. */
const rows = (texts: readonly string[]): Lines =>
  texts.map((text, i) => [72, 60 + 24 * i, `Row${String.fromCharCode(65 + i)} ${text} end`])

describe('signs and spaces inside of words', () => {
  const pairs = [
    ['42', '-42'],
    ['2e-3', '2e3'],
    ['2-4', '24'],
    ['now here', 'nowhere'],
    ['AB-12', 'AB12'],
    ['re-sign', 'resign'],
    ['1.5', '15'],
    ['1,200', '1.200'],
    ['+7', '7'],
    ['10^5', '105'],
  ] as const

  it('lists each sign and each space that comes or goes, in both directions', async () => {
    const [old, next] = [rows(pairs.map(([one]) => one)), rows(pairs.map(([, two]) => two))]
    expect((await words(old, next)).map(([, one, two]) => [one, two])).toEqual(pairs)
    expect((await words(next, old)).map(([, one, two]) => [two, one])).toEqual(pairs)
  })

  it('leaves out a word that is only divided at the end of a line', async () => {
    const whole: Lines = [
      [72, 60, 'The first exam-'],
      [72, 80, 'ple of the manual is about a pump in the workshop.'],
    ]
    const divided: Lines = [
      [72, 60, 'The first example of the man-'],
      [72, 80, 'ual is about a pump in the work-'],
      [72, 100, 'shop.'],
    ]
    expect(await words(whole, divided)).toEqual([])
  })

  it('lists a number that lost the hyphen at the end of a line', async () => {
    const [text, plain] = ['Call the workshop at 555-', 'Call the workshop at 555']
    const rest = [72, 80, '1234 before noon.'] as const
    expect(await words([[72, 60, text], rest], [[72, 60, plain], rest])).toHaveLength(1)
    expect(
      await words([[72, 60, text], rest], [[72, 60, 'Call the workshop at 5551234 before noon.']]),
    ).toHaveLength(1)
  })

  it('leaves out a word that a program stores in two parts without a gap', async () => {
    const moved = (y: number): Lines => [[72, y, 'Three liters of Water per hour']]
    // The first part is 87.4 points wide in Helvetica at 11 points.
    const parts: Lines = [
      [72, 110, 'Three liters of Wat'],
      [72 + 87.4, 110, 'er per hour'],
    ]
    expect(await words(moved(60), parts)).toEqual([])
  })
})
