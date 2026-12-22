/**
 * Authority and code of the whole coordinate reference system in WKT.
 * Datums, spheroids and units have their own codes, so only the last entry of the outer node counts.
 */
export const wktAuthority = (wkt: string): readonly [string, string] | undefined => {
  const match =
    /(?:ID|AUTHORITY)\s*[[(]\s*["']([^"']+)["']\s*,\s*["']?(\d+)["']?\s*[\])]\s*[\])]\s*$/iu.exec(
      wkt,
    )
  return match?.[1] && match[2] ? [match[1], match[2]] : undefined
}
