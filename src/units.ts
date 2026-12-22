/**
 * Files write micrometers in many ways. The library writes one of them, "µm" with the micro sign
 * U+00B5, so that the units of two files can be compared. The Greek letter mu, U+03BC, looks the same.
 */
export const plainUnit = (unit: string): string =>
  /^(?:um|μm|[Mm]icrons?|[Mm]icromet(?:er|re)s?)$/u.test(unit) ? 'µm' : unit.replace(/^μ/u, 'µ')
