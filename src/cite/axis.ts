import { median, middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, isValue, isYear, numberOf } from './cells.ts'
import type { Placed } from './direction.ts'
import type { Look } from './table.ts'

/** The scale of a chart has at least this many numbers. */
const fewest = 4

const equal = (values: readonly number[]) => {
  const usual = median(values) ?? 0
  return values.every((value) => Math.abs(value - usual) < 0.1 * Math.abs(usual))
}

/**
 * Whether a number belongs to the scale at the side of a chart: numbers below each other that get
 * smaller by equal steps at equal distances. Years and counted rows can do that in a table.
 */
export const isScale = ({ words }: Cell, look: Look): boolean =>
  words.length < 4 && words.some((word) => isTick(word, look))

function isTick(word: Placed, { lines, letters }: Look) {
  if (!isValue(word.text) || isYear(word.text)) return false
  const same = (value: number, other: number) => Math.abs(value - other) < 0.35 * letters
  // The name of the scale is written from top to bottom beside it, so words count and not cells.
  const column = lines
    .flatMap(({ cells }) => cells.flatMap(({ words }) => words))
    .filter(
      (one) =>
        isValue(one.text) &&
        (same(rightOf(one), rightOf(word)) ||
          same(one.x, word.x) ||
          same(middleX(one), middleX(word))),
    )
    .sort((a, b) => a.y - b.y)
  const at = column.indexOf(word)
  for (let from = Math.max(0, at - fewest + 1); from <= at; from++) {
    const run = column.slice(from, from + fewest)
    if (run.length < fewest) break
    const numbers = run.map(({ text }) => numberOf(text))
    const steps = numbers.slice(1).map((value, i) => (numbers[i] ?? 0) - value)
    const gaps = run.slice(1).map((one, i) => middleY(one) - middleY(run[i] ?? one))
    if (steps.every((step) => step > 0 && step !== 1) && equal(steps) && equal(gaps)) return true
  }
  return false
}
