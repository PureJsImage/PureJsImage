import {
  conversions,
  quickConversions,
  testConversions,
} from './support/programs/conversion-tests.ts'
import { convertConverter } from './support/programs/convert-adapter.ts'
import { blocksConverter, photoConverter } from './support/programs/converters.ts'

// tests/conversions.test.ts runs the quick cases.
testConversions(
  [blocksConverter, photoConverter, convertConverter],
  conversions.filter((item) => !quickConversions.includes(item) && item.size !== 'large'),
)
