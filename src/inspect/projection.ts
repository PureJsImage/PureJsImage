import type { CfProjection } from '../netcdf/cf.ts'

// Only expose method names and numeric parameters. The title can contain private text.
const methods = new Set([
  'albers_conic_equal_area',
  'albers_conical_equal_area',
  'albers',
  'aea',
  'lambert_conformal_conic',
  'lambert_conformal_conic_2sp',
  'lcc',
  'polar_stereographic',
  'stere',
  'transverse_mercator',
  'tmerc',
  'mercator',
  'mercator_1sp',
  'merc',
  'sinusoidal',
  'sinu',
  'utm',
  'lambert_azimuthal_equal_area',
  'laea',
  'orthographic',
  'ortho',
  'eqc',
  'geos',
])
const fields = new Set([
  'x_0',
  'y_0',
  'a',
  'b',
  'k',
  'k_0',
  'lat_0',
  'lat_1',
  'lat_2',
  'lon_0',
  'lat_ts',
  'zone',
  'h',
  'false_easting',
  'false_northing',
  'central_meridian',
  'scale_factor',
  'latitude_of_origin',
  'standard_parallel_1',
  'standard_parallel_2',
  'longitude_of_center',
  'latitude_of_center',
])

export function projectionOf(wkt: unknown, info: unknown): CfProjection | undefined {
  if (typeof wkt === 'string') {
    const method =
      /\b(?:PROJECTION|METHOD)\s*[[(]\s*["']([^"']+)/iu.exec(wkt)?.[1] ??
      /(?:^|\s)\+?proj=(\w+)/iu.exec(wkt)?.[1]
    const name = method?.toLowerCase().replaceAll(' ', '_')
    if (!name || !methods.has(name)) return
    const parameters: Record<string, number> = {}
    for (const [, label, argument, value] of wkt.matchAll(
      /(?:PARAMETER\s*[[(]\s*["']([\w ]+)["']\s*,\s*|(?:^|\s)\+?(\w+)=)([-+.\deE]+)/giu,
    )) {
      const key = (label ?? argument)?.toLowerCase().replaceAll(' ', '_')
      if (key && fields.has(key) && Number.isFinite(Number(value))) parameters[key] = Number(value)
    }
    return { name, parameters }
  }
  if (typeof info !== 'string') return
  // ENVI projection 9 puts the two standard parallels after the false origin.
  const parts = info
    .replace(/^\s*\{/u, '')
    .split(',')
    .slice(0, 9)
  if (parts.length !== 9 || parts.some((v) => !v.trim() || !Number.isFinite(Number(v)))) return
  const [id, a, b, lat, lon, x, y, p, q] = parts.map(Number)
  if (
    id === 9 &&
    a &&
    b &&
    lat !== undefined &&
    lon !== undefined &&
    x !== undefined &&
    y !== undefined &&
    p !== undefined &&
    q !== undefined
  )
    return {
      name: 'albers_conical_equal_area',
      parameters: {
        semi_major_axis: a,
        semi_minor_axis: b,
        latitude_of_projection_origin: lat,
        longitude_of_central_meridian: lon,
        false_easting: x,
        false_northing: y,
        standard_parallel: [p, q],
      },
    }
}
