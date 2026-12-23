import type { BlockDefinition, Parameter } from '../../../src/blocks/block.ts'
import { customBlocks } from '../../../src/blocks/chain.ts'
import { blocks, checkProgram } from '../../../src/blocks/check.ts'
import type { Block, BlockParameter } from '../../../src/blocks/definitions.ts'
import { Host } from '../../../src/blocks/host.ts'
import type { PixelsResult } from '../../../src/blocks/results/pixels.ts'
import { type Cost, runTogether } from '../../../src/blocks/session.ts'
import type { SourceOptions } from '../../../src/blocks/source.ts'
import { Table } from '../../../src/blocks/table.ts'
import type { Work } from '../../../src/engine/plan.ts'
import { browserFormats } from '../../../src/inspect/browser-formats.ts'
import { nodeFormats } from '../../../src/inspect/node-formats.ts'
import { localInput } from '../../../src/inspect/node-input.ts'
import type { SelectionOptions } from '../../../src/inspect/selection.ts'
import { inspectionInput } from '../../../src/inspect/source.ts'
import type { Answer, Engine, Pixels, TestBlock, TestInput } from './engine.ts'

/**
 * A rule or an object is described as a number, and other images and ranges as text. `special` in
 * random.ts writes the values of those.
 */
function plain(field: Parameter): BlockParameter {
  const text = { description: field.description ?? '' }
  if ('anyOf' in field || field.type === 'object') return { type: 'number', ...text }
  if (field.type === 'color')
    return { type: 'string', ...text, ...(field.default ? { default: field.default } : {}) }
  if (
    field.type === 'array' ||
    field.type === 'image' ||
    field.type === 'images' ||
    field.type === 'span' ||
    field.type === 'spans'
  )
    return { type: 'string', ...text }
  return field
}

function testBlock([name, definition]: [string, BlockDefinition]): TestBlock {
  const { parameters, choose = [], some = [], optional = [], example, table } = definition
  const properties = Object.fromEntries(
    Object.entries(parameters).map(([key, field]) => [key, plain(field)]),
  )
  return {
    name,
    // Statistics gives its image on. The table is what the checks look at.
    gives: table ? 'table' : 'image',
    properties,
    // One of `some`, or all.
    choices: [...choose, ...some].map((key) => [key]).concat(some.length ? [[...some]] : []),
    required: Object.entries(properties)
      .filter(
        ([key, field]) =>
          field.default === undefined && ![...choose, ...some, ...optional].includes(key),
      )
      .map(([key]) => key),
    example,
  }
}

function runsBackwards(axis: PixelsResult['axes'][number] | undefined) {
  const from = axis?.coordinates
  if (from?.type === 'linear') return from.step < 0
  return from?.type === 'lookup' && Number(from.values.at(-1)) < Number(from.values[0])
}

/** Missing samples become NaN, so that a check does not need to know the marker of the file. */
function pixels({
  width,
  height,
  data,
  components,
  axes,
}: Pick<PixelsResult, 'width' | 'height' | 'data' | 'components' | 'axes'>): Pixels {
  const backwards = runsBackwards(axes[1])
  const counts = { width, height, components: components.length }
  const result = { kind: 'pixels', ...counts, backwards } as const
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

const opener =
  ({ data }: TestInput) =>
  (options: SelectionOptions) =>
    typeof data === 'string' ? localInput(data, options) : inspectionInput(data, options)

function opened(input: TestInput, open: SourceOptions) {
  const { data, name, companions } = input
  const select: SourceOptions = {
    ...open,
    ...(typeof data === 'string' ? {} : { name }),
    ...(companions ? { companions } : {}),
  }
  const formats = typeof data === 'string' ? nodeFormats : browserFormats
  return { select, platform: async () => formats, resolve: opener(input) }
}

const others = ({ inputs }: TestInput) =>
  new Map(
    Array.from(inputs ?? [], ([key, file]) => [
      key,
      { resolve: opener(file), select: typeof file.data === 'string' ? {} : { name: file.name } },
    ]),
  )

/** The engine in `src/engine`. See docs/architecture/image-programs.md. */
export function programsEngine(supplied: readonly Block[] = []): Engine {
  const custom = customBlocks(new Map(supplied.map((block) => [block.name, block])))
  return {
    name: 'programs',
    // Random files are opened at one position, so blocks that need a whole axis are left out.
    blocks: [...blocks, ...custom].filter(([, { planes }]) => !planes).map(testBlock),
    check: (steps) => void checkProgram(steps, custom),
    async run(input, requests, { tile, maxWorkingBytes } = {}) {
      const [first] = requests
      if (!first) throw Error('Ask for at least one result')
      const { open } = first
      if (requests.some((request) => JSON.stringify(request.open) !== JSON.stringify(open)))
        throw Error('Requests in one run open the same plane')
      const limits = maxWorkingBytes === undefined ? {} : { limits: { maxWorkingBytes } }
      const { answers, cost } = await runTogether(
        opened(input, { ...open, ...limits }),
        requests.map(({ steps, want }) => ({
          steps: checkProgram(steps, custom),
          inputs: others(input),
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
          if ('sampleType' in value) return { result: pixels(value), saved }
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
    async view(input, { open, steps }, { tile: tileSize }) {
      const program = { steps: checkProgram(steps, custom), inputs: others(input) }
      const view = await new Host(opened(input, open)).view(program, { tileSize })
      try {
        const [level] = view.levels
        if (!level) throw Error('The view has no levels')
        const { width, height, columns, rows, exact } = level
        const tiles = await Promise.all(
          Array.from({ length: columns * rows }, async (_, i) => {
            const [x, y] = [i % columns, Math.floor(i / columns)]
            return { x, y, tile: await view.tile({ level: 0, x, y }) }
          }),
        )
        const first = tiles[0] && pixels({ ...tiles[0].tile.pixels(), ...tiles[0].tile })
        const { components = 0, backwards = false } = first ?? {}
        const data: (number | bigint)[] = Array(width * height * components).fill(0)
        for (const { x, y, tile } of tiles) {
          const part = pixels({ ...tile.pixels(), width: tile.width, height: tile.height })
          const row = tile.width * components
          for (let i = 0; i < part.data.length; i++)
            data[
              ((y * tileSize + Math.floor(i / row)) * width + x * tileSize) * components + (i % row)
            ] = part.data[i] ?? 0
        }
        return { exact, pixels: { kind: 'pixels', width, height, components, data, backwards } }
      } finally {
        await view.close()
      }
    },
  }
}
