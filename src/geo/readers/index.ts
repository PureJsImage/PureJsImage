import type { AbortOptions } from '../../abort.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificProbeResult,
  ScientificReaderDescriptor,
} from '../../scientific/reader.ts'
import type {
  GeoDiagnostic,
  GeoMetadataObject,
  GeoRasterDataset,
  GeoRasterDescriptor,
} from '../contracts.ts'

export interface GeoRasterDatasetSummary {
  readonly id: string
  readonly name?: string
  readonly descriptor: GeoRasterDescriptor
  readonly diagnostics: readonly GeoDiagnostic[]
}

export interface GeoRasterDocument {
  readonly reader: { readonly id: string; readonly version: string }
  readonly format: string
  readonly metadata: GeoMetadataObject
  /** Native arrays without a usable affine grid. Their lifetime follows this document.
   * Read planes by index. Never pass these to a world-coordinate operation. */
  readonly pixelSpace?: Pick<ScientificDocument, 'datasets' | 'openDataset'>
  readonly datasets: readonly GeoRasterDatasetSummary[]
  openDataset(id: string, options?: Readonly<AbortOptions>): Promise<GeoRasterDataset>
  close?(): void | Promise<void>
  /** @internal What a report says about the arrays. */
  readonly note?: string
}

/** A format adapter over the existing lazy scientific dataset lifecycle and bounded tile engine. */
export interface GeoRasterReader {
  /** @internal Advice for inspection reports. */
  readonly guide?: import('../../inspect/discover.ts').ReaderGuide
  readonly descriptor: ScientificReaderDescriptor
  probe(context: Readonly<ScientificOpenContext>): Promise<ScientificProbeResult>
  open(context: Readonly<ScientificOpenContext>): Promise<GeoRasterDocument>
}
