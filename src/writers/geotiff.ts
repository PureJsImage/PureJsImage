import { invalidInput } from '../errors.ts'
import { geoCoordinateSystemTypeFromWkt } from '../geo/crs.ts'
import type { Change } from '../programs/types.ts'
import type { WrittenImage } from '../programs/writer.ts'
import { wktAuthority } from '../wkt.ts'
import { isGeographicEpsg } from './epsg-geographic.ts'
import { type Field, textField } from './tiff-file.ts'
import { isMap, pixelScale } from './units.ts'

// GDAL reads at most 2,400 characters of this key.
const longestText = 2300

/** Position and coordinate system of an image on a map. */
export function geoFields(image: WrittenImage): {
  readonly fields: readonly Field[]
  readonly changes: readonly Change[]
} {
  if (!isMap(image)) {
    const scale = pixelScale(image)
    const changes: Change[] = []
    if (scale && (scale.startX || scale.startY))
      changes.push({
        code: 'POSITION_DROPPED',
        message: `TIFF leaves out the first pixel position, ${scale.startX}, ${scale.startY} ${scale.unit}.`,
      })
    if (scale && (scale.x < 0 || scale.y < 0))
      changes.push({
        code: 'POSITION_DROPPED',
        message: `TIFF stores positive pixel sizes. The steps in the source are ${scale.x}, ${scale.y} ${scale.unit}.`,
      })
    return { fields: [], changes }
  }
  const { x, y, stepX, stepY } = image.place
  if (![x, y, stepX, stepY].every(Number.isFinite) || stepX === 0 || stepY === 0)
    throw invalidInput('The position and the pixel size of a map must be finite numbers')
  const system = coordinateSystem(image)
  const keys = [...system.keys, [1025, 0, 1, 1] as const].sort((a, b) => a[0] - b[0])
  const fields: Field[] = [
    [34735, 3, [1, 1, 0, keys.length, ...keys.flat()]],
    ...(system.text ? [textField(34737, system.text)] : []),
    // The simple form has rows that go down on the map.
    ...(stepX > 0 && stepY < 0
      ? ([
          [33550, 12, [stepX, -stepY, 0]],
          [33922, 12, [0, 0, 0, x, y, 0]],
        ] satisfies Field[])
      : ([
          [34264, 12, [stepX, 0, 0, x, 0, stepY, 0, y, 0, 0, 0, 0, 0, 0, 0, 1]],
        ] satisfies Field[])),
  ]
  return { fields, changes: system.changes }
}

type Key = readonly [id: number, tag: number, count: number, value: number]

function coordinateSystem({ coordinateSystem: given = {}, place }: WrittenImage): {
  readonly keys: readonly Key[]
  readonly text?: string
  readonly changes: readonly Change[]
} {
  const compound = geoCoordinateSystemTypeFromWkt(given.wkt) === 'compound'
  const wkt = compound ? horizontalPart(given.wkt ?? '') : given.wkt
  const changes: Change[] = compound
    ? [
        {
          code: 'POSITION_DROPPED',
          message: 'The file does not name the zero level of the heights.',
        },
      ]
    : []
  const kind = geoCoordinateSystemTypeFromWkt(wkt)
  const authority = wkt ? wktAuthority(wkt) : undefined
  const code =
    (compound ? undefined : given.epsg) ??
    Number(
      authority?.[0].toUpperCase() === 'EPSG'
        ? authority[1]
        : !wkt
          ? /^EPSG[: ](\d+)$/iu.exec(place.space)?.[1]
          : undefined,
    )
  if (code > 0 && code < 32767 && ['unknown', 'projected', 'geographic'].includes(kind)) {
    const geographic = kind === 'unknown' ? isGeographicEpsg(code) : kind === 'geographic'
    return {
      keys: [
        [1024, 0, 1, geographic ? 2 : 1],
        [geographic ? 2048 : 3072, 0, 1, code],
      ],
      changes,
    }
  }
  // GeoTIFF has no field for WKT. GDAL and ArcGIS read it from the name of the coordinate system.
  const definition = `ESRI PE String = ${(wkt ?? '').trim().replace(/\s*\n\s*/gu, '')}`
  const fits = new TextEncoder().encode(definition).length <= longestText
  if (kind !== 'unknown' && fits && !definition.includes('|')) {
    changes.push({
      code: 'POSITION_DROPPED',
      message:
        'The GeoTIFF keeps the coordinate system as text in its citation. Readers that need an EPSG code may lose the position.',
    })
    return named(definition, changes)
  }
  const name = (/"([^"|]+)"/u.exec(wkt ?? '')?.[1] ?? place.space)
    .replaceAll('|', ' ')
    .slice(0, 200)
  changes.push({
    code: 'POSITION_DROPPED',
    message: `The file holds the map position, and only the name of its coordinate system, ${name}.`,
  })
  return named(name, changes)
}

/** The map part of a system that also has heights. */
function horizontalPart(wkt: string) {
  const start = wkt.search(/(?:PROJCS|PROJCRS|GEOGCS|GEOGCRS|GEODCRS)\s*\[/iu)
  let depth = 0
  for (let i = Math.max(0, start); i < wkt.length; i++) {
    if (wkt[i] === '[') depth++
    if (wkt[i] === ']' && --depth === 0) return wkt.slice(start, i + 1)
  }
  return wkt
}

/** A coordinate system that is described in text. */
function named(description: string, changes: readonly Change[]) {
  const text = `${description}|`
  const keys: readonly Key[] = [
    [1024, 0, 1, 32767],
    [3073, 34737, new TextEncoder().encode(text).length, 0],
  ]
  return { keys, text, changes }
}
