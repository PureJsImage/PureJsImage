export { stepsBetween } from '../cite/units.ts'

/** Move the point of a number by some places. The digits stay, so nothing is rounded twice. */
export function moved(value: number | string, steps: number): number | string {
  if (!steps) return value
  const amount = decimal(value)
  if (!amount) return value
  const exact = `${amount.digits}e${amount.power + steps}`
  const number = Number(exact)
  return compareNumbers(number, exact) === 0 ? number : exact
}

/** A finite sample or an exact integer, as digits times a power of ten. */
function decimal(value: number | string) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/iu.exec(String(value))
  if (!match || match[0].length > 64) return
  const [, sign, whole, fraction = '', power = '0'] = match
  return { digits: BigInt(`${sign}${whole}${fraction}`), power: Number(power) - fraction.length }
}

export function compareNumbers(left: number | string, right: number | string) {
  const a = decimal(left)
  const b = decimal(right)
  if (!a || !b) return
  const power = Math.min(a.power, b.power)
  const difference =
    a.digits * 10n ** BigInt(a.power - power) - b.digits * 10n ** BigInt(b.power - power)
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}
