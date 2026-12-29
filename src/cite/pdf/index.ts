import { browserPlatform } from '../../browser-platform.ts'
import { inspectionInput } from '../../inspect/source.ts'
import type { ImageInput } from '../../source.ts'
import { browserDisk } from '../../view/browser-disk.ts'
import { inSelection } from '../folder-names.ts'
import type { Host } from '../host.ts'
import { pdfCitations, pdfFormats } from './shared.ts'

export { checkCitation } from '../check.ts'
export type * from '../index.ts'

const platform = { ...browserPlatform, ...pdfFormats }
const input = (file: ImageInput | URL): Host => ({
  resolve: (options) => inspectionInput(file, options),
  platform: async () => platform,
  disk: browserDisk,
})

export const {
  cite,
  openCitation,
  readTables,
  checkSheets,
}: Pick<typeof import('../index.ts'), 'cite' | 'openCitation' | 'readTables' | 'checkSheets'> =
  pdfCitations(input)
export const findTableNames: typeof import('../index.ts').findTableNames = async (
  files,
  options = {},
) => inSelection(files, input, options)
