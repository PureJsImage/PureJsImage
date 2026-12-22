import type { BlockDefinition, Parameter } from '../../../src/blocks/block.ts'
import { blocks, checkProgram } from '../../../src/blocks/check.ts'
import type { BlockDescription, BlockParameter } from '../../../src/blocks/definitions.ts'
import type { PixelsResult } from '../../../src/blocks/engine.ts'
import { type Cost, runTogether } from '../../../src/blocks/session.ts'
import type { SourceOptions } from '../../../src/blocks/source.ts'
import { Table } from '../../../src/blocks/table.ts'
import { browserPlatform } from '../../../src/browser-platform.ts'
import type { Work } from '../../../src/engine/plan.ts'
import { localInput } from '../../../src/inspect/node-input.ts'
import type { SelectionOptions } from '../../../src/inspect/selection.ts'
import { inspectionInput } from '../../../src/inspect/source.ts'
import { nodePlatform } from '../../../src/node-platform.ts'
import type { Answer, Engine, Pixels, TestInput } from './engine.ts'

/**
 * A rule or an object is described as a number, and other images and ranges as text. `special` in
 * random.ts writes the values of those.
 */
function plain(field: Parameter): BlockParameter {
  const text = { description: field.description ?? '' }
  if ('anyOf' in field || field.type === 'object') return { type: 'number', ...text }
  if (field.type === 'color')
    return { type: 'string', ...text, ...(field.default ? { default: field.default } : {}) }
  if (field.type === 'image' || field.type === 'images' || field.type === 'span')
    return { type: 'string', ...text }
  return field
}

function description([name, definition]: [string, BlockDefinition]): BlockDescription {
  const { purpose, parameters, choose = [], some = [], optional = [], example, table } = definition
  const properties = Object.fromEntries(
    Object.entries(parameters).map(([key, field]) => [key, plain(field)]),
  )
  return {
    name,
    purpose,
    inputs: ['image'],
    // Statistics gives its image on. The table is what the checks look at.
    outputs: table ? ['table'] : ['image'],
    parameters: {
      type: 'object',
      properties,
      required: Object.entries(properties)
        .filter(
          ([key, field]) =>
            field.default === undefined && ![...choose, ...some, ...optional].includes(key),
        )
        .map(([key]) => key),
      additionalProperties: false,
      ...(choose.length ? { oneOf: choose.map((key) => ({ required: [key] })) } : {}),
      // One of them, or all.
      ...(some.length
        ? { oneOf: [...some.map((key) => ({ required: [key] })), { required: some }] }
        : {}),
    },
    example,
  }
}

/** Missing samples become NaN, so that a check does not need to know the marker of the file. */
function pixels({ width, height, data, components }: PixelsResult): Pixels {
  const result = { kind: 'pixels', width, height, components: components.length } as const
  const markers = components.map(({ missing = [] }) => new Set<number | bigint>(missing))
  if (!markers.some(({ size }) => size)) return { ...result, data }
  const values: (number | bigint)[] = []
  for (const value of data)
    values.push(markers[values.length % components.length]?.has(value) ? Number.NaN : value)
  return { ...result, data: values }
}

/** Pixels of each step, and the stored tiles and decoder starts of all sources. */
function amounts(works: readonly Work[], decoded?: Cost['decoded']) {
  const sources = works.flatMap(({ stored }) => Object.values(stored))
  const sum = (name: 'tiles' | 'starts') => sources.reduce((total, item) => total + item[name], 0)
  const pixels: Record<string, number> = {}
  for (const work of works)
    for (const [name, count] of Object.entries(work.pixels))
      pixels[name] = (pixels[name] ?? 0) + count
  return {
    ...Object.fromEntries(Object.entries(pixels).sort(([a], [b]) => (a < b ? -1 : 1))),
    'stored tiles': decoded?.tiles ?? sum('tiles'),
    'decoder starts': decoded?.starts ?? sum('starts'),
  }
}

/** The engine in `src/engine`. See docs/architecture/image-programs.md. */
export function programsEngine(): Engine {
  return {
    name: 'programs',
    rules: 'programs',
    // Random files are opened at one position, so blocks that need a whole axis are left out.
    blocks: [...blocks].filter(([, { planes }]) => !planes).map(description),
    check: (steps) => void checkProgram(steps),
    async run({ data, name, companions, inputs }, requests, { tile, maxWorkingBytes } = {}) {
      const [first] = requests
      if (!first) throw Error('Ask for at least one result')
      const { open } = first
      if (requests.some((request) => JSON.stringify(request.open) !== JSON.stringify(open)))
        throw Error('Requests in one run open the same plane')
      const select: SourceOptions = {
        ...open,
        ...(maxWorkingBytes === undefined ? {} : { limits: { maxWorkingBytes } }),
        ...(typeof data === 'string' ? {} : { name }),
        ...(companions ? { companions } : {}),
      }
      const opener =
        ({ data }: TestInput) =>
        (options: SelectionOptions) =>
          typeof data === 'string' ? localInput(data, options) : inspectionInput(data, options)
      const files = new Map(
        Array.from(inputs ?? [], ([key, file]) => [
          key,
          {
            resolve: opener(file),
            select: typeof file.data === 'string' ? {} : { name: file.name },
          },
        ]),
      )
      const { answers, cost } = await runTogether(
        {
          select,
          platform: async () => (typeof data === 'string' ? nodePlatform : browserPlatform),
          resolve: opener({ data, name }),
        },
        requests.map(({ steps, want }) => ({
          steps: checkProgram(steps),
          inputs: files,
          want: { kind: want },
        })),
        tile === undefined ? {} : { size: tile },
      )
      return {
        answers: answers.map((settled): Answer => {
          if (settled.status === 'rejected') throw settled.reason
          const { value, steps } = settled.value
          const saved = { open, steps }
          if (value instanceof Table)
            return { result: { kind: 'table', rows: value.rows() }, saved }
          if ('components' in value) return { result: pixels(value), saved }
          throw Error('The checks did not ask for a file')
        }),
        // A result that turned out too large runs again, which no plan can know.
        ...(cost.runs.every(({ complete }) => complete)
          ? {
              work: {
                planned: amounts(cost.runs.map(({ plan }) => plan.work)),
                real: amounts(
                  cost.runs.map(({ work }) => work),
                  cost.decoded,
                ),
              },
            }
          : {}),
      }
    },
  }
}
