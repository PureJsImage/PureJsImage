import { ImageError, invalidInput, unsupportedFormat, unsupportedOperation } from './errors.ts'
import type { ScientificAffineTransform, ScientificSpatialReference } from './scientific/dataset.ts'
import { wktAuthority } from './wkt.ts'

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

/** The EPSG code of longitudes and latitudes or of a UTM zone, for three common datums. */
const knownCode = ({ projection, extras }: EnviMapInfo): number | undefined => {
  const words = extras.map((extra) => extra.toLowerCase().replace(/[^a-z0-9]/gu, ''))
  const datum = (['wgs84', 'northamerica1983', 'northamerica1927'] as const).find((name) =>
    words.includes(name),
  )
  if (!datum) return
  if (/^geographic\b/iu.test(projection))
    return { wgs84: 4326, northamerica1983: 4269, northamerica1927: 4267 }[datum]
  if (!/^utm$/iu.test(projection)) return
  const zone = Number(extras[0])
  const north = words[1] === 'north'
  if (!Number.isInteger(zone) || zone < 1 || zone > 60 || (!north && words[1] !== 'south')) return
  if (datum === 'wgs84') return (north ? 32600 : 32700) + zone
  if (!north) return
  if (datum === 'northamerica1983') return zone <= 23 ? 26900 + zone : undefined
  return zone <= 22 ? 26700 + zone : undefined
}

/** The place on a map that an ENVI header states, when it can be interpreted. */
export const enviPlace = (
  fields: Readonly<Record<string, string>>,
): ScientificSpatialReference | undefined => {
  if (fields['map info'] === undefined) return
  let map: EnviMapInfo
  try {
    map = parseMapInfo(fields['map info'])
  } catch (error) {
    // Keep the image available even when its map cannot be interpreted.
    if (error instanceof ImageError) return
    throw error
  }
  const wkt = fields['coordinate system string']?.replace(/^\s*\{|\}\s*$/gu, '').trim()
  // The text defines the system. The words of `map info` count only without it.
  const [authority, code] = (wkt ? wktAuthority(wkt) : ['EPSG', knownCode(map)]) ?? []
  const type = /^(?:PROJ(?:CS|CRS)|(GEOG(?:CS|CRS)|GEODCRS))\s*\[/iu.exec(wkt ?? '')
  const kind = coordinateType(map.projection)
  return {
    crs: {
      kind: type ? (type[1] ? 'geographic' : 'projected') : kind,
      ...(code === undefined ? {} : { authority: authority ?? 'EPSG', code }),
      name: map.projection,
    },
    pixelInterpretation: 'pixel-is-area',
    pixelToModel: map.pixelToWorld,
    ...(wkt ? { metadata: { wkt } } : {}),
  }
}
