import { throwIfAborted } from '../../abort.ts'
import { asPicture, type ImageCodec } from '../../codec.ts'
import { tiffScan } from '../../codecs/tiff-read.ts'
import { ImageError } from '../../errors.ts'
import { throwMissing } from '../../host-globals.ts'
import type { Discovery, Opened, Photo } from '../../inspect/discover.ts'
import { imageLimits } from '../../inspect/limits.ts'
import { image } from '../../inspect/open-with.ts'
import { openFileOf } from '../../source.ts'
import type { ScientificDocument, ScientificOpenContext } from '../reader.ts'
import {
  getTiffScientificDocumentBridge,
  pictureFailures,
  picturePage,
  setTiffScientificDocumentBridge,
} from '../readers/tiff-bridge.ts'

// Match the immutable scan to its reader session without retaining the source.
export const scanKeys = new WeakMap<object, object>()

/** An array of samples can be a turned picture too. Maps keep their stored rows. */
async function tiffArray(
  document: ScientificDocument,
  state: Discovery,
): Promise<Extract<Opened, { kind: 'native' }>> {
  if (document.datasets.some((d) => d.descriptor.metadata?.modisVegetation === true))
    state.note =
      'NASA gives a multiplier of 0.0001 for this MODIS vegetation index. The file records the divisor 10000.'
  const orientations = new Map<string, number>()
  const series = getTiffScientificDocumentBridge(document)?.datasets ?? []
  for (const [index, { datasetId, pages }] of series.entries()) {
    if (document.datasets[index]?.descriptor.spatialReference) continue
    const found = new Set<number>()
    for (const { levels } of pages) {
      const directory = levels[0]?.directory
      const tag = directory?.getTagInfo?.(274) && (await directory.getTag(274, { maxBytes: 8 }))
      const value = tag?.kind === 'numbers' ? (tag.values[0] ?? 1) : 1
      found.add(value > 1 && value <= 8 ? value : 1)
    }
    const [orientation = 1, ...others] = found
    if (others.length)
      state.note = 'The pages have different Orientation tags, so pixels are read as stored.'
    else if (orientation !== 1) orientations.set(datasetId, orientation)
  }
  return { kind: 'native', document, ...(orientations.size ? { orientations } : {}) }
}

export async function tiffPicture(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  open: () => Promise<ScientificDocument>,
  tiffCodec?: ImageCodec,
): Promise<Opened> {
  if (state.storedAxes) return { kind: 'native', document: await open() }
  if (!tiffCodec) return tiffArray(await open(), state)
  const scan = await tiffScan(context.primary.source, state.blob)
  const key = openFileOf(context.primary.source)
  if (scan?.reusable && key) scanKeys.set(key, scan)
  if (scan?.picture && (scan.mixed || !scan.dpi || state.pictureOnly)) {
    const photo = await image(context, header, state, tiffCodec)
    if (!scan.mixed) {
      let native: Promise<ScientificDocument> | undefined
      photo.native = {
        reader: 'purejsimage/tiff',
        components: scan.channels,
        open: () => (native ??= open()),
      }
    }
    return photo
  }
  let document: ScientificDocument
  try {
    document = await open()
  } catch (error) {
    if (
      !(error instanceof ImageError) ||
      !pictureFailures.get(error)?.every((page) => picturePage(page))
    )
      throw error
    return image(context, header, state, tiffCodec)
  }
  const bridge = getTiffScientificDocumentBridge(document)
  const pages = bridge?.document.topLevelDirectories
  const descriptor = document.datasets[0]?.descriptor
  const first = pages?.[0]
  const plain =
    (!document.metadata.calibrationProfile ||
      document.metadata.calibrationProfile === 'standard-tiff-calibration') &&
    !document.metadata.calibrationWarning &&
    !document.metadata.calibrationDetectionFailures
  // Scanners also write descriptions and page numbers. Once the reader has
  // ruled out a stack or a map, scan DPI need not split up a mixed scan.
  if (
    plain &&
    pages?.some((page) => page.bitsPerSample[0] === 1) &&
    pages.some((page) => page.bitsPerSample[0] === 8) &&
    pages.every(
      (page) =>
        picturePage(page, true) &&
        (page.samplesPerPixel === 1 || (page.photometric === 2 && page.samplesPerPixel === 3)),
    )
  ) {
    return image(context, header, state, tiffCodec)
  }
  if (
    first &&
    pages.length === 1 &&
    descriptor?.components.at(-1)?.kind === 'scalar' &&
    ((first.photometric === 2 && first.samplesPerPixel === 4) ||
      (first.photometric === 5 && first.samplesPerPixel === 5))
  ) {
    // Ask the codec to check the ink set, sample depths and compression before offering a picture.
    try {
      const facts: import('../../inspect/discover.ts').PhotoMetadata = await tiffCodec.metadata(
        context.primary.source,
        imageLimits(state.limits, tiffCodec),
        context,
      )
      if (facts.displayNote) {
        const opened = await tiffArray(document, state)
        state.note = facts.displayNote
        const picture = Object.freeze({ ...document, [asPicture]: async () => tiffCodec })
        if (bridge) setTiffScientificDocumentBridge(picture, bridge)
        return { ...opened, document: picture, samplesArePicture: true }
      }
    } catch (error) {
      throwIfAborted(context.signal)
      throwMissing(error)
      if (!(error instanceof ImageError)) throw error
    }
  }
  if (
    document.datasets.length !== 1 ||
    !descriptor ||
    !pages?.every((page) => picturePage(page)) ||
    descriptor.components.at(-1)?.associatedAlpha ||
    descriptor.levels.length !== 1 ||
    descriptor.spatialReference ||
    descriptor.axes.some((axis) => !['x', 'y', 'page'].includes(axis.id)) ||
    !plain ||
    (pages[0]?.photometric !== 5 &&
      [2, 4].includes(descriptor.components.length) &&
      descriptor.components.at(-1)?.kind !== 'alpha')
  )
    return tiffArray(document, state)
  const reader = state.selected
  let photo: Photo
  try {
    photo = await image(context, header, state, tiffCodec)
  } catch (error) {
    // Color metadata (for example a missing palette) can be unreadable
    // even when the native samples are intact.
    throwIfAborted(context.signal)
    throwMissing(error)
    if (!(error instanceof ImageError)) throw error
    // The samples of a gray or RGB picture can be shown as they are, so read a large one by region.
    const plain = pages.every(({ photometric }) => photometric === 1 || photometric === 2)
    if (error.code === 'LIMIT_EXCEEDED' && !plain) throw error
    if (reader) state.selected = reader
    return tiffArray(document, state)
  }
  for (const page of pages) {
    // JPEG decoders expand chroma. In byte strips or tiles, the raster
    // reader requires a complete YCbCr triple per pixel (TIFF defaults to 2x2).
    if (page.photometric !== 6 || [6, 7, 33003, 33005].includes(page.compression)) continue
    const sampling = await page.getTag(530, { maxBytes: 8 })
    if (sampling?.kind !== 'numbers' || sampling.values[0] !== 1 || sampling.values[1] !== 1)
      return photo
  }
  photo.native = {
    reader: document.reader.id,
    components: descriptor.components.length,
    open: async () => document,
  }
  return photo
}
