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

  it('counts a moved line as moved when it begins like the line that stood there', async () => {
    const pages = (first: Lines, second: Lines) => paper([{ lines: first }, { lines: second }])
    const floor = 'Made for the second floor, order number 85941'
    const tank = 'Made for the small tank, order number 55110'
    const names: Lines = [
      [72, 60, 'Blue lamp with a long cable'],
      [72, 200, 'Quiet frame of the workshop'],
    ]
    const valve: Lines = [
      [72, 60, 'Small valve and its housing'],
      [72, 200, 'Old charger near the north wall'],
    ]
    const changes = await findChanges(
      pages([...names, [72, 80, floor]], [...valve, [72, 80, tank]]),
      pages(names, [...valve, [72, 80, floor], [72, 100, tank]]),
    )
    if (changes.kind !== 'documents') throw new Error('Expected documents')
    expect([changes.words, changes.moved]).toEqual([[], 1])
  })

  it('tells a changed value when a new sentence has the old one on its place', async () => {
    const lay = (texts: readonly string[]): Lines => texts.map((text, i) => [72, 60 + 16 * i, text])
    const first = 'The first line of the report.'
    const [more, last] = [
      'A second try gave 45 after the parts were cleaned.',
      'units in the test.',
    ]
    const old = lay([first, `The pump showed 45 ${last}`])
    const next = lay([first, more, `The pump showed 46 ${last}`])
    expect(await words(old, next)).toEqual([
      ['new', undefined, more],
      ['value', '45', '46'],
    ])
    expect(await words(next, old)).toEqual([
      ['gone', more, undefined],
      ['value', '46', '45'],
    ])
  })

  it('says nothing about more dots in a table of contents', async () => {
    const dots = '.'.repeat(60)
    const old: Lines = [
      [72, 60, 'Contents of the manual'],
      [72, 80, `Abstract ${dots} 1`],
      [118, 80, '...'],
    ]
    expect(await words(old, old.slice(0, 2))).toEqual([])
    expect(await words(old.slice(0, 2), old)).toEqual([])
  })

  it('reads the raised digits of a formula also when one string holds them', async () => {
    const show = (x: number, y: number, text: string, size: number, more = '') =>
      `BT /F ${size} Tf ${more} ${x} ${300 - y} Td (${text}) Tj ET`
    const formula = (...raised: readonly string[]) =>
      paper(
        [
          {
            lines: [],
            shapes: [show(60, 60, 'u', 11), show(70, 60, 'y + u', 11), ...raised].join('\n'),
          },
        ],
        300,
      )
    const old = formula(show(66.5, 56, '22', 4, '26 Tc'))
    const two = (digit: string) => formula(show(66.5, 56, '2', 4), show(94.7, 56, digit, 4))
    const said = async (next: Buffer) => {
      const changes = await findChanges(old, next)
      return changes.kind === 'documents' && changes.words.map((word) => word.new?.text).join(' ')
    }
    expect(await said(two('2'))).toBe('')
    expect(await said(two('3'))).toContain('3')
  })
})
