import type { AbortOptions } from '../abort.ts'
import type { MeasurementLimits, MeasurementReads } from '../analysis/measurements/source.ts'
import type { CfProjection } from '../netcdf/cf.ts'
import type { RasterSampleType } from '../raster.ts'
import type {
  ScientificAxisKind,
  ScientificCalibrationEvidenceKind,
  ScientificComponentKind,
  ScientificConversion,
  ScientificValidRange,
} from '../scientific/dataset.ts'
import type {
  ScientificCompanionResolver,
  ScientificDatasetRole,
  ScientificDocumentReaderInfo,
} from '../scientific/reader.ts'
import type { ImageInput } from '../source.ts'

/** Names are relative to one selected root. A File supplies its own name. */
export interface NamedInput {
  readonly name: string
  readonly input: ImageInput
}

export interface InspectionLimits extends MeasurementLimits {
  /** Preview canvas and scientific display buffers. Defaults to 512 MiB. */
  readonly maxWorkingBytes?: number
  /** Compressed input and decoded canvas guards for ordinary image codecs. */
  readonly maxInputBytes?: number
  readonly maxPixels?: number
  readonly maxDecodedBytes?: number
  /** Work for drawing one PDF page. The default of 600 million steps takes a few seconds. */
  readonly maxPageSteps?: number
}

export interface InspectionOptions extends AbortOptions {
  readonly name?: string
  readonly companions?: readonly (File | NamedInput)[] | ScientificCompanionResolver
  /** A catalog ID such as gsf, purejsimage/gsf or geo/esri-ascii-grid. */
  readonly reader?: string
  /** Zero-based index. Inspection starts a page here. Other operations use this one dataset. */
  readonly dataset?: number
  /** One-based PDF page. Inspection lists the figures on this page. */
  readonly page?: number
  readonly limits?: InspectionLimits
}

export type InspectionStatus =
  | 'open'
  | 'recognized'
  | 'partial'
  | 'missing-companion'
  | 'ambiguous'
  | 'unsupported'
  | 'malformed'
  | 'limit-exceeded'
  | 'unreadable'

export type InspectionCode =
  | 'METADATA_OPEN'
  | 'SIGNATURE_ONLY'
  | 'EXPLICIT_OPT_IN'
  | 'MISSING_COMPANION'
  | 'MULTIPLE_COMPANIONS'
  | 'CHOOSE_READER'
  | 'CHOOSE_DATASET'
  | 'CHOOSE_PLANE'
  | 'UNSUPPORTED_PROFILE'
  | 'UNKNOWN_FORMAT'
  | 'INVALID_INPUT'
  | 'TRUNCATED_INPUT'
  | 'LIMIT_EXCEEDED'
  | 'READ_FAILED'

export interface InspectedAxis {
  readonly id: string
  readonly length: number
  readonly kind: ScientificAxisKind
  readonly unit?: string
  /** Units of up to 16 channels in file order. A null entry has no stated unit. */
  readonly channelUnits?: readonly (string | null)[]
  /** Larger coordinates lie further north or east, or towards the top of a microscope scan. */
  readonly direction?: 'north' | 'east' | 'up'
  readonly calibration?: readonly ScientificCalibrationEvidenceKind[]
  readonly coordinates:
    | { readonly type: 'index' | 'labels' }
    | { readonly type: 'linear'; readonly origin: number; readonly step: number }
    | { readonly type: 'lookup'; readonly first: number; readonly last: number }
}

export interface InspectedDataset {
  readonly pdf?: import('../readers/pdf.ts').PdfPicture
  /** Suitable short identifiers from formats that provide opaque dataset keys. */
  readonly id?: string
  readonly index: number
  /** The name of an array in the file, such as a variable of a NetCDF or HDF5 file. */
  readonly name?: string
  /** What the picture is for. Operations use the only `main` dataset when `dataset` is not set. */
  readonly role?: ScientificDatasetRole
  readonly width?: number
  readonly height?: number
  /** Horizontal and vertical axis of the picture that preview draws without `axes`. */
  readonly plane?: readonly [horizontal: string, vertical: string]
  readonly axes: readonly InspectedAxis[]
  readonly sampleType?: RasterSampleType
  readonly components?: readonly {
    readonly kind: ScientificComponentKind
    /** The radar quantity and the code for a return below the detection limit. */
    readonly quantity?: string
    readonly undetect?: number
    readonly unit?: string
    /** Set when samples are stored counts. The value is `sample * scale + offset`, in this unit. */
    readonly conversion?: ScientificConversion
    /** The file has a table for the values of its samples. It is not applied. */
    readonly valueTable?: 'not-applied'
    /** 0 is white in this file. Pictures show larger samples darker. */
    readonly whiteIsZero?: true
  }[]
  readonly frames?: number
  /** Upright sizes and stored depths of the first eight pages of a TIFF scan. */
  readonly frameSizes?: readonly {
    readonly frame: number
    readonly width: number
    readonly height: number
    readonly bitDepth: number
  }[]
  readonly channels?: number
  readonly regionReads?: boolean
  /** TIFF Orientation tag. The width, height, axes and pixels are already those of the turned picture. */
  readonly orientation?: number
  /** A stored marker for all components or one per component. */
  readonly noData?: number | string | readonly (number | string)[]
  /** A stored sample inside this range, including either end, is missing. */
  readonly noDataRange?: readonly [low: number, high: number]
  /** Further values of missing samples, besides `noData`. */
  readonly otherNoData?: readonly (number | string)[]
  /** A stored sample outside this range is missing. */
  readonly validRange?: ScientificValidRange
  readonly spatialReference?: {
    readonly kind: string
    readonly authority?: string
    readonly code?: number | string
    readonly pixelRegistration: string
    /** Position of a pixel in the units of the axes: x = a*column + b*row + c, y = d*column + e*row + f. */
    readonly pixelToWorld?: readonly number[]
    /** Projection method and numeric parameters, when recognized. */
    readonly projection?: CfProjection
  }
  readonly levels?: readonly { readonly level: number; readonly lengths: readonly number[] }[]
  readonly omitted?: { readonly axes: number; readonly components: number; readonly levels: number }
  readonly operations: readonly ('preview' | 'point' | 'extract')[]
}

/** One layer of a drawing. */
export interface InspectedLayer {
  /** 0 is the bottom of the stack. */
  readonly index: number
  /** Opens the pixels of this layer alone. Left out when the file holds none for it. */
  readonly dataset?: number
  readonly name: string
  readonly kind: 'pixels' | 'group' | 'text' | 'shape' | 'fill' | 'adjustment' | 'smart-object'
  /** Such as "curves", for an adjustment. */
  readonly adjustment?: string
  /** The words of a text layer, up to 500 characters. */
  readonly text?: string
  /** The groups around this layer, the outermost first. */
  readonly groups?: readonly string[]
  /** False when the layer or a group around it is switched off. */
  readonly visible: boolean
  /** The place of the pixels on the canvas. It can reach over the edge. */
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  /** 0 to 1. */
  readonly opacity: number
  /** The opacity of the pixels without the effects, when it is not 1. */
  readonly fillOpacity?: number
  /** Such as "normal" or "multiply". */
  readonly blend: string
  /** Shown only where the layer below has pixels. */
  readonly clipped?: true
  readonly mask?: 'on' | 'off'
  /** Such as "drop-shadow". */
  readonly effects?: readonly string[]
}

/** A page of the layers, from the bottom of the stack up. */
export interface InspectedLayers {
  readonly count: number
  readonly items: readonly InspectedLayer[]
  /** Inspect again with this "dataset" for the layers that follow. */
  readonly nextDataset?: number
}

export interface Inspection {
  readonly details?: import('../errors.ts').ImageErrorDetails
  /** Calls for this file. The caller supplies the input separately. */
  readonly can?: readonly import('./operations.ts').Operation[]
  /** The plane chosen by an address with a channel or other position. */
  readonly selection?: import('./selection.ts').Selection
  readonly dng?: import('../scientific/formats/dng/header.ts').Dng['info']
  readonly pdf?: import('../readers/pdf.ts').PdfReport
  readonly schemaVersion: 1
  readonly status: InspectionStatus
  readonly code: InspectionCode
  readonly verified: 'none' | 'signature' | 'header' | 'metadata'
  readonly format?: string
  readonly reader?: ScientificDocumentReaderInfo
  readonly candidates?: readonly string[]
  readonly byteLength: number
  readonly resources: readonly { readonly role: string; readonly byteLength: number }[]
  readonly omittedResources?: number
  readonly image?: {
    readonly width: number
    readonly height: number
    readonly displayWidth: number
    readonly displayHeight: number
    readonly orientation?: number
    readonly bitDepth?: number
    readonly hasAlpha: boolean
    readonly animation?: {
      readonly ticksPerSecondNumerator: number
      readonly ticksPerSecondDenominator: number
      readonly loops: number
      readonly haveTimecodes: boolean
    }
  }
  readonly datasetCount: number
  readonly datasets: readonly InspectedDataset[]
  readonly nextDataset?: number
  /** The layers of a drawing, such as a PSD. */
  readonly layers?: InspectedLayers
  readonly message?: string
  readonly required?: readonly string[]
  /** Arguments for the installed CLI. Replace INPUT with the selected path. */
  readonly next?: readonly string[]
  readonly limits: Required<InspectionLimits>
  readonly reads?: MeasurementReads
}
