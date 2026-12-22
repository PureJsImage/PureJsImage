import {
  collectionInput,
  type InventoryEntry,
  leafOf,
  type SkippedInput,
  scanInputs,
} from '../../inspect/collection.ts'
import { geoExtensions } from '../../inspect/geo-extensions.generated.ts'
import type { SelectionOptions } from '../../inspect/selection.ts'
import type { NamedInput } from '../../inspect/types.ts'
import { readerExtensions } from '../../scientific/browser-reader-index.ts'
import type { ManyFile } from './run.ts'
import type { ManyFailure, ManySkipped } from './table.ts'

export interface Folder {
  readonly files: readonly ManyFile[]
  readonly skipped: readonly ManySkipped[]
  readonly failed: readonly ManyFailure[]
}

// Formats without a scientific reader.
const pictures =
  'apng avif avifs cur gif heic heif ico j2k jfif jpc jxl pam pbm pfm pgm pnm ppm qoi tga'.split(
    ' ',
  )
// Some formats use these names, but nearly all such files are notes, settings and archives.
const common = ['txt', 'xml', 'zip']

/** Whether the name says that a file is an image. */
function namesImage(path: string) {
  const ending = /\.([^.]+)$/u.exec(leafOf(path).toLowerCase())?.[1]
  if (!ending || common.includes(ending)) return false
  return (
    pictures.includes(ending) ||
    geoExtensions.includes(` ${ending} `) ||
    readerExtensions().has(ending)
  )
}

/** Notes, tables and scripts lie next to images. Neither content nor name says that this is one. */
const isOther = ({ code, primary }: InventoryEntry) =>
  code === 'UNKNOWN_FORMAT' && !namesImage(primary)

/** The images of a folder, by name. Files that belong together, such as a header and its data, are one. */
export async function grouped(
  inputs: readonly (File | NamedInput)[],
  { signal, limits }: SelectionOptions,
  left: readonly SkippedInput[] = [],
): Promise<Folder> {
  // The scan only finds which files belong together. Their contents need no checksum.
  const { inventory, sources } = await scanInputs(
    inputs,
    { ...(signal ? { signal } : {}), limits: { ...limits, maxIdentityBytes: 1 } },
    left,
  )
  const files = inventory.entries.map((entry): ManyFile => {
    const { primary } = entry
    return {
      file: primary,
      other: isOther(entry),
      async resolve(options) {
        const { input, name, companions } = collectionInput(primary, sources)
        return { input, options: { ...options, name, companions } }
      },
    }
  })
  const skipped: ManySkipped[] = []
  const failed: ManyFailure[] = []
  for (const { path: file, reason } of inventory.skipped)
    if (reason === 'unreadable')
      failed.push({
        file,
        code: 'READ_FAILED',
        message: 'It cannot be read. Check its permissions.',
      })
    else skipped.push({ file, reason })
  return { files, skipped, failed }
}
