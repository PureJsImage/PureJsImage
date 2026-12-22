/** Only match a complete datum name. A reference ellipsoid alone does not define a datum. */
export function geographicCode(name: string) {
  const key = name
    .toUpperCase()
    .replace(/[ _/-]/gu, '')
    .replace(/^(?:GCS|D(?=WGS|NORTH|NAD|ETRS))/u, '')
  if (/^WGS(?:19)?84$/u.test(key)) return 4326
  if (/^(?:NAD|NORTHAMERICAN?(?:DATUM)?)(?:19)?83$/u.test(key)) return 4269
  if (/^(?:NAD|NORTHAMERICAN?(?:DATUM)?)(?:19)?27$/u.test(key)) return 4267
  if (/^(?:ETRS(?:19)?89|EUROPEANTERRESTRIALREFERENCESYSTEM1989)$/u.test(key)) return 4258
}

export function utmCode(datum: number | undefined, zone: number, south: boolean) {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) return
  if (datum === 4326) return (south ? 32700 : 32600) + zone
  if (south) return
  if (datum === 4269 && zone <= 23) return 26900 + zone
  if (datum === 4267 && zone <= 22) return 26700 + zone
}

const web =
  /^(?:WGS(?:19)?84)?(?:WEBMERCATOR(?:AUXILIARYSPHERE)?|PSEUDOMERCATOR|POPULARVISUALISATIONPSEUDOMERCATOR)$/u

export function projectedCode(name: string) {
  const key = name.toUpperCase().replace(/[ _/-]/gu, '')
  if (web.test(key)) return 3857
  const utm = /^([A-Z0-9]+)UTM(?:ZONE)?(\d{1,2})([NS])$/u.exec(key)
  if (utm?.[1]) return utmCode(geographicCode(utm[1]), Number(utm[2]), utm[3] === 'S')
}

function projCode(text: string) {
  const args = new Map<string, string>()
  for (const token of text.toLowerCase().split(/\s+/u)) {
    const [key, value = ''] = token.replace(/^\+/u, '').split('=')
    if (!key || args.has(key)) return
    args.set(key, value)
  }
  const init = /^epsg:(\d+)$/u.exec(args.get('init') ?? '')
  if (init && args.size === 1) return Number(init[1])
  const projection = args.get('proj')
  const datum = geographicCode(args.get('datum') ?? '')
  const allowed = ['proj', 'type', 'datum', 'no_defs', 'wktext', 'units', 'axis']
  if (args.has('axis') && args.get('axis') !== 'enu') return
  if (args.has('units') && args.get('units') !== 'm') return
  if (projection === 'utm') allowed.push('zone', 'south')
  if (projection === 'merc')
    allowed.push('a', 'b', 'lat_ts', 'lon_0', 'x_0', 'y_0', 'k', 'k_0', 'nadgrids')
  if ([...args.keys()].some((key) => !allowed.includes(key))) return
  if (projection === 'utm') return utmCode(datum, Number(args.get('zone')), args.has('south'))
  if (projection === 'longlat' || projection === 'latlong' || projection === 'lonlat') return datum
  if (projection === 'webmerc' && (!args.has('datum') || datum === 4326)) return 3857
  if (
    projection === 'merc' &&
    Number(args.get('a')) === 6378137 &&
    Number(args.get('b')) === 6378137 &&
    (!args.has('datum') || datum === 4326) &&
    (!args.has('nadgrids') || args.get('nadgrids') === '@null') &&
    ['lat_ts', 'lon_0', 'x_0', 'y_0'].every((k) => Number(args.get(k) ?? 0) === 0) &&
    ['k', 'k_0'].every((k) => Number(args.get(k) ?? 1) === 1)
  )
    return 3857
}

function inferredCode(text: string) {
  if (/^\+?(?:proj|init)=/iu.test(text)) return projCode(text)
  const root = /^(PROJCS|PROJCRS|GEOGCS|GEOGCRS|GEODCRS)\s*[[(]\s*["']([^"']+)["']/iu.exec(text)
  if (!root?.[1] || !root[2] || !/[\])]$/u.test(text)) return
  const projected = /^PROJ/iu.test(root[1])
  const code = projected ? projectedCode(root[2]) : geographicCode(root[2])
  if (!code) return
  const datum = /\bDATUM\s*[[(]\s*["']([^"']+)/iu.exec(text)?.[1]
  const expected =
    code === 3857 || code >= 32601 ? 4326 : code >= 26901 ? 4269 : code >= 26701 ? 4267 : code
  if (datum && geographicCode(datum) !== expected) return
  if (
    /\bPRIMEM\s*[[(]\s*["'][^"']+["']\s*,\s*(?!0(?:\.0*)?\s*[,\])])/iu.test(
      text.replace(/,\s+/gu, ','),
    )
  )
    return
  if (!projected) {
    if (/\b(?:ANGLE)?UNIT\s*[[(]\s*["'](?:grad|gon|rad)/iu.test(text)) return
    return code
  }
  const method = /\bPROJECTION\s*[[(]\s*["']([^"']+)/iu
    .exec(text)?.[1]
    ?.toLowerCase()
    .replaceAll(' ', '_')
  if (
    method &&
    (code === 3857
      ? !['mercator_1sp', 'mercator_auxiliary_sphere'].includes(method)
      : method !== 'transverse_mercator')
  )
    return
  if (/\bUNIT\s*[[(]\s*["'](?:foot|feet|us.survey|ft)/iu.test(text)) return
  const params: Record<string, number> = {
    central_meridian: code === 3857 ? 0 : (code % 100) * 6 - 183,
    false_easting: code === 3857 ? 0 : 500000,
    false_northing: code >= 32701 ? 10000000 : 0,
    scale_factor: code === 3857 ? 1 : 0.9996,
    latitude_of_origin: 0,
    standard_parallel_1: 0,
    auxiliary_sphere_type: 0,
  }
  for (const [, name, value] of text.matchAll(
    /PARAMETER\s*[[(]\s*["']([^"']+)["']\s*,\s*([^,\])]+)/giu,
  )) {
    if (!name || params[name.toLowerCase().replaceAll(' ', '_')] !== Number(value)) return
  }
  return code
}

/** Codes of nested datums, spheroids and units do not identify the outer system. */
export const wktAuthority = (wkt: string): readonly [string, string] | undefined => {
  const text = wkt.trim()
  const match =
    /(?:ID|AUTHORITY)\s*[[(]\s*["']([^"']+)["']\s*,\s*["']?(\d+)["']?\s*[\])]\s*[\])]$/iu.exec(text)
  if (match?.[1] && match[2]) return [match[1], match[2]]
  const code = inferredCode(text)
  return code === undefined ? undefined : ['EPSG', String(code)]
}
