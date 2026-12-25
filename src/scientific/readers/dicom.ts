import { throwIfAborted } from '../../abort.ts'
import type { RasterBlock } from '../../raster.ts'
import type { ImageSource } from '../../source.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
} from '../dataset.ts'
import { dicomDisplay } from '../formats/dicom/display.ts'
import { readDicomEncapsulatedPlane } from '../formats/dicom/encapsulated-pixel.ts'
import type { DicomFileMetaConformance } from '../formats/dicom/file-meta.ts'
import type { DicomLimitOptions, DicomLimits } from '../formats/dicom/limits.ts'
import { defaultDicomLimits, resolveDicomLimits } from '../formats/dicom/limits.ts'
import {
  dicomConversion,
  dicomIntensity,
  dicomNoData,
  dicomRules,
} from '../formats/dicom/meaning.ts'
import type {
  DicomStoredValueTransform,
  DicomTechnicalMetadata,
  DicomVoiLutFunction,
  DicomVoiPreset,
} from '../formats/dicom/metadata.ts'
import { createDicomTechnicalMetadata } from '../formats/dicom/metadata.ts'
import { readDicomNativePlane } from '../formats/dicom/native-pixel.ts'
import { parseDicomPart10 } from '../formats/dicom/parser.ts'
import type { DicomPixelDescription } from '../formats/dicom/pixel-description.ts'
import { describeDicomPixels } from '../formats/dicom/pixel-description.ts'
import { openDicomWsi } from '../formats/dicom/wsi.ts'
import { isWholeSlideColor, wsiSelectedTags } from '../formats/dicom/wsi-layout.ts'
import { oneTileShape } from '../plane-storage.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { type SampleDisplay, sampleDisplay } from '../sample-display.ts'
import { type DicomSeriesReaderOptions, dicomSeriesReader } from './dicom-series.ts'
import { descriptorWithFormatMetadata, resourceHasHint, singleDatasetDocument } from './shared.ts'

const dicomProbeOffset = 128
const dicomProbeBytes = 4

export const dicomReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/dicom',
  version: '1.1.0',
  format: 'DICOM Part 10 Image',
  extensions: Object.freeze(['dcm', 'dicom']),
  mediaTypes: Object.freeze(['application/dicom']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'single',
    axes: 'labeled',
    selectedFrames: true,
  }),
})

export interface DicomReaderOptions {
  readonly limits?: DicomLimitOptions
  readonly fileMetaConformance?: DicomFileMetaConformance
}

const rowsPerBlock = 32

const shortenedText =
  'This file calls itself lossless, but its JPEG 2000 data was shortened. Values can differ from the original.'

/** A file with one frame has no axis for it. */
const frameOf = (fixed: ScientificPlaneReadRequest['fixedIndices']) =>
  fixed?.find(({ axisId }) => axisId === 'frame')?.index ?? 0

const colorComponents = Object.freeze([
  Object.freeze({ id: 'red', kind: 'red' as const }),
  Object.freeze({ id: 'green', kind: 'green' as const }),
  Object.freeze({ id: 'blue', kind: 'blue' as const }),
])

class DicomScientificDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #source: ImageSource
  readonly #pixels: DicomPixelDescription
  readonly #limits: Readonly<DicomLimits>
  readonly storage: ReturnType<typeof oneTileShape>
  /** Frames that call themselves lossless and lost bits of their samples, as far as they were read. */
  readonly shortened = new Set<number>()

  constructor(
    source: ImageSource,
    pixels: DicomPixelDescription,
    {
      technical: metadata,
      pixelPadding,
      valueTable,
    }: ReturnType<typeof createDicomTechnicalMetadata>,
    { conversion, entries }: ReturnType<typeof dicomRules>,
    resourceId: string,
    limits: Readonly<DicomLimits>,
  ) {
    this.#source = source
    this.#pixels = pixels
    this.#limits = limits
    // An encapsulated frame is decoded completely for every read.
    const rows = pixels.encoding === 'native' ? 1 : pixels.rows
    this.storage = oneTileShape(pixels.columns, rows)
    const spacing = metadata.pixelSpacingMm
    const spatialAxis = (
      id: 'x' | 'y',
      name: string,
      length: number,
      step: number | undefined,
      locator: string,
      formula: string,
    ) =>
      Object.freeze({
        id,
        name,
        kind: 'space' as const,
        length,
        ...(step === undefined || !(step > 0)
          ? { coordinates: Object.freeze({ type: 'index' as const }) }
          : {
              unit: 'mm' as const,
              coordinates: Object.freeze({
                type: 'linear' as const,
                origin: 0,
                step,
              }),
              calibration: Object.freeze({
                kind: 'embedded' as const,
                resourceId,
                locator,
                formula,
              }),
            }),
      })
    const xAxis = spatialAxis(
      'x',
      'X',
      pixels.columns,
      spacing?.column,
      'dicom:(0028,0030)[1]',
      'dicom-column-spacing-mm-v1',
    )
    const yAxis = spatialAxis(
      'y',
      'Y',
      pixels.rows,
      spacing?.row,
      'dicom:(0028,0030)[0]',
      'dicom-row-spacing-mm-v1',
    )
    const frameAxis = Object.freeze({
      id: 'frame',
      name: 'Frame',
      kind: 'index' as const,
      length: pixels.numberOfFrames,
      coordinates: Object.freeze({ type: 'index' as const }),
      ...(entries ? { entries } : {}),
    })
    const axes =
      pixels.numberOfFrames > 1
        ? Object.freeze([frameAxis, yAxis, xAxis])
        : Object.freeze([yAxis, xAxis])
    this.descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType: pixels.sampleType,
      components:
        pixels.samplesPerPixel === 3
          ? colorComponents
          : Object.freeze([
              pixels.photometricInterpretation === 'PALETTE COLOR'
                ? Object.freeze({
                    id: 'palette-index',
                    name: 'Stored palette index',
                    kind: 'scalar' as const,
                  })
                : dicomIntensity(conversion, metadata.monochromeInverted, valueTable),
            ]),
      ...dicomNoData(pixelPadding),
      metadata: normalizeScientificMetadataObject({
        photometricInterpretation: pixels.photometricInterpretation,
        monochromeInverted: metadata.monochromeInverted,
        ...(metadata.storedValueTransform === undefined
          ? {}
          : { storedValueTransform: metadata.storedValueTransform }),
        ...(metadata.storedValueTransformConflict === undefined
          ? {}
          : { storedValueTransformConflict: metadata.storedValueTransformConflict }),
        ...(metadata.voiPresets === undefined ? {} : { voiPresets: metadata.voiPresets }),
        ...(metadata.voiPresetConflict === undefined
          ? {}
          : { voiPresetConflict: metadata.voiPresetConflict }),
      }),
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: {
          kind: 'ordered-axis-pairs',
          pairs: [['x', 'y']],
        },
      },
    })
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    const selected = normalizeScientificPlaneReadRequest(this.descriptor, request)
    const plane = {
      frame: frameOf(selected.fixedIndices),
      x: selected.x,
      y: selected.y,
      width: selected.width,
      height: selected.height,
      rowsPerBlock,
      maxRegionBytes: this.#limits.maxDecodedFrameBytes,
      maxEncodedFrameBytes: this.#limits.maxEncodedFrameBytes,
      limits: this.#limits,
      shortened: this.shortened,
      ...(selected.signal === undefined ? {} : { signal: selected.signal }),
    }
    const { counts } = this.storage
    if (this.#pixels.encoding === 'native') {
      for await (const block of readDicomNativePlane(this.#source, this.#pixels, plane)) {
        counts.tiles += block.height
        yield block
      }
      return
    }
    counts.tiles++
    yield* readDicomEncapsulatedPlane(this.#source, this.#pixels, plane)
  }
}

export const createDicomReader = (options: Readonly<DicomReaderOptions> = {}): ScientificReader => {
  const limits = resolveDicomLimits(options.limits)
  const fileMetaConformance = options.fileMetaConformance
  return Object.freeze({
    descriptor: dicomReaderDescriptor,
    fullRange: true,
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const signature = await context.primary.source.read(dicomProbeOffset, dicomProbeBytes, {
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      })
      const matches =
        signature.byteLength === dicomProbeBytes &&
        signature[0] === 0x44 &&
        signature[1] === 0x49 &&
        signature[2] === 0x43 &&
        signature[3] === 0x4d
      if (!matches)
        return Object.freeze({ confidence: 0, reason: 'DICOM Part 10 prefix is absent' })
      const hinted = resourceHasHint(
        context.primary,
        dicomReaderDescriptor.extensions,
        dicomReaderDescriptor.mediaTypes,
      )
      return Object.freeze({
        confidence: hinted ? 1 : 0.99,
        reason: hinted
          ? 'DICOM Part 10 prefix and resource hint match'
          : 'DICOM Part 10 prefix matches',
      })
    },
    async open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const parsed = await parseDicomPart10(context.primary.source, {
        select: wsiSelectedTags,
        limits,
        ...(fileMetaConformance === undefined ? {} : { fileMetaConformance }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      })
      if (isWholeSlideColor(parsed))
        return openDicomWsi(context, dicomReaderDescriptor, parsed, limits)
      const pixels = await describeDicomPixels(
        context.primary.source,
        parsed.dataset,
        parsed.pixelData,
        parsed.transferSyntax,
        limits,
        context.signal === undefined ? {} : { signal: context.signal },
      )
      const facts = createDicomTechnicalMetadata(parsed.fileMeta, parsed.dataset, pixels)
      const display = dicomDisplay(parsed.dataset, pixels, facts)
      const shownWith: DicomTechnicalMetadata['shownWith'] =
        pixels.samplesPerPixel === 3
          ? 'colors'
          : display?.colorTable
            ? 'color-table'
            : display?.window
              ? 'window'
              : 'values'
      const formatMetadata = normalizeScientificMetadataObject({ ...facts.technical, shownWith })
      const conversion = dicomConversion(parsed.dataset, facts.technical.sopClassUid)
      // A Modality LUT takes the place of linear rescale. A separate real world mapping does not.
      const transforms =
        facts.modalityLut || !pixels.photometricInterpretation.startsWith('MONOCHROME')
          ? []
          : facts.transforms
      const stored = new DicomScientificDataset(
        context.primary.source,
        pixels,
        facts,
        dicomRules(transforms.map((transform) => transform && conversion(transform))),
        context.primary.id,
        limits,
      )
      const dataset = descriptorWithFormatMetadata(stored, 'purejsimage:dicom', formatMetadata)
      const onceRead: SampleDisplay['onceRead'] = (fixed) =>
        stored.shortened.has(frameOf(fixed)) ? shortenedText : undefined
      if (pixels.encoding === 'jpeg2000-lossless')
        sampleDisplay.set(dataset.descriptor, { ...display, onceRead })
      else if (display) sampleDisplay.set(dataset.descriptor, display)
      return singleDatasetDocument({
        context,
        reader: dicomReaderDescriptor,
        metadata: formatMetadata,
        dataset,
        datasetId: pixels.numberOfFrames > 1 ? 'frames' : 'image',
        datasetName: pixels.numberOfFrames > 1 ? 'Frames' : 'Image',
      })
    },
  })
}

export const dicomReader: ScientificReader = createDicomReader()

export type {
  DicomFileMetaConformance,
  DicomLimitOptions,
  DicomLimits,
  DicomStoredValueTransform,
  DicomTechnicalMetadata,
  DicomVoiLutFunction,
  DicomVoiPreset,
}
export { defaultDicomLimits, resolveDicomLimits }

/** Select this reader explicitly in place of the single-file reader to open a CT, MR or PET stack. */
export const createDicomSeriesReader = (
  options: Readonly<DicomSeriesReaderOptions>,
): ScientificReader => dicomSeriesReader(dicomReaderDescriptor, options)
export type { DicomSeriesReaderOptions }
