import type {
  ScientificAffineTransform,
  ScientificAxisCoordinates,
  ScientificAxisDescriptor,
  ScientificCoordinateReferenceSystem,
} from '../scientific/dataset.ts'
import { wktAuthority } from '../wkt.ts'

import { type CfProjection, cfGridMappings } from './cf-projection.ts'

export {
  type CfProjection,
  cfGridMappings,
  cfProjection,
  gridMappingAttributes,
} from './cf-projection.ts'
export { storedUnit } from './stored-unit.ts'

/** What the values of a coordinate vector mean, by its CF attributes. */
export const cfAxisMeaning = (
  unit: string | undefined,
  standard: string | undefined,
  axis: string | undefined,
): Pick<ScientificAxisDescriptor, 'kind' | 'direction'> => {
  const kind = axis?.toUpperCase()
  if (kind === 'T' || standard === 'time' || unit?.includes(' since ')) return { kind: 'time' }
  // Units decide first. Some producers label both vectors longitude.
  const angle = /^degrees?_?(north|east|n|e)$/iu.exec(unit ?? '')?.[1]?.[0]?.toLowerCase()
  const towards = (letter: string, names: RegExp, role: string) =>
    angle === letter || (!angle && (names.test(standard ?? '') || kind === role))
  if (towards('n', /^(?:grid_)?latitude$|^projection_y/u, 'Y'))
    return { kind: 'space', direction: 'north' }
  if (towards('e', /^(?:grid_)?longitude$|^projection_x/u, 'X'))
    return { kind: 'space', direction: 'east' }
  return { kind: kind === 'X' || kind === 'Y' || kind === 'Z' ? 'space' : 'other' }
}

/** WKT decides about the coordinate system. A CF name alone still tells its kind. */
export const cfReferenceSystem = (
  wkt: string | undefined,
  name: string | undefined,
): ScientificCoordinateReferenceSystem => {
  const proj = /^\s*\+?proj=([a-z0-9_]+)/iu.exec(wkt ?? '')?.[1]
  const root = /^\s*(PROJ|GEOG|GEOD)/iu.exec(wkt ?? '')?.[1]?.toUpperCase()
  const [authority, code] = (wkt && wktAuthority(wkt)) || []
  return {
    kind: proj
      ? /^(?:latlong|longlat|lonlat)$/iu.test(proj)
        ? 'geographic'
        : 'projected'
      : root
        ? root === 'PROJ'
          ? 'projected'
          : 'geographic'
        : (cfGridMappings.find((entry) => entry.name === name)?.coordinateSystemType ?? 'unknown'),
    ...(authority && code ? { authority, code } : {}),
    ...(name ? { name } : {}),
  }
}

type LinearCoordinates = Extract<ScientificAxisCoordinates, { type: 'linear' }>

/** Meters in one unit of a coordinate vector on a flat map. */
const metersOf = (unit: string | undefined, projection: CfProjection | undefined) => {
  const name = unit?.trim() ?? ''
  if (/^(?:m|met(?:er|re)s?)$/iu.test(name)) return 1
  if (/^(?:km|kilomet(?:er|re)s?)$/iu.test(name)) return 1000
  // A scan angle of a satellite counts from its axis. PROJ places it at angle times height.
  const angle = /^(?:(micro|µ|u)rad(?:ians?)?|rad(?:ians?)?)$/iu.exec(name)
  const height = projection?.parameters.perspective_point_height
  if (!angle || projection?.name !== 'geostationary' || typeof height !== 'number') return
  return height > 0 ? (angle[1] ? height * 1e-6 : height) : undefined
}

/**
 * Column and row to the coordinates of the reference system. CF allows vectors in km or radians
 * for a system in meters. The unit is that of the vectors when they cannot be converted.
 */
export const cfPixelToModel = (
  [x, xUnit]: readonly [LinearCoordinates, string | undefined],
  [y, yUnit]: readonly [LinearCoordinates, string | undefined],
  projection: CfProjection | undefined,
  { kind }: Pick<ScientificCoordinateReferenceSystem, 'kind'>,
  wkt: string | undefined,
): { readonly pixelToModel: ScientificAffineTransform; readonly unit?: string } => {
  // The last unit of a projected system in WKT is that of its axes.
  const own = Number(
    [...(wkt ?? '').matchAll(/UNIT\s*\[\s*"[^"]*"\s*,\s*([\d.eE+-]+)/giu)].at(-1)?.[1] ?? 1,
  )
  const [across, down] =
    kind === 'projected' && own > 0
      ? [metersOf(xUnit, projection), metersOf(yUnit, projection)]
      : []
  const known = across !== undefined && down !== undefined
  const [scaleX, scaleY] = known ? [across / own, down / own] : [1, 1]
  const converted = scaleX !== 1 || scaleY !== 1
  const unit = converted ? (own === 1 ? 'm' : undefined) : xUnit === yUnit ? xUnit : undefined
  return {
    pixelToModel: [x.step * scaleX, 0, x.origin * scaleX, 0, y.step * scaleY, y.origin * scaleY],
    ...(unit ? { unit } : {}),
  }
}
