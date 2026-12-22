import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { normalizeOperationJsonObject } from '../../../src/operations/descriptor.ts'
import type { Answer, Engine, EngineOptions, Json, Pixels, Rows, TestInput } from './engine.ts'

/**
 * Answers from other software for programs on one file. The scripts in `scripts/program-checks`
 * write these files. CI only reads them.
 */
export interface CheckFile {
  readonly input: { readonly path: string; readonly bytes: number; readonly sha256: string }
  readonly answeredBy: Readonly<Record<'reader' | 'steps' | 'script', string>> & {
    /** A second reader for lossy files, and how far its samples are from the first on average. */
    readonly secondReader?: string
    readonly secondReaderMean?: number
  }
  readonly checks: readonly Check[]
}

export interface Check {
  readonly name: string
  /** Set when the answer follows the rules in docs/architecture/image-programs.md. */
  readonly rules?: 'programs'
  /** A row in image-programs-evidence.md. The check must fail until the defect is fixed. */
  readonly defect?: number
  readonly open: Json
  /** Other files that the steps name, as paths from the root of the repository. */
  readonly inputs?: Readonly<Record<string, string>>
  readonly steps: readonly Json[]
  readonly expect: PixelsExpected | TableExpected
  readonly tolerance: {
    /** Largest difference of one number. */
    readonly value: number
    /** Largest signed difference on average, over the image and over each of its 16 parts. */
    readonly mean: number
    /** Share by which counts may differ. */
    readonly share: number
  }
}

export interface PixelsExpected {
  readonly width: number
  readonly height: number
  readonly components: number
  /** Samples of all components at five positions. `null` is a missing sample. */
  readonly points: readonly { readonly at: readonly number[]; readonly values: Samples }[]
  /** For 4 x 4 equal parts from left to right and top to bottom: samples present, and their sum. */
  readonly parts: readonly (readonly [count: number, sum: number])[]
}
type Samples = readonly (number | null)[]

export interface TableExpected {
  readonly rowCount: number
  readonly columns: readonly string[]
  /** The rows with the largest area, or all rows of a table without areas. */
  readonly rows: readonly (readonly number[])[]
  readonly totalArea?: number
}

const wrong = (what: string): never => {
  throw Error(`Invalid check file: ${what}`)
}
const object = (value: unknown, what: string) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? normalizeOperationJsonObject(value)
    : wrong(what)
const list = (value: unknown, what: string): readonly unknown[] =>
  Array.isArray(value) ? value : wrong(what)
const number = (value: unknown, what: string) =>
  typeof value === 'number' && Number.isFinite(value) ? value : wrong(what)
const text = (value: unknown, what: string) => (typeof value === 'string' ? value : wrong(what))
const numbers = (value: unknown, what: string) =>
  list(value, what).map((item) => number(item, what))

function expected(raw: Json): Check['expect'] {
  if ('rowCount' in raw) {
    const { rowCount, columns, rows, totalArea } = raw
    return {
      rowCount: number(rowCount, 'rowCount'),
      columns: list(columns, 'columns').map((item) => text(item, 'columns')),
      rows: list(rows, 'rows').map((row) => numbers(row, 'rows')),
      ...(totalArea === undefined ? {} : { totalArea: number(totalArea, 'totalArea') }),
    }
  }
  return {
    width: number(raw.width, 'width'),
    height: number(raw.height, 'height'),
    components: number(raw.components, 'components'),
    points: list(raw.points, 'points').map((item) => {
      const { at, values } = object(item, 'points')
      return {
        at: numbers(at, 'at'),
        values: list(values, 'values').map((value) =>
          value === null ? null : number(value, 'values'),
        ),
      }
    }),
    parts: list(raw.parts, 'parts').map((item) => {
      const [count, sum] = numbers(item, 'parts')
      return [number(count, 'parts'), number(sum, 'parts')]
    }),
  }
}

export function parseCheckFile(source: string): CheckFile {
  const { schemaVersion, input, answeredBy, checks } = object(JSON.parse(source), 'root')
  if (schemaVersion !== 1) wrong('schemaVersion')
  const { path, bytes, sha256 } = object(input, 'input')
  const by = object(answeredBy, 'answeredBy')
  const { secondReader, secondReaderMean } = by
  return {
    input: {
      path: text(path, 'path'),
      bytes: number(bytes, 'bytes'),
      sha256: text(sha256, 'sha256'),
    },
    answeredBy: {
      reader: text(by.reader, 'reader'),
      steps: text(by.steps, 'steps'),
      script: text(by.script, 'script'),
      ...(secondReader === undefined
        ? {}
        : {
            secondReader: text(secondReader, 'secondReader'),
            secondReaderMean: number(secondReaderMean, 'secondReaderMean'),
          }),
    },
    checks: list(checks, 'checks').map((item): Check => {
      const { name, rules, defect, open, inputs, steps, expect, tolerance } = object(item, 'checks')
      const near = object(tolerance, 'tolerance')
      if (rules !== undefined && rules !== 'programs') wrong('rules')
      return {
        name: text(name, 'name'),
        ...(rules === undefined ? {} : { rules: 'programs' }),
        ...(defect === undefined ? {} : { defect: number(defect, 'defect') }),
        open: object(open, 'open'),
        ...(inputs === undefined
          ? {}
          : {
              inputs: Object.fromEntries(
                Object.entries(object(inputs, 'inputs')).map(([key, path]) => [
                  key,
                  text(path, 'inputs'),
                ]),
              ),
            }),
        steps: list(steps, 'steps').map((step) => object(step, 'steps')),
        expect: expected(object(expect, 'expect')),
        tolerance: {
          value: number(near.value, 'tolerance'),
          mean: number(near.mean, 'tolerance'),
          share: number(near.share, 'tolerance'),
        },
      }
    }),
  }
}

/** Collects differences, so that a failure shows their sign and not only their size. */
class Differences {
  readonly problems: string[] = []
  largest = 0
  /** Signed, over all samples of the image or all numbers of the table rows. */
  mean = 0
  near(what: string, got: number, want: number, slack: number) {
    const difference = got - want
    if (!(Math.abs(difference) <= Math.abs(this.largest))) this.largest = difference
    if (!(Math.abs(difference) <= slack)) this.problems.push(`${what} is ${got}, expected ${want}`)
  }
}

const gridSize = 4

/** Count and add the samples of 16 parts. A lost tile or a small bias shows in at least one. */
function parts({ width, height, components, data }: Pixels) {
  const result = Array.from({ length: gridSize ** 2 }, () => ({ count: 0, sum: 0 }))
  for (let y = 0; y < height; y++) {
    const down = Math.floor((y * gridSize) / height)
    for (let x = 0; x < width; x++) {
      const part = result[down * gridSize + Math.floor((x * gridSize) / width)]
      if (!part) continue
      for (let c = 0; c < components; c++) {
        const value = Number(data[(y * width + x) * components + c])
        if (Number.isNaN(value)) continue
        part.count++
        part.sum += value
      }
    }
  }
  return result
}

function comparePixels(got: Pixels, want: PixelsExpected, near: Check['tolerance']) {
  const found = new Differences()
  for (const key of ['width', 'height', 'components'] as const)
    found.near(key, got[key], want[key], 0)
  if (found.problems.length) return found
  for (const { at, values } of want.points) {
    const [x = 0, y = 0] = at
    values.forEach((value, c) => {
      const what = `sample ${c} at ${x}, ${y}`
      const sample = Number(got.data[(y * got.width + x) * got.components + c])
      if (value === null || Number.isNaN(sample)) {
        if (value !== null || !Number.isNaN(sample))
          found.problems.push(`${what} is ${sample}, expected ${value ?? 'a missing sample'}`)
      } else found.near(what, sample, value, near.value)
    })
  }
  let count = 0
  let difference = 0
  parts(got).forEach((part, index) => {
    const [samples, sum] = want.parts[index] ?? [0, 0]
    const where = `part ${(index % gridSize) + 1}, ${Math.floor(index / gridSize) + 1}`
    found.near(`samples present in ${where}`, part.count, samples, near.share * samples)
    if (part.count && part.count === samples)
      found.near(`mean of ${where}`, part.sum / part.count, sum / samples, near.mean)
    count += samples
    difference += part.sum - sum
  })
  found.mean = count ? difference / count : 0
  if (!(Math.abs(found.mean) <= near.mean))
    found.problems.push(`the mean signed difference is ${found.mean.toPrecision(3)}`)
  return found
}

function compareTable({ rows }: Rows, want: TableExpected, near: Check['tolerance']) {
  const found = new Differences()
  found.near('rowCount', rows.length, want.rowCount, Math.ceil(near.share * want.rowCount))
  const sorted = [...rows]
  if (want.totalArea !== undefined) {
    const total = rows.reduce((sum, row) => sum + (row.area ?? Number.NaN), 0)
    found.near('total area', total, want.totalArea, near.share * want.totalArea)
    // The order of the scripts: largest first, then from the top left.
    const value = (row: Readonly<Record<string, number>>, name: string) => row[name] ?? 0
    sorted.sort(
      (a, b) =>
        value(b, 'area') - value(a, 'area') ||
        value(a, 'y') - value(b, 'y') ||
        value(a, 'x') - value(b, 'x'),
    )
  }
  let difference = 0
  let count = 0
  want.rows.forEach((row, index) => {
    row.forEach((value, column) => {
      const name = want.columns[column] ?? ''
      const got = sorted[index]?.[name] ?? Number.NaN
      found.near(`${name} of row ${index}`, got, value, near.value)
      difference += got - value
      count++
    })
  })
  found.mean = count ? difference / count : 0
  return found
}

export interface CheckResult {
  readonly problems: readonly string[]
  /** `mean signed difference -0.498, largest -1` */
  readonly summary: string
}

const short = (value: number) => (value ? Number(value.toPrecision(3)).toString() : '0')

/** Run one check. `root` is the repository. */
export async function runCheck(
  engine: Engine,
  { input }: CheckFile,
  { open, inputs = {}, steps, expect, tolerance }: Check,
  root: string,
  options: EngineOptions = {},
): Promise<CheckResult> {
  const read = (path: string): TestInput & { readonly data: Uint8Array } => ({
    name: path.slice(path.lastIndexOf('/') + 1),
    data: new Uint8Array(readFileSync(`${root}/${path}`)),
  })
  const { name, data } = read(input.path)
  if (createHash('sha256').update(data).digest('hex') !== input.sha256)
    throw Error(`${input.path} has changed. Run scripts/program-checks/make.py again.`)
  const want = 'rowCount' in expect ? 'table' : 'pixels'
  const others = new Map(Object.entries(inputs).map(([key, path]) => [key, read(path)]))
  const main = { name, data, ...(others.size ? { inputs: others } : {}) }
  const { answers } = await engine.run(main, [{ open, steps, want }], options)
  const found = compareAnswer(answers[0], expect, tolerance)
  return {
    problems: found.problems,
    summary: `mean signed difference ${short(found.mean)}, largest ${short(found.largest)}`,
  }
}

function compareAnswer(
  answer: Answer | undefined,
  expect: Check['expect'],
  tolerance: Check['tolerance'],
) {
  if (answer?.result.kind === 'pixels' && 'points' in expect)
    return comparePixels(answer.result, expect, tolerance)
  if (answer?.result.kind === 'table' && 'rowCount' in expect)
    return compareTable(answer.result, expect, tolerance)
  throw Error('The engine did not return the kind of result that was asked for')
}
