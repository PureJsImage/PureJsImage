// Made by tests/writers-oracle/epsg.py from EPSG v12.029. Every other code is a projection.
// Each range starts this many codes after the previous end. A colon gives the span.
const ranges =
  '3819:2 2:1 64:1 17 95:24 2:9 4:7 5:3 19:1 5:1 39:96 2:109 2 10 2 2 2 2 2 2 2 2 2 2 2 2 2 2 ' +
  '2 2 2 2 2 2 2 2 3 2 75 3 3:1 2 3 5 2:1 7 65 2:1 42:46 11:108 36:10 2:8 2:1 59 2 2 2 2 2 2 ' +
  '3 2:4 3 2 12 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 ' +
  '13:1 119 96:5 12:1 5:1 11:1 59:1 16 2 11:1 5:1 4:1 5:3 7:1 11:1 58 13 3 21:1 35:3 18:1 ' +
  '14:1 31:1 88 149 55:1 248:1 72 103:1 7:1 2:1 2:1 39:1 302:1 37:1 76:1 98:2 9 2 85:1 2:1 ' +
  '3:1 2:1 44:8 30:1 11:4 45 2:1 2:1 233:1 284 2 2 2 2 13 2 2:1 2:1 111:1 18 27:1 36:1 4:1 ' +
  '14:12 3 2 2 2 2 2 2 2 2 111:1 42:1 145:1 3:2 2:1 4:2 2:1 2:1 2:1 96 48 4 23:2 2:1 18 93 ' +
  '2:1 139:1 9 4:1 118:1 42 28 11:3 4:1 9 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2:1 23:28 2:1 2:1 2:1 ' +
  '2:3 2:3 34:16 2:1 2:1 64:1 7:1 4:1 30:1 64 3 2 14 26:1 5 9:1 23:1 31 8 7:5 19 50 16:1 4:1 ' +
  '71:1 148:1 5:1 37 15:4 5 13:3 2:3 82 5 22 46 25 5 5 15:1 168 17 2:1 7 6 5 8 5 5 5 5 5 8 12 ' +
  '3 4 4 5 3 4 5 6:1 14:2 4:1 2 2:3 15:1 17:1 67:1 54 6:1 95:1 34:1 17 5 7:1 2:1 31:3 16:1 ' +
  '34:1 10:1 2:1 19 3:1 18:1 3:1 5:1 8:1 6:1 23:1 18 11 14:1 16:7 11:1 30:1 10:1 3:1 2:1 8:1 ' +
  '74:1 8990 7:1 4:1'

/** A GeoTIFF states whether its coordinates are angles. An EPSG code alone does not say so. */
export function isGeographicEpsg(code: number) {
  let end = 0
  for (const range of ranges.split(' ')) {
    const [gap = 0, span = 0] = range.split(':').map(Number)
    const start = end + gap
    if (code < start) return false
    end = start + span
    if (code <= end) return true
  }
  return false
}
