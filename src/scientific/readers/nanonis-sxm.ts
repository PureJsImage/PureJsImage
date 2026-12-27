import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import type { ImageSource } from '../../source.ts'
import type {
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
} from '../dataset.ts'
import { normalizeScientificMetadataObject } from '../dataset.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { createScientificDatasetIdentity, identifyScientificDataset } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits, topLineFirst } from './microscopy-shared.ts'
import { resourceHasHint } from './shared.ts'

const signature = new TextEncoder().encode(':NANONIS_VERSION:')
const endMarker = new TextEncoder().encode(':SCANIT_END:')
const binaryMarker = Uint8Array.of(0x1a, 0x04)

export interface NanonisSxmReaderLimits {
  readonly maxHeaderBytes?: number
  readonly maxDatasets?: number
  readonly rowsPerBlock?: number
}

export interface NanonisSxmReaderOptions {
  readonly limits?: Readonly<NanonisSxmReaderLimits>
}

interface SxmChannel {
  readonly name: string
  readonly unit: string
  readonly direction: 'forward' | 'backward'
  readonly dataOffset: number
  readonly calibration: number
  readonly offset: number
}

interface ParsedSxm {
  readonly width: number
  readonly height: number
  readonly rangeX: number
  readonly rangeY: number
  readonly offsetX: number
  readonly offsetY: number
  readonly angle: number
  readonly bias?: number
  readonly setpoint?: string
  readonly scanDirection: 'up' | 'down'
  readonly channels: readonly SxmChannel[]
  readonly header: Readonly<Record<string, string>>
}

const positiveInteger = (label: string, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) throw invalidInput(`${label} must be positive`)
  return value
}

const finite = (label: string, value: string): number => {
  const parsed = Number(value.trim())
  if (!Number.isFinite(parsed)) throw invalidInput(`Nanonis SXM ${label} must be finite`)
  return parsed
}

const splitNumbers = (label: string, value: string, count: number): readonly number[] => {
  const values = value
    .trim()
    .split(/\s+/u)
    .map((part) => finite(label, part))
  if (values.length !== count) throw invalidInput(`Nanonis SXM ${label} requires ${count} values`)
  return values
}

const findBytes = (haystack: Uint8Array, needle: Uint8Array, start = 0): number => {
  outer: for (let offset = start; offset <= haystack.byteLength - needle.byteLength; offset += 1) {
    for (let index = 0; index < needle.byteLength; index += 1) {
      if (haystack[offset + index] !== needle[index]) continue outer
    }
    return offset
  }
  return -1
}

const parseSections = (text: string): ReadonlyMap<string, string> => {
  const sections = new Map<string, string>()
  const matches = [...text.matchAll(/^:([^:\r\n]+):\r?$/gmu)]
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]
    const name = match?.[1]
    if (match === undefined || name === undefined || match.index === undefined) continue
    const start = match.index + match[0].length
    const end = matches[index + 1]?.index ?? text.length
    if (sections.has(name)) throw invalidInput(`Nanonis SXM section ${name} occurs more than once`)
    sections.set(
      name,
      text
        .slice(start, end)
        .replace(/^\r?\n/u, '')
        .replace(/\r?\n$/u, ''),
    )
  }
  return sections
}

const required = (sections: ReadonlyMap<string, string>, name: string): string => {
  const value = sections.get(name)
  if (value === undefined || value.trim().length === 0)
    throw invalidInput(`Nanonis SXM requires ${name}`)
  return value
}

const parseChannels = (
  value: string,
  dataOffset: number,
  planeBytes: number,
  maximum: number,
): readonly SxmChannel[] => {
  const lines = value.split(/\r?\n/u).filter((line) => line.trim().length > 0)
  if (lines.length < 2 || !lines[0]?.includes('Direction'))
    throw invalidInput('Nanonis SXM DATA_INFO header is invalid')
  const channels: SxmChannel[] = []
  let plane = 0
  for (const line of lines.slice(1)) {
    const fields = line.trim().split(/\t+/u)
    if (fields.length < 6) throw invalidInput('Nanonis SXM DATA_INFO row is truncated')
    const name = fields[1]?.trim().replaceAll('_', ' ') ?? ''
    const unit = fields[2]?.trim() ?? ''
    const direction = fields[3]?.trim().toLowerCase()
    const calibration = finite('channel calibration', fields[4] ?? '')
    const offset = finite('channel offset', fields[5] ?? '')
    const directions: readonly ('forward' | 'backward')[] =
      direction === 'both'
        ? ['forward', 'backward']
        : direction === 'forward'
          ? ['forward']
          : direction === 'backward'
            ? ['backward']
            : (() => {
                throw unsupportedOperation(`Nanonis SXM direction ${direction} is unsupported`)
              })()
    for (const selected of directions) {
      if (channels.length >= maximum)
        throw limitExceeded(`Nanonis SXM exposes more than ${maximum} datasets`)
      channels.push(
        Object.freeze({
          name,
          unit,
          direction: selected,
          calibration,
          offset,
          dataOffset: dataOffset + plane * planeBytes,
        }),
      )
      plane += 1
    }
  }
  return Object.freeze(channels)
}

const parseSxm = async (
  source: ImageSource,
  limits: Required<NanonisSxmReaderLimits>,
  signal?: AbortSignal,
): Promise<ParsedSxm> => {
  throwIfAborted(signal)
  const amount = Math.min(source.size, limits.maxHeaderBytes)
  const prefix = await source.read(0, amount, signal === undefined ? {} : { signal })
  if (findBytes(prefix, signature) !== 0) throw invalidInput('Nanonis SXM signature is missing')
  const end = findBytes(prefix, endMarker)
  if (end < 0) {
    if (source.size > amount)
      throw limitExceeded(`Nanonis SXM header exceeds ${limits.maxHeaderBytes} bytes`)
    throw truncatedInput('Nanonis SXM SCANIT_END marker is missing')
  }
  const marker = findBytes(prefix, binaryMarker, end + endMarker.byteLength)
  if (marker < 0) throw truncatedInput('Nanonis SXM binary marker is missing')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      prefix.subarray(0, end + endMarker.byteLength),
    )
  } catch {
    throw invalidInput('Nanonis SXM header is not valid UTF-8')
  }
  const sections = parseSections(text)
  const version = required(sections, 'NANONIS_VERSION').trim()
  if (version !== '2') throw unsupportedOperation(`Nanonis SXM version ${version} is unsupported`)
  const storage = required(sections, 'SCANIT_TYPE').trim().split(/\s+/u)
  if (storage[0] !== 'FLOAT' || storage[1] !== 'MSBFIRST') {
    throw unsupportedOperation('Nanonis SXM supports only FLOAT MSBFIRST image data')
  }
  const dimensions = splitNumbers('SCAN_PIXELS', required(sections, 'SCAN_PIXELS'), 2)
  const width = positiveInteger('Nanonis SXM width', dimensions[0] ?? 0)
  const height = positiveInteger('Nanonis SXM height', dimensions[1] ?? 0)
  const range = splitNumbers('SCAN_RANGE', required(sections, 'SCAN_RANGE'), 2)
  const offsets = splitNumbers('SCAN_OFFSET', required(sections, 'SCAN_OFFSET'), 2)
  if ((range[0] ?? 0) <= 0 || (range[1] ?? 0) <= 0)
    throw invalidInput('Nanonis SXM scan range must be positive')
  const dataOffset = marker + binaryMarker.byteLength
  const planeBytesBig = BigInt(width) * BigInt(height) * 4n
  if (planeBytesBig > BigInt(Number.MAX_SAFE_INTEGER))
    throw limitExceeded('Nanonis SXM plane is too large')
  const planeBytes = Number(planeBytesBig)
  const channels = parseChannels(
    required(sections, 'DATA_INFO'),
    dataOffset,
    planeBytes,
    limits.maxDatasets,
  )
  const expected = BigInt(dataOffset) + BigInt(channels.length) * planeBytesBig
  if (expected > BigInt(source.size)) throw truncatedInput('Nanonis SXM image payload is truncated')
  if (expected < BigInt(source.size))
    throw invalidInput('Nanonis SXM contains unexpected trailing data')
  const scanDirection = required(sections, 'SCAN_DIR').trim().toLowerCase()
  if (scanDirection !== 'up' && scanDirection !== 'down')
    throw unsupportedOperation('Nanonis SXM requires the scan direction up or down')
  const header = Object.freeze(Object.fromEntries(sections))
  const zController = sections.get('Z-CONTROLLER')?.split(/\r?\n/u).at(-1)?.trim()
  return Object.freeze({
    width,
    height,
    rangeX: range[0] ?? 0,
    rangeY: range[1] ?? 0,
    offsetX: offsets[0] ?? 0,
    offsetY: offsets[1] ?? 0,
    angle: finite('SCAN_ANGLE', required(sections, 'SCAN_ANGLE')),
    ...(sections.get('BIAS') === undefined
      ? {}
      : { bias: finite('BIAS', sections.get('BIAS') ?? '') }),
    ...(zController === undefined || zController.length === 0 ? {} : { setpoint: zController }),
    scanDirection,
    channels,
    header,
  })
}

const datasetId = (channel: SxmChannel, index: number): string => {
  const name =
    channel.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '') || 'channel'
  return `${name}-${channel.direction}-${index}`
}

// SCAN_OFFSET is the center of the scan and the range covers whole pixels. The positions that the
// same program writes into its 3DS grids show both.
const scanAxis = (
  id: 'x' | 'y',
  length: number,
  center: number,
  range: number,
  resourceId: string,
): ScientificAxisDescriptor => {
  const step = range / length
  const index = id === 'x' ? 0 : 1
  return {
    id,
    name: id.toUpperCase(),
    kind: 'space',
    length,
    unit: 'm',
    coordinates: { type: 'linear', origin: center - (range - step) / 2, step },
    calibration: {
      kind: 'embedded',
      resourceId,
      locator: `sxm:SCAN_OFFSET[${index}],SCAN_RANGE[${index}],SCAN_PIXELS[${index}]`,
      note: 'Position along the scan before it is turned by SCAN_ANGLE around its center.',
    },
  }
}

/** The file stores lines and points in the order of the scan. An upward scan starts at the bottom
 * and a backward scan at the right. */
const sxmDataset = (
  source: ImageSource,
  parsed: ParsedSxm,
  channel: SxmChannel,
  resourceId: string,
  rowsPerBlock: number,
): ScientificDataset => {
  const { width, height, scanDirection } = parsed
  const upwards = scanDirection === 'up'
  const backward = channel.direction === 'backward'
  const first = (upwards ? (height - 1) * width : 0) + (backward ? width - 1 : 0)
  return createContiguousArrayDataset({
    source,
    dataOffset: channel.dataOffset + first * 4,
    sourceSampleType: 'float32',
    sourceLittleEndian: false,
    axes: [
      scanAxis('x', width, parsed.offsetX, parsed.rangeX, resourceId),
      topLineFirst(scanAxis('y', height, parsed.offsetY, parsed.rangeY, resourceId)),
    ],
    axisStrides: [backward ? -1 : 1, upwards ? -width : width],
    components: [
      {
        id: 'value',
        name: channel.name,
        kind: 'scalar',
        ...(channel.unit.length === 0 ? {} : { unit: channel.unit }),
      },
    ],
    metadata: {
      direction: channel.direction,
      scanDirection,
      calibration: channel.calibration,
      offset: channel.offset,
    },
    limits: { ...microscopyLimits, rowsPerBlock },
  })
}

export const nanonisSxmReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/nanonis-sxm',
  version: '1.1.0',
  format: 'Nanonis SXM',
  extensions: Object.freeze(['sxm']),
  mediaTypes: Object.freeze(['application/x-nanonis-sxm']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

export const createNanonisSxmReader = (
  options: Readonly<NanonisSxmReaderOptions> = {},
): ScientificReader => {
  const limits: Required<NanonisSxmReaderLimits> = Object.freeze({
    maxHeaderBytes: positiveInteger(
      'Nanonis SXM maxHeaderBytes',
      options.limits?.maxHeaderBytes ?? 1_048_576,
    ),
    maxDatasets: positiveInteger('Nanonis SXM maxDatasets', options.limits?.maxDatasets ?? 1_024),
    rowsPerBlock: positiveInteger('Nanonis SXM rowsPerBlock', options.limits?.rowsPerBlock ?? 32),
  })
  return Object.freeze({
    descriptor: nanonisSxmReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const bytes = await context.primary.source.read(
        0,
        signature.byteLength,
        context.signal === undefined ? {} : { signal: context.signal },
      )
      const matches =
        bytes.byteLength === signature.byteLength &&
        bytes.every((byte, index) => byte === signature[index])
      if (!matches)
        return Object.freeze({ confidence: 0, reason: 'Nanonis SXM signature is absent' })
      const hinted = resourceHasHint(
        context.primary,
        nanonisSxmReaderDescriptor.extensions,
        nanonisSxmReaderDescriptor.mediaTypes,
      )
      return Object.freeze({
        confidence: hinted ? 1 : 0.99,
        reason: hinted ? 'Nanonis SXM signature and hint match' : 'Nanonis SXM signature matches',
      })
    },
    async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
      const parsed = await parseSxm(context.primary.source, limits, context.signal)
      const metadata: ScientificMetadataObject = normalizeScientificMetadataObject({
        width: parsed.width,
        height: parsed.height,
        rangeX: parsed.rangeX,
        rangeY: parsed.rangeY,
        offsetX: parsed.offsetX,
        offsetY: parsed.offsetY,
        angleDegrees: parsed.angle,
        scanDirection: parsed.scanDirection,
        ...(parsed.bias === undefined ? {} : { biasVolts: parsed.bias }),
        ...(parsed.setpoint === undefined ? {} : { zController: parsed.setpoint }),
        header: parsed.header,
      })
      const datasets = []
      const opened = new Map<string, ScientificDataset>()
      for (let index = 0; index < parsed.channels.length; index += 1) {
        const channel = parsed.channels[index]
        if (channel === undefined) continue
        const id = datasetId(channel, index)
        const identity = await createScientificDatasetIdentity({
          reader: nanonisSxmReaderDescriptor,
          datasetId: id,
          resources: [context.primary],
        })
        const dataset = identifyScientificDataset(
          sxmDataset(
            context.primary.source,
            parsed,
            channel,
            context.primary.id,
            limits.rowsPerBlock,
          ),
          identity,
        )
        opened.set(id, dataset)
        datasets.push(
          Object.freeze({
            id,
            name: `${channel.name} (${channel.direction})`,
            descriptor: dataset.descriptor,
            identity,
          }),
        )
      }
      return Object.freeze({
        reader: Object.freeze({
          id: nanonisSxmReaderDescriptor.id,
          version: nanonisSxmReaderDescriptor.version,
        }),
        format: nanonisSxmReaderDescriptor.format,
        metadata,
        datasets: Object.freeze(datasets),
        async openDataset(id: string, openOptions?: Readonly<AbortOptions>) {
          throwIfAborted(openOptions?.signal ?? context.signal)
          const dataset = opened.get(id)
          if (dataset === undefined) throw invalidInput(`Unknown Nanonis SXM dataset ${id}`)
          return dataset
        },
      })
    },
  })
}

export const nanonisSxmReader = createNanonisSxmReader()
