import { expect, it } from 'vitest'
import { allCases, pairsOf } from './support/programs/conversion-cases.ts'
import { conversions, quickCount, testConversions } from './support/programs/conversion-tests.ts'
import { convertConverter } from './support/programs/convert-adapter.ts'
import { blocksConverter, photoConverter } from './support/programs/converters.ts'

// tests/conversions-all.test.ts runs the rest in the slow tier, and scripts/conversions.ts --large
// runs the files with over 16 megapixels.
testConversions(
  [blocksConverter, photoConverter, convertConverter],
  conversions.slice(0, quickCount),
)

it('covers every pair of values that a file can have', () => {
  const covered = new Set(conversions.flatMap(pairsOf))
  const missing = new Set<string>()
  for (const item of allCases())
    for (const pair of pairsOf(item)) if (!covered.has(pair)) missing.add(pair)
  expect([...missing], 'Run: node scripts/conversions.ts --plan').toEqual([])
})
