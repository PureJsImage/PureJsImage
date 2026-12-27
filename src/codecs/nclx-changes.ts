const primaryNames: Readonly<Record<number, string>> = { 9: 'Rec. 2020', 12: 'Display P3' }
const curveNames: Readonly<Record<number, string>> = {
  1: 'the BT.709 curve',
  6: 'the BT.709 curve',
  8: 'linear light',
  14: 'the BT.709 curve',
  15: 'the BT.709 curve',
  16: 'PQ (HDR)',
  18: 'HLG (HDR)',
}

/** The sentences for `colorChanges` of an AVIF or HEIF file, which states its colors as numbers. */
export function nclxChanges(
  primaries = 2,
  curve = 2,
  converted: boolean,
  limitedRange: boolean,
): readonly string[] {
  const parts = [
    primaries > 2 && (primaryNames[primaries] ?? `color primaries ${primaries}`),
    curve !== 2 && curve !== 13 && (curveNames[curve] ?? `transfer curve ${curve}`),
  ].filter(Boolean)
  const from = parts.join(' with ')
  return [
    ...(!from
      ? []
      : converted
        ? [`The colors were converted to sRGB from ${from}.`]
        : [`The file uses ${from}. This reader does not convert it to sRGB.`]),
    ...(limitedRange
      ? [
          'The file uses the limited video range, 16 to 235 of 255. The samples were stretched to the full range.',
        ]
      : []),
  ]
}
