import { invalidInput } from '../../errors.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../../json-value.ts'
import { drawn, needKind } from '../shared/drawn.ts'
import { Runs } from '../shared/runs.ts'
import { type Context, derived, given, type Step, stepKey } from '../step.ts'
import { Table } from '../table.ts'

interface Limits {
  readonly column: string
  readonly min: number
  readonly max: number
}

/** 1 for each object with a pixel at the edge of the image. */
function atEdge({ width, height, first, from, to, object, count }: Runs) {
  const touching = new Uint8Array(count)
  for (let y = 0; y < height; y++)
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++)
      if (y === 0 || y === height - 1 || from[i] === 0 || to[i] === width)
        touching[(object[i] ?? 0) - 1] = 1
  return touching
}

/** 1 for each row whose values lie within all limits. A row without a value does not fit. */
function fitting(table: Table, limits: readonly Limits[]) {
  const fits = new Uint8Array(table.rowCount).fill(1)
  for (const { column, min, max } of limits) {
    const values = table.column(column)
    const integers = table.columns.find((item) => item.name === column)?.integers
    for (let i = 0; i < fits.length; i++) {
      const value = integers?.[i] || (values[i] ?? Number.NaN)
      if (!(value >= min && value <= max)) fits[i] = 0
    }
  }
  return fits
}

/** The objects that stay, under the numbers that they have in the image. */
export function filterRuns(runs: Runs, fits: Uint8Array, grow: (bytes: number) => void): Runs {
  const { height, first, from, to, object, count, numbers } = runs
  const place = new Uint32Array(count + 1)
  const kept = numbers
    ? numbers.filter((_, i) => fits[i])
    : new Uint32Array(fits.reduce((sum, fit) => sum + fit, 0))
  let objects = 0
  for (let i = 0; i < count; i++)
    if (fits[i]) {
      if (!numbers) kept[objects] = i + 1
      objects++
      place[i + 1] = objects
    }
  let length = 0
  for (let i = 0; i < object.length; i++) if (place[object[i] ?? 0]) length++
  grow(12 * length + 4 * (height + 1) + kept.byteLength)
  const rows = new Uint32Array(height + 1)
  const starts = new Uint32Array(length)
  const ends = new Uint32Array(length)
  const owners = new Uint32Array(length)
  let made = 0
  for (let y = 0; y < height; y++) {
    rows[y] = made
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++) {
      const id = place[object[i] ?? 0] ?? 0
      if (!id) continue
      starts[made] = from[i] ?? 0
      ends[made] = to[i] ?? 0
      owners[made++] = id
    }
  }
  rows[height] = made
  return new Runs(runs, { first: rows, from: starts, to: ends }, owners, objects, kept)
}

function filterTable({ columns, axes }: Table, fits: Uint8Array) {
  const kept = columns.map((column) => ({
    ...column,
    ...(column.integers ? { integers: column.integers.filter((_, i) => fits[i]) } : {}),
    values: column.values.filter((_, i) => fits[i]),
  }))
  return new Table(kept[0]?.values.length ?? 0, kept, axes)
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  needKind(context, input.image, ['labels'], 'Use objects first.')
  const { runs, measured } = input
  if (!runs || !measured)
    throw invalidInput('keep needs the table of the objects. Put objects just before keep.')
  const { touchingEdge, ...rest } = values
  const limits = Object.entries(rest).map(([column, value]): Limits => {
    const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } =
      normalizeOperationJsonObject(value)
    return { column, min: Number(min), max: Number(max) }
  })
  const key = stepKey(input, context, values)
  const needs = [runs, measured] as const
  const fits = derived(context, `${key}:fits`, needs, ([found, made]) => {
    const fits = fitting(given(made, Table), limits)
    if (touchingEdge === undefined) return fits
    const touching = atEdge(given(found, Runs))
    return fits.map((fit, i) => (Boolean(touching[i]) === touchingEdge ? fit : 0))
  })
  const kept = derived(context, `${key}:runs`, [runs, fits], ([found, chosen], grow) =>
    filterRuns(given(found, Runs), given(chosen, Uint8Array), grow),
  )
  const table = derived(context, `${key}:table`, [measured, fits], ([made, chosen], grow) => {
    const small = filterTable(given(made, Table), given(chosen, Uint8Array))
    grow(8 * small.rowCount * small.columns.length)
    return small
  })
  return { ...drawn(context, input, key, kept, 'labels'), table, measured: table }
}
