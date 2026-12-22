import { expect, it } from 'vitest'
import { convert } from '../src/convert/index.ts'
import { allCases, pairsOf } from './support/programs/conversion-cases.ts'
import { conversions, quickCount, testConversions } from './support/programs/conversion-tests.ts'
import { sourceOf } from './support/programs/conversions.ts'
import { convertConverter, needsComponent } from './support/programs/convert-adapter.ts'
import { blocksConverter, photoConverter } from './support/programs/converters.ts'

// tests/conversions-all.test.ts runs the rest in the slow tier, and scripts/conversions.ts --large
// runs the files with over 16 megapixels.
testConversions(
  [blocksConverter, photoConverter, convertConverter],
  conversions.slice(0, quickCount),
)

it('asks for a component when a picture can show only one of two measurements', async () => {
  const cases = conversions.filter(needsComponent)
  expect(cases.length).toBeGreaterThan(0)
  for (const item of cases) {
    const { data } = sourceOf(item).input
    if (!(data instanceof Uint8Array)) throw Error('The matrix makes files in memory')
    await expect(convert(data, { format: 'png' })).rejects.toMatchObject({
      code: 'CHOOSE_COMPONENT',
      suggested: { component: 0 },
    })
  }
})

it('covers every pair of values that a file can have', () => {
  const covered = new Set(conversions.flatMap(pairsOf))
  const missing = new Set<string>()
  for (const item of allCases())
    for (const pair of pairsOf(item)) if (!covered.has(pair)) missing.add(pair)
  expect([...missing], 'Run: node scripts/conversions.ts --plan').toEqual([])
})
