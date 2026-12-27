// Keep the numbers in the header's unit. The original spelling stays in the raw fields.
export function enviUnit(unit: string) {
  if (/^(?:nm|nanomet(?:er|re)s?)$/iu.test(unit)) return 'nm'
  if (/^(?:[uµμ]m|micromet(?:er|re)s?|microns?)$/iu.test(unit)) return 'µm'
  if (/^wavenumbers?$/iu.test(unit)) return 'Wavenumber'
  if (/^mhz$/iu.test(unit)) return 'MHz'
  if (/^index$/iu.test(unit)) return 'Index'
  if (/^unknown$/iu.test(unit)) return 'Unknown'
  return unit
}
