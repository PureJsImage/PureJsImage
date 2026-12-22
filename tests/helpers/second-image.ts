import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkProgram } from '../../src/blocks/check.ts'
import {
  type Answer,
  type Cost,
  runTogether,
  type SessionOptions,
  type Want,
} from '../../src/blocks/session.ts'
import type { SourceOptions } from '../../src/blocks/source.ts'
import type { FileInput, Inputs, Opening } from '../../src/blocks/sources.ts'
import { Table } from '../../src/blocks/table.ts'
import { nodeFormats } from '../../src/inspect/node-formats.ts'
import { localInput } from '../../src/inspect/node-input.ts'
import type { ImageInput } from '../../src/node-source.ts'

const root = join(import.meta.dirname, '../..')
export const fixture = (name: string) =>
  readFile(join(root, 'tests/fixtures/program-checks', name)).then((data) => new Uint8Array(data))

/** A file as a program names it. */
export const file = (data: ImageInput, select: SourceOptions = {}): FileInput => ({
  resolve: (given) => localInput(data, given),
  select,
})
export const files = (list: Readonly<Record<string, ImageInput>>): Inputs =>
  new Map(Object.entries(list).map(([name, data]) => [name, file(data)]))
export const opening = (data: ImageInput, select: SourceOptions = {}): Opening => ({
  file: file(data),
  select,
})

export interface Job {
  readonly data: ImageInput
  readonly open?: SourceOptions
  readonly inputs?: Inputs
  readonly steps: readonly unknown[]
  readonly options?: SessionOptions
}

async function answer({ data, open = {}, inputs, steps, options = {} }: Job, want: Want) {
  const { answers, cost } = await runTogether(
    {
      select: open,
      resolve: (given) => localInput(data, given),
      platform: async () => nodeFormats,
    },
    [{ steps: checkProgram(steps), want, ...(inputs ? { inputs } : {}) }],
    options,
  )
  const [first] = answers
  if (first?.status !== 'fulfilled') throw first?.reason
  const made: Answer & { cost: Cost } = { ...first.value, cost }
  return made
}

export async function pixels(job: Job) {
  const { value, ...rest } = await answer(job, { kind: 'pixels' })
  if (!('data' in value) || !('components' in value)) throw Error('There are no pixels')
  return { ...value, ...rest }
}
export async function table(job: Job) {
  const { value, ...rest } = await answer(job, { kind: 'table' })
  if (!(value instanceof Table)) throw Error('There is no table')
  return { rows: value.rows(), columns: value.columns, ...rest }
}
/** The image of the last step as a PNG file. */
export async function png(job: Job) {
  const { value } = await answer(job, { kind: 'file', format: 'png' })
  if (!('bytes' in value) || !value.bytes) throw Error('There is no file')
  return value.bytes
}
