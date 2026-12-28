import { quoted } from './choose.ts'
import type { CitedValue, ReopenedCitation } from './types.ts'

type Leaf = string | number | boolean
/** The fields of a number by their path, such as `samples.valid`. */
export function leaves(value: unknown, path = ''): readonly (readonly [string, Leaf])[] {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return [[path, value]]
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([name, item]) =>
    // The steps are the calculation. What they give is compared.
    name === 'program' ? [] : leaves(item, path ? `${path}.${name}` : name),
  )
}

/** Calculated numbers can differ in the last digits. Everything else must be equal. */
const mostDifference = 1e-9
const calculated: ReadonlySet<CitedValue['kind']> = new Set(['mean', 'peak-ratio', 'ndvi', 'table'])
const isSame = (then: Leaf | undefined, now: Leaf | undefined, close: boolean) =>
  then === now ||
  (close &&
    typeof then === 'number' &&
    typeof now === 'number' &&
    Math.abs(then - now) <= mostDifference * Math.max(Math.abs(then), Math.abs(now)))

const shown = (value: Leaf | undefined) =>
  value === undefined ? 'missing' : typeof value === 'string' ? quoted(value) : `${value}`

/** These say how the number was made. When only they differ, the number itself can be right. */
const isSource = (path: string) => /^(?:request|files)\./u.test(path) || path.endsWith('sha256')

/** What the citation says about its number and the file does not. */
export function compareValues(then: CitedValue, now: CitedValue) {
  const [before, after] = [new Map(leaves(then)), new Map(leaves(now))]
  const differing = [...new Set([...after.keys(), ...before.keys()])].filter(
    (path) =>
      !isSame(before.get(path), after.get(path), path === 'value' && calculated.has(now.kind)),
  )
  const text = (path: string) =>
    path.endsWith('sha256') && before.has(path)
      ? `${quoted(path)} is another hash than this check finds.`
      : `${quoted(path)} is ${shown(before.get(path))} in the citation, and this file gives ${after.has(path) ? shown(after.get(path)) : 'none'}.`
  // A citation without its unit says less than the file, and nothing wrong.
  const isWrong = (path: string) => before.has(path) && !isSource(path)
  return {
    wrong: differing.filter(isWrong).map(text),
    doubts: differing.filter((path) => !isWrong(path)).map(text),
  }
}

export interface Again {
  /** What this file gives now. */
  readonly value?: CitedValue
  readonly wrong: readonly string[]
  readonly doubts: readonly string[]
  /** What the calculation tells a reader. */
  readonly notes?: readonly string[]
}

type Compared = Pick<ReopenedCitation, 'same' | 'reason' | 'checks' | 'value'>
const mostNamed = 3

const listed = (texts: readonly string[]) => [
  ...texts.slice(0, mostNamed),
  ...(texts.length > mostNamed ? [`${texts.length - mostNamed} more fields differ.`] : []),
]

/** The number decides before the picture does, because it is exact. */
export function withNumber(again: Again | undefined, answer: Compared): Compared {
  if (!again) return answer
  const { wrong, doubts, value } = again
  const checks = { ...answer.checks, value: !wrong.length && !doubts.length }
  // The words of a page are compared already, and they are its number.
  const own = value !== undefined && value.kind !== 'words'
  const base = own && !checks.file ? 'unclear' : answer.same
  const start =
    wrong.length && answer.same !== 'no'
      ? checks.file
        ? 'The file is the same, but it does not give this number.'
        : 'This is another file, and it does not give this number.'
      : answer.reason
  return {
    same: wrong.length ? 'no' : doubts.length && base === 'yes' ? 'unclear' : base,
    reason: [
      start,
      ...listed(wrong),
      ...listed(doubts),
      ...(own && checks.value ? ['It gives the same number again.'] : []),
    ].join(' '),
    checks,
    ...(value ? { value } : {}),
  }
}
