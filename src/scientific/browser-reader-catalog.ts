import { generatedScientificBrowserReaderCatalog } from './browser-reader-catalog.generated.ts'
import {
  loadScientificBrowserReader,
  type ReaderIndexEntry,
  type ScientificBrowserReaderHints,
  selectScientificBrowserReaders,
} from './browser-reader-index.ts'
import type { ScientificReader } from './reader.ts'

export {
  loadScientificBrowserReader,
  type ScientificBrowserReaderHints,
  selectScientificBrowserReaders,
} from './browser-reader-index.ts'

export type ScientificBrowserResourceModel =
  | 'single'
  | 'companion-pair'
  | 'companion-set'
  | 'directory-like'

export interface ScientificBrowserReaderCatalogEntry extends ReaderIndexEntry {
  readonly format: string
  readonly packageExport: string
  readonly resourceModel: ScientificBrowserResourceModel
  readonly datasetKinds: readonly string[]
  readonly directRangeReads: boolean
  readonly boundary: string
}

export const scientificBrowserReaderCatalog = generatedScientificBrowserReaderCatalog

/**
 * Return a deterministic candidate set. Hints choose chunks to load but never select a reader.
 * Registered readers still inspect bytes under ScientificReaderRegistry probe limits.
 */
export const candidateScientificBrowserReaders = (
  hints: Readonly<ScientificBrowserReaderHints> = {},
): readonly ScientificBrowserReaderCatalogEntry[] =>
  selectScientificBrowserReaders(scientificBrowserReaderCatalog, hints)

/** Load only the reader chunks selected by the header, resource hints or explicit reader ID. */
export const loadCandidateScientificBrowserReaders = async (
  hints: Readonly<ScientificBrowserReaderHints> = {},
): Promise<readonly ScientificReader[]> =>
  Object.freeze(
    await Promise.all(
      candidateScientificBrowserReaders(hints).map(({ id }) => loadScientificBrowserReader(id)),
    ),
  )
