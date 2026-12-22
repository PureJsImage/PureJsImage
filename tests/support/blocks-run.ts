import { checkProgram } from '../../src/blocks/check.ts'
import type { PixelsResult } from '../../src/blocks/results/pixels.ts'
import { type Answer, runTogether, type SessionOptions } from '../../src/blocks/session.ts'
import type { SourceOptions } from '../../src/blocks/source.ts'
import { Table } from '../../src/blocks/table.ts'
import { nodeFormats } from '../../src/inspect/node-formats.ts'
import { localInput } from '../../src/inspect/node-input.ts'
import type { ImageInput } from '../../src/node-source.ts'

/** An NPY file names no axes. */
export const plane = { axes: ['axis1', 'axis0'] } as const

type Numbers = Float64Array | Float32Array | Uint8Array | Uint16Array
const codes = new Map<string, string>([
  ['Float64Array', '<f8'],
  ['Float32Array', '<f4'],
  ['Uint8Array', '|u1'],
  ['Uint16Array', '<u2'],
])
/** An NPY file with rows of `width` numbers. */
export function npy(width: number, values: Numbers) {
  const shape = `(${values.length / width}, ${width})`
  const type = codes.get(values.constructor.name)
  const text = `{'descr': '${type}', 'fortran_order': False, 'shape': ${shape}, }`
  const head = Buffer.from(`\x93NUMPY\x01\x00\x00\x00${text.padEnd(117)}\n`, 'latin1')
  head.writeUInt16LE(118, 8)
  return new Uint8Array(Buffer.concat([head, new Uint8Array(values.buffer)]))
}

/** `#` marks a pixel. Spaces and line breaks around the rows are left out. */
export function drawing(text: string) {
  const rows = text.trim().split(/\s+/u)
  const width = rows[0]?.length ?? 0
  const marks = Uint8Array.from(rows.join(''), (letter) => (letter === '#' ? 1 : 0))
  return { width, file: npy(width, marks) }
}

interface Job {
  readonly select?: SourceOptions
  readonly options?: SessionOptions
}

/** Run one program and give its result and its cost. */
export async function run(
  data: ImageInput,
  steps: readonly unknown[],
  kind: 'pixels' | 'table',
  { select = plane, options = {} }: Job = {},
) {
  const { answers, cost } = await runTogether(
    { select, resolve: (given) => localInput(data, given), platform: async () => nodeFormats },
    [{ steps: checkProgram(steps), want: { kind } }],
    options,
  )
  const [answer] = answers
  if (answer?.status !== 'fulfilled') throw answer?.reason
  return { ...answer.value, cost }
}

export async function pixels(
  data: ImageInput,
  steps: readonly unknown[],
  job?: Job,
): Promise<PixelsResult & Pick<Answer, 'steps' | 'notes' | 'report'>> {
  const { value, ...rest } = await run(data, steps, 'pixels', job)
  if (!('sampleType' in value)) throw Error('There are no pixels')
  return { ...value, ...rest }
}

export async function table(data: ImageInput, steps: readonly unknown[], job?: Job) {
  const { value, ...rest } = await run(data, steps, 'table', job)
  if (!(value instanceof Table)) throw Error('There is no table')
  return { ...rest, rows: value.rows() }
}

/** Rows of a mask or of numbered objects as text. */
export const textOf = ({ data, width }: PixelsResult) =>
  Array.from({ length: data.length / width }, (_, y) =>
    Array.from({ length: width }, (_, x) => Number(data[y * width + x]) || '.').join(''),
  )
