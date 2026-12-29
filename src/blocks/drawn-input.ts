import { pixelSession } from '../convert/pixels.ts'
import type { ConvertPixels } from '../convert/types.ts'
import { pageInput } from '../inspect/drawn-page.ts'
import type { SessionInput } from '../inspect/inspect.ts'
import type { DrawnPage } from '../picture.ts'

/** Open what the caller has drawn already: a PDF page or pixels. */
export const drawnInput = (input: DrawnPage | ConvertPixels): SessionInput =>
  'data' in input ? { openSession: (options) => pixelSession(input, options) } : pageInput(input)
