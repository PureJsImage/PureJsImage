import { ImageError, invalidInput } from '../../errors.ts'
import type { OperationJsonObject, OperationJsonValue } from '../../operations/descriptor.ts'
import { isObject } from '../other.ts'
import { readWindow, scratch } from '../shared/window.ts'
import { type Context, derived, given, kindNames, ownValue, type Step, stepKey } from '../step.ts'
import { Table } from '../table.ts'

interface Span {
  readonly min: number
  readonly max: number
}

function spanOf(value: OperationJsonValue | undefined): Span | undefined {
  if (!isObject(value)) return
  const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } = value
  return { min: Number(min), max: Number(max) }
}

const digits = (value: number) => Number(value.toPrecision(4)).toLocaleString('en-US')

/** `40 to 80`, `at least 40` or `at most 80`. */
const text = ({ min, max }: Span, unit = '') =>
  min === Number.NEGATIVE_INFINITY
    ? `at most ${max.toLocaleString('en-US')}${unit}`
    : max === Number.POSITIVE_INFINITY
      ? `at least ${min.toLocaleString('en-US')}${unit}`
      : `${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}${unit}`

/** Marked pixels, and all pixels that are present. */
class Marked {
  marked = 0
  present = 0
}

function markedPixels(context: Context, key: string, { image, components }: Step) {
  return ownValue(context, {
    key,
    needs: [],
    image,
    block: 256,
    bytes: 0,
    begin() {
      const found = new Marked()
      const buffer = scratch()
      const reading = { channel: 0, missing: components[0]?.missing ?? [] }
      return {
        add(tile) {
          const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
          let marked = 0
          let missing = 0
          for (let i = 0; i < samples.length; i++) {
            const sample = samples[i] ?? 0
            if (Number.isNaN(sample)) missing++
            else if (sample) marked++
          }
          found.marked += marked
          found.present += samples.length - missing
        },
        finish: () => found,
      }
    },
  })
}

/** Add a condition to the program. The image and the table do not change. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const rows = spanOf(values.rows)
  const marked = spanOf(values.marked)
  if (!rows && !marked) throw invalidInput('Set "rows" or "marked", or both.')
  const { image, table } = input
  if (rows && !table)
    throw invalidInput('"rows" counts a table. Add objects, statistics or compare before expect.')
  if (marked && image.kind !== 'mask' && image.kind !== 'labels')
    throw invalidInput(
      `"marked" needs a mask or numbered objects, and this image holds ${kindNames[image.kind]}. Use threshold first.`,
    )
  const key = stepKey(input, context, values)
  // Numbered objects mark the same pixels as the mask that they were found in.
  const area = markedPixels(context, `${key}:marked`, input.objects ?? input)
  const needs = [...(rows && table ? [table] : []), ...(marked ? [area] : [])]
  const check = derived(context, `${key}:check`, needs, (made) => {
    const problems: string[] = []
    const fits = (value: number, { min, max }: Span) => value >= min && value <= max
    if (rows) {
      const { rowCount } = given(made[0], Table)
      if (!fits(rowCount, rows))
        problems.push(
          `The table has ${rowCount.toLocaleString('en-US')} ${rowCount === 1 ? 'row' : 'rows'}, expected ${text(rows)}.`,
        )
    }
    if (marked) {
      const { marked: count, present } = given(made.at(-1), Marked)
      const percent = present ? (100 * count) / present : 0
      if (!fits(percent, marked))
        problems.push(
          `${digits(percent)}% of the pixels are marked, expected ${text(marked, '%')}.`,
        )
    }
    if (problems.length)
      throw new ImageError('EXPECT_FAILED', [...problems, ...input.notes].join(' '))
  })
  return { ...input, checks: [...(input.checks ?? []), check] }
}
