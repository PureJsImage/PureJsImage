/** Numbers for sentences. */

/** 1234567 as "1,234,567". `toLocaleString` does the same, but adds 7 MiB in Node.js. */
export const count = (value: number) => String(value).replace(/\B(?=(?:\d{3})+$)/gu, ',')
/** Without digits that nobody can read. */
export const short = (value: number) => String(Number(value.toPrecision(6)))
export const percent = (part: number, all = 1) => {
  const share = (100 * part) / all
  return part && share < 0.1 ? 'less than 0.1%' : `${Number(share.toFixed(1))}%`
}
