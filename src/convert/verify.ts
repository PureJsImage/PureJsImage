import { unsupportedOperation } from '../errors.ts'
import type { Written } from './encode.ts'
import type { ConversionCheck } from './types.ts'
import type { Output, Upload } from './upload.ts'

/** Check collected bytes against the open input, requested recipe, final facts and observed rows. */
export async function verifyOutput(
  _input: Upload,
  _result: Output,
  _written?: Written,
): Promise<readonly ConversionCheck[]> {
  throw unsupportedOperation('Not ready yet.')
}
