import { conversions, quickCount, testConversions } from './support/programs/conversion-tests.ts'
import { blocksConverter, photoConverter } from './support/programs/converters.ts'

// tests/conversions.test.ts runs the first cases.
testConversions(
  [blocksConverter, photoConverter],
  conversions.slice(quickCount).filter(({ size }) => size !== 'large'),
)
