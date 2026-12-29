import { unsupportedOperation } from '../errors.ts'
import type { Description, Upload } from './upload.ts'

/** Read the open source and return a reporter for the plan or final output and observed rows. */
export async function describeSource(_input: Upload): Promise<Description> {
  throw unsupportedOperation('Not ready yet.')
}
