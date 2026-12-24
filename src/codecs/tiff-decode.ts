// Only the entry points used by the TIFF codec. Instrument readers use tiff-tags.
export {
  createTiffDecoder,
  heldTiffTags,
  preserveTiffMetadata,
  readTiffDocument,
  readTiffMetadata,
} from './tiff-read.ts'
