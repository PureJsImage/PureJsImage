import { localInput } from '../../inspect/node-input.ts'
import { nodePlatform } from '../../node-platform.ts'
import { nodeSha256 } from '../../node-sha256.ts'
import type { ImageInput } from '../../node-source.ts'
import { nodeDisk } from '../../view/node-disk.ts'
import { inFolder } from '../folder-node.ts'
import type { Host } from '../host.ts'
import { pdfCitations, pdfFormats } from './shared.ts'

export { checkCitation } from '../check.ts'
export type * from '../node.ts'

const platform = { ...nodePlatform, ...pdfFormats, sha256: nodeSha256 }
const input = (file: ImageInput | URL): Host => ({
  resolve: (options) => localInput(file, options),
  platform: async () => platform,
  disk: nodeDisk,
})

export const {
  cite,
  openCitation,
  readTables,
  checkSheets,
}: Pick<typeof import('../node.ts'), 'cite' | 'openCitation' | 'readTables' | 'checkSheets'> =
  pdfCitations(input)
export const findTableNames: typeof import('../node.ts').findTableNames = async (
  files,
  options = {},
) => inFolder(files, options, input)
