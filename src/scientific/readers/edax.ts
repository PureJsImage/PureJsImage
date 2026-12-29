import { throwIfAborted } from '../../abort.ts'
import { checkFileEnd, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { asciiBytes, decoderFor } from '../../host-globals.ts'
import { MemorySource, readExactly } from '../../source.ts'
import { hashImageSource } from '../../source-identity.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificResource,
} from '../reader.ts'
import { spectralStorage } from '../spectra-source.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const edaxReaderDescriptor = Object.freeze({
  id: 'purejsimage/edax',
  version: '1.0.0',
  format: 'EDAX TEAM / Genesis',
  extensions: Object.freeze(['spd', 'spc']),
  mediaTypes: Object.freeze(['application/x-edax-spd', 'application/x-edax-spc']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'multiple', axes: 'ranked' }),
})
export interface EdaxCompanion {
  readonly name: string
  /** Pin on replay to reject a replacement under the same name. */
  readonly sha256?: string
}
export interface EdaxOptions {
  readonly spectrum?: EdaxCompanion
  readonly imageParameters?: EdaxCompanion
}

const components = [{ id: 'counts', kind: 'intensity', unit: 'counts' }] as const
const magic = asciiBytes('MAPSPECTRA_DATA\0')
const spd = (b: Uint8Array) => magic.every((v, i) => b[i] === v)

function spectrumInfo(b: Uint8Array, size: number) {
  if (b.length < 456) return
  const view = viewOf(b)
  const version = view.getFloat32(0, true)
  const length = view.getUint16(32, true),
    step = view.getUint32(384, true) / 1000,
    origin = view.getFloat32(448, true)
  const offset = view.getUint32(28, true)
  if (
    (version !== Math.fround(0.61) && version !== Math.fround(0.7)) ||
    offset !== 3840 ||
    !length ||
    length > 4096 ||
    offset + 4 * length > size ||
    !Number.isFinite(origin) ||
    step <= 0 ||
    step > 1
  )
    return
  return { version: Math.round(version * 100) / 100, offset, length, step, origin }
}

function spectrum(resource: ScientificResource, header: Uint8Array) {
  const info = spectrumInfo(header, resource.source.size)
  if (!info) throw invalidInput('Invalid EDAX SPC header or spectrum extent')
  const { length, origin, step, offset } = info
  const energy: ScientificAxisDescriptor = {
    id: 'energy',
    length,
    kind: 'spectral',
    coordinates: { type: 'linear', origin, step },
    unit: 'keV',
    calibration: {
      kind: 'embedded',
      resourceId: resource.id,
      locator: 'SPC/startEnergy,evPerChan',
      formula: 'startEnergy + bin * evPerChan / 1000',
    },
  }
  return {
    energy,
    version: info.version,
    array: {
      id: 'spectrum',
      name: 'Stored SPC spectrum',
      resources: [resource],
      dataset: createContiguousArrayDataset({
        source: resource.source,
        dataOffset: offset,
        sourceLittleEndian: true,
        sourceSampleType: 'uint32',
        axes: [energy],
        components,
        limits: microscopyLimits,
      }),
    },
  }
}

async function resolve(context: ScientificOpenContext, selection: EdaxCompanion, role: string) {
  const relativeName = normalizeScientificRelativeName(selection.name)
  const resource = await context.companions?.resolve({ kind: 'role', role, relativeName }, context)
  if (!resource) throw invalidInput(`Missing selected EDAX ${role}`)
  const name = resource.name?.normalize('NFC')
  if (
    name !== undefined &&
    (relativeName.includes('/') ? name : name.split('/').at(-1)) !== relativeName
  )
    throw invalidInput('Wrong EDAX companion returned by resolver')
  if (resource.source.size > 65536) throw limitExceeded('EDAX sidecar exceeds 64 KiB')
  const bytes = Uint8Array.from(
    await readExactly(resource.source, 0, resource.source.size, context),
  )
  const identity = await hashImageSource(new MemorySource(bytes), context)
  if (selection.sha256 !== undefined && selection.sha256 !== identity.digest)
    throw invalidInput(`EDAX ${role} identity mismatch`)
  const source = new MemorySource(bytes, { identity })
  return { resource: { ...resource, source }, bytes, digest: identity.digest }
}

/** Sidecars are caller-supplied evidence. No paths are opened from embedded filenames. */
export function createEdaxReader(options: EdaxOptions = {}): ScientificReader {
  const reader: ScientificReader = {
    descriptor: edaxReaderDescriptor,
    matchesHeader(bytes) {
      return spd(bytes) || !!spectrumInfo(bytes, Number.MAX_SAFE_INTEGER)
    },
    async probe(context) {
      const { source } = context.primary
      if (source.size < 456) return { confidence: 0 }
      const header = await readExactly(source, 0, 456, context)
      return { confidence: spd(header) ? 1 : spectrumInfo(header, source.size) ? 0.96 : 0 }
    },
    async open(context) {
      const { primary } = context
      const { source } = primary
      const header = await readExactly(source, 0, 456, context)
      if (!spd(header)) {
        if (options.spectrum || options.imageParameters)
          throw invalidInput('Select an SPD map before adding companions')
        const stored = spectrum(primary, header)
        return arrayDocument(context, edaxReaderDescriptor, [stored.array], {
          edax: { spcVersion: stored.version },
        })
      }
      const view = viewOf(header)
      const width = view.getUint32(24, true),
        height = view.getUint32(28, true),
        bins = view.getUint32(32, true)
      const bytes = view.getUint32(36, true),
        offset = view.getUint32(40, true),
        frames = view.getUint32(44, true)
      if (view.getUint32(16, true) !== 1001 || (bytes !== 1 && bytes !== 2) || offset !== 1068)
        throw unsupportedOperation(
          'EDAX requires an SPD 1001 uint8 or uint16 map with a 1068-byte header',
        )
      if (
        !width ||
        !height ||
        !bins ||
        bins > 65536 ||
        !frames ||
        view.getUint32(20, true) !== width * height ||
        !Number.isSafeInteger(width * height * bins * bytes)
      )
        throw invalidInput('Inconsistent EDAX SPD dimensions')
      const end = offset + width * height * bins * bytes
      checkFileEnd(end, source.size)
      if (end !== source.size) throw invalidInput('EDAX SPD holds bytes after its map')
      // Read the leaf only for a consistency check. Never pass this field to a resolver.
      const embedded = decoderFor()
        .decode(header.subarray(48, 168))
        .split('\0')[0]
        ?.trim()
        .split(/[\\/]/u)
        .at(-1)
      const spc = options.spectrum
        ? await resolve(context, options.spectrum, 'spectrum')
        : undefined
      const stored = spc ? spectrum(spc.resource, spc.bytes) : undefined
      if (stored && stored.energy.length < bins)
        throw invalidInput('SPC has fewer channels than the SPD map')
      const ipr = options.imageParameters
        ? await resolve(context, options.imageParameters, 'image-parameters')
        : undefined
      if (ipr) {
        const name = options.imageParameters?.name.split('/').at(-1)
        if (
          options.imageParameters?.sha256 === undefined &&
          (!embedded?.toLowerCase().endsWith('.bmp') ||
            name?.toLowerCase() !== `${embedded.slice(0, -4).toLowerCase()}.ipr`)
        )
          throw invalidInput(
            'IPR does not match the SPD image reference. For a documented rename, supply a trusted IPR SHA-256.',
          )
        const v = ipr.bytes.length >= 72 ? viewOf(ipr.bytes).getUint16(0, true) : 0
        if ((v !== 333 && v !== 334) || ipr.bytes.length !== (v === 333 ? 254 : 264))
          throw unsupportedOperation('Expected EDAX IPR 333 or 334')
      }
      const spatial = (id: 'x' | 'y', length: number): ScientificAxisDescriptor => {
        if (!ipr) return indexAxis(id, length, 'space')
        const step = viewOf(ipr.bytes).getFloat32(id === 'x' ? 64 : 68, true)
        if (!(step > 0) || !Number.isFinite(step))
          throw invalidInput('Invalid EDAX IPR pixel spacing')
        return {
          id,
          kind: 'space',
          length,
          unit: 'µm',
          coordinates: { type: 'linear', origin: 0, step },
          calibration: {
            kind: 'sidecar',
            resourceId: ipr.resource.id,
            locator: id === 'x' ? 'IPR/mppX' : 'IPR/mppY',
            note: 'Relative to first center. No absolute stage origin.',
          },
        }
      }
      const energy: ScientificAxisDescriptor =
        stored && spc
          ? {
              ...stored.energy,
              length: bins,
              calibration: {
                kind: 'sidecar',
                resourceId: spc.resource.id,
                locator: 'SPC/startEnergy,evPerChan',
                formula: 'startEnergy + bin * evPerChan / 1000',
              },
            }
          : indexAxis('energy', bins, 'spectral')
      const edax = {
        frames,
        storage: 'Y,X,bin',
        spectrum: spc?.digest ?? null,
        imageParameters: ipr?.digest ?? null,
        alignment: 'unknown',
      }
      const dataset = createContiguousArrayDataset({
        source,
        dataOffset: offset,
        sourceLittleEndian: true,
        sourceSampleType: bytes === 1 ? 'uint8' : 'uint16',
        axes: [energy, spatial('x', width), spatial('y', height)],
        components,
        spectralSeries: true,
        planePairs: [
          ['x', 'y'],
          ['energy', 'x'],
        ],
        limits: microscopyLimits,
        metadata: { edax },
      })
      spectralStorage.set(dataset, {
        axisId: 'energy',
        bands: bins,
        fastAxis: 'x',
        littleEndian: true,
        resource: source,
        read(x, y, k, size, signal) {
          throwIfAborted(signal)
          const start = offset + ((y * width + x) * bins + k) * bytes
          if (size > 1048576 || start + size > source.size)
            throw limitExceeded('EDAX spectral span exceeds range limit')
          return readExactly(source, start, size, signal ? { signal } : {})
        },
      })
      const resources = [primary]
      if (spc) resources.push(spc.resource)
      if (ipr) resources.push(ipr.resource)
      const map = { id: 'map', name: 'Spatial counts', dataset, resources }
      return arrayDocument(context, edaxReaderDescriptor, stored ? [map, stored.array] : [map], {
        edax,
      })
    },
  }
  return Object.freeze(reader)
}
export const edaxReader = createEdaxReader()
