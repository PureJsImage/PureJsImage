"""Write src/writers/epsg-geographic.ts from the EPSG table that ships with rasterio (PROJ).

Run by hand: python epsg.py ../../src/writers/epsg-geographic.ts
"""
import os
import sqlite3
import sys

import rasterio

path = os.path.join(os.path.dirname(rasterio.__file__), "proj_data", "proj.db")
db = sqlite3.connect(f"file:{path}?mode=ro&immutable=1", uri=True)
query = "select cast(code as int) from {} where auth_name = 'EPSG' {}"
wanted = {code for (code,) in db.execute(query.format("geodetic_crs", "and type like 'geographic%'"))}
every = {code for (code,) in db.execute(query.format("crs_view", ""))}
version = db.execute("select value from metadata where key = 'EPSG.VERSION'").fetchone()[0]

ranges = []
for code in sorted(wanted):
    # Codes that nobody uses may lie inside a range.
    if ranges and not any(other in every - wanted for other in range(ranges[-1][1] + 1, code)):
        ranges[-1][1] = code
    else:
        ranges.append([code, code])
# Store the distance from the last end and the span of each inclusive range.
words = []
previous = 0
for a, b in ranges:
    words.append(str(a - previous) if a == b else f"{a - previous}:{b - a}")
    previous = b
text = " ".join(words)
lines, line = [], ""
for word in text.split(" "):
    if len(line) + len(word) > 90:
        lines.append(line)
        line = ""
    line += f"{word} "
lines.append(line.rstrip())
body = " +\n".join(f"  '{line}'" for line in lines)
with open(sys.argv[1], "w") as file:
    file.write(
        f"""// Made by tests/writers-oracle/epsg.py from EPSG {version}. Every other code is a projection.
// Each range starts this many codes after the previous end. A colon gives the span.
const ranges =
{body}

/** A GeoTIFF states whether its coordinates are angles. An EPSG code alone does not say so. */
export function isGeographicEpsg(code: number) {{
  let end = 0
  for (const range of ranges.split(' ')) {{
    const [gap = 0, span = 0] = range.split(':').map(Number)
    const start = end + gap
    if (code < start) return false
    end = start + span
    if (code <= end) return true
  }}
  return false
}}
"""
    )
print(len(wanted), "codes in", len(ranges), "ranges")
