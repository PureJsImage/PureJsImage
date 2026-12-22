import { ImageError, invalidInput, unsupportedFormat, unsupportedOperation } from './errors.ts'
import type { ScientificAffineTransform, ScientificSpatialReference } from './scientific/dataset.ts'
import { geographicCode, projectedCode, utmCode, wktAuthority } from './wkt.ts'

export interface EnviMapInfo {
  readonly projection: string
  readonly referenceX: number
  readonly referenceY: number
  readonly mapX: number
  readonly mapY: number
  readonly pixelX: number
  readonly pixelY: number
  readonly extras: readonly string[]
  readonly pixelToWorld: ScientificAffineTransform
}

export const list = (value: string): readonly string[] =>
  Object.freeze(
    value
      .replace(/^\s*\{/u, '')
      .replace(/\}\s*$/u, '')
      .split(',')
      .map((entry) => entry.trim()),
  )

const finite = (value: string | undefined, label: string): number => {
  const result = Number(value)
  if (value === undefined || value.length === 0 || !Number.isFinite(result)) {
    throw invalidInput(`ENVI map info ${label} must be finite`)
  }
  return result
}

export const parseMapInfo = (value: string | undefined): EnviMapInfo => {
  if (value === undefined) throw unsupportedFormat('ENVI header has no map info georeferencing')
  const values = list(value)
  if (values.length < 7) throw invalidInput('ENVI map info requires at least seven values')
  const projection = values[0]
  if (projection === undefined || projection.length === 0) {
    throw invalidInput('ENVI map info projection name is empty')
  }
  const referenceX = finite(values[1], 'reference pixel X')
  const referenceY = finite(values[2], 'reference pixel Y')
  const mapX = finite(values[3], 'map X')
  const mapY = finite(values[4], 'map Y')
  const pixelX = finite(values[5], 'pixel size X')
  const pixelY = finite(values[6], 'pixel size Y')
  if (referenceX <= 0 || referenceY <= 0 || pixelX <= 0 || pixelY <= 0) {
    throw invalidInput('ENVI map info reference pixels and pixel sizes must be positive')
  }
  for (const extra of values.slice(7)) {
    if (!/^rotation\b/iu.test(extra)) continue
    const angle = /^rotation\s*=\s*(\S+)$/iu.exec(extra)?.[1]
    if (angle === undefined || Number(angle) !== 0)
      throw unsupportedOperation('Rotated ENVI map info is unsupported')
  }
  // ENVI map info (1, 1) is the upper-left corner of the first pixel.
  const column = referenceX - 1
  const row = referenceY - 1
  const left = mapX - column * pixelX
  const top = mapY + row * pixelY
  if (!Number.isFinite(left) || !Number.isFinite(top)) throw invalidInput('Invalid ENVI map origin')
  return Object.freeze({
    projection,
    referenceX,
    referenceY,
    mapX,
    mapY,
    pixelX,
    pixelY,
    extras: Object.freeze(values.slice(7)),
    pixelToWorld: Object.freeze([pixelX, 0, left, 0, -pixelY, top] as const),
  })
}

export const coordinateType = (projection: string) =>
  /geographic|lat\s*\/?\s*lon|longitude/u.test(projection.toLowerCase())
    ? 'geographic'
    : /utm|projection|state plane/u.test(projection.toLowerCase())
      ? 'projected'
      : 'unknown'

export function knownCode({ projection, extras }: EnviMapInfo) {
  const datum = geographicCode(projection)
  if (datum || /^geographic\b/iu.test(projection)) {
    if (
      extras.some(
        (item) => /^units\s*=/iu.test(item) && !/^units\s*=\s*(?:decimal )?degrees?$/iu.test(item),
      )
    )
      return
    return datum ?? extras.map(geographicCode).find((code) => code !== undefined)
  }
  if (
    extras.some(
      (item) => /^units\s*=/iu.test(item) && !/^units\s*=\s*(?:m|meters?|metres?)$/iu.test(item),
    )
  )
    return
  const name = projectedCode(projection)
  if (name) return name
  if (!/^utm$/iu.test(projection) || !/^(north|south)$/iu.test(extras[1] ?? '')) return
  return utmCode(
    geographicCode(extras[2] ?? ''),
    Number(extras[0]),
    extras[1]?.toLowerCase() === 'south',
  )
}

/** The place on a map that an ENVI header states, when it can be interpreted. */
export const enviPlace = (
  fields: Readonly<Record<string, string>>,
): ScientificSpatialReference | undefined => {
  const wkt = fields['coordinate system string']?.replace(/^\s*\{|\}\s*$/gu, '').trim()
  const unplaced: ScientificSpatialReference = {
    crs: { kind: 'unknown', name: 'ENVI map' },
    pixelInterpretation: 'unspecified',
    ...(wkt ? { metadata: { wkt } } : {}),
  }
  if (fields['map info'] === undefined) return wkt ? unplaced : undefined
  let map: EnviMapInfo
  try {
    map = parseMapInfo(fields['map info'])
  } catch (error) {
    // Keep the image available even when its map cannot be interpreted.
    if (error instanceof ImageError) return unplaced
    throw error
  }
  // The text defines the system. The words of `map info` count only without it.
  const [authority, code] = (wkt ? wktAuthority(wkt) : ['EPSG', knownCode(map)]) ?? []
  const type = /^(?:PROJ(?:CS|CRS)|(GEOG(?:CS|CRS)|GEODCRS))\s*\[/iu.exec(wkt ?? '')
  const kind =
    code && authority === 'EPSG'
      ? [4326, 4267, 4269, 4258].includes(Number(code))
        ? 'geographic'
        : 'projected'
      : coordinateType(map.projection)
  const projectionInfo = fields['projection info']
  return {
    crs: {
      kind: type ? (type[1] ? 'geographic' : 'projected') : kind,
      ...(code === undefined ? {} : { authority: authority ?? 'EPSG', code }),
      name: map.projection,
    },
    pixelInterpretation: 'pixel-is-area',
    pixelToModel: map.pixelToWorld,
    ...(wkt || projectionInfo
      ? { metadata: { ...(wkt ? { wkt } : {}), ...(projectionInfo ? { projectionInfo } : {}) } }
      : {}),
  }
}
