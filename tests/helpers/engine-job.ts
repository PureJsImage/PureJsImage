import { checkProgram } from '../../src/blocks/check.ts'
import {
  type Answer,
  type Cost,
  runTogether,
  type SessionOptions,
  type Want,
} from '../../src/blocks/session.ts'
import type { SourceOptions } from '../../src/blocks/source.ts'
import { nodeFormats } from '../../src/inspect/node-formats.ts'
import { localInput } from '../../src/inspect/node-input.ts'
import type { ImageInput } from '../../src/node-source.ts'

/** Run one program on the engine and return its answer with the cost of the work. */
export async function answerOf(
  data: ImageInput,
  steps: readonly unknown[],
  want: Want,
  select: SourceOptions = {},
  options: SessionOptions = {},
): Promise<Answer & { readonly cost: Cost }> {
  const { answers, cost } = await runTogether(
    { select, resolve: (given) => localInput(data, given), platform: async () => nodeFormats },
    [{ steps: checkProgram(steps), want }],
    options,
  )
  const [answer] = answers
  if (answer?.status !== 'fulfilled') throw answer?.reason ?? Error('There is no answer')
  return { ...answer.value, cost }
}

/** Every sample of the last step. */
export async function pixelsOf(
  ...[data, steps, select, options]: [
    data: ImageInput,
    steps: readonly unknown[],
    select?: SourceOptions,
    options?: SessionOptions,
  ]
) {
  const answer = await answerOf(data, steps, { kind: 'pixels' }, select, options)
  if (!('sampleType' in answer.value)) throw Error('There are no pixels')
  return { ...answer, ...answer.value }
}

const codes = new Map<string, string>([
  ['Float64Array', '<f8'],
  ['Float32Array', '<f4'],
  ['Uint8Array', '|u1'],
  ['Uint16Array', '<u2'],
  ['Int16Array', '<i2'],
  ['BigInt64Array', '<i8'],
  ['BigUint64Array', '<u8'],
])

/** An NPY file with rows of `width` numbers, or of a whole shape. Its axes are named axis1 and axis0. */
export function npyFile(
  width: number | readonly number[],
  values:
    | Float64Array
    | Float32Array
    | Uint8Array
    | Uint16Array
    | Int16Array
    | BigInt64Array
    | BigUint64Array,
) {
  const type = codes.get(values.constructor.name)
  const shape = typeof width === 'number' ? [values.length / width, width] : width
  const text = `{'descr': '${type}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`
  const head = Buffer.from(`\x93NUMPY\x01\x00\x00\x00${text.padEnd(117)}\n`, 'latin1')
  head.writeUInt16LE(118, 8)
  const { buffer, byteOffset, byteLength } = values
  return new Uint8Array(Buffer.concat([head, new Uint8Array(buffer, byteOffset, byteLength)]))
}
export const npyPlane = { axes: ['axis1', 'axis0'] } as const
