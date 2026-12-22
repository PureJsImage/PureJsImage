import { type Chain, createEntry, type Program } from '../../../src/blocks/chain.ts'
import {
  type Block,
  type BlockDescription,
  checkSteps,
  describeBlocks,
} from '../../../src/blocks/definitions.ts'
import { browserPlatform } from '../../../src/browser-platform.ts'
import { localInput } from '../../../src/inspect/node-input.ts'
import { inspectionInput } from '../../../src/inspect/source.ts'
import type { InspectionOptions } from '../../../src/inspect/types.ts'
import { nodePlatform } from '../../../src/node-platform.ts'
import type { ImageInput as NodeInput } from '../../../src/node-source.ts'
import type { OperationJsonObject } from '../../../src/operations/descriptor.ts'
import type { ImageInput, ImageSource } from '../../../src/source.ts'

export type Json = OperationJsonObject

/** One image for a check or a random program. */
export interface TestInput {
  readonly name: string
  /** Bytes, a counted source, or a local path for files that need their neighbours. */
  readonly data: Uint8Array | ImageSource | string
  readonly companions?: NonNullable<InspectionOptions['companions']>
  /** Other files, by the name that a second image has in `open.file`. */
  readonly inputs?: ReadonlyMap<string, TestInput>
}

/** One result of one program. */
export interface Request {
  readonly open: Json
  readonly steps: readonly Json[]
  readonly want: 'pixels' | 'table'
}

export interface Pixels {
  readonly kind: 'pixels'
  readonly width: number
  readonly height: number
  readonly components: number
  /** Sample `c` of pixel `x, y` is `data[(y * width + x) * components + c]`. Missing is NaN. */
  readonly data: ArrayLike<number | bigint>
}

/** Object rows have the same order whatever the tile size. Areas count full-resolution pixels. */
export interface Rows {
  readonly kind: 'table'
  readonly rows: readonly Readonly<Record<string, number>>[]
}

export interface Answer {
  readonly result: Pixels | Rows
  /** The program as a caller saves it, with every automatic value written down. */
  readonly saved: { readonly open: Json; readonly steps: readonly Json[] }
}

export interface EngineOptions {
  /** Side of the tiles. The result must not depend on it. */
  readonly tile?: number
  readonly maxWorkingBytes?: number
}

/**
 * What the checks need from an engine. Requests in one `run` are made together, so that an engine
 * can share work between them.
 */
export interface Engine {
  readonly name: string
  /** `programs` is docs/architecture/image-programs.md. `blocks` is the engine before it. */
  readonly rules: 'blocks' | 'programs'
  readonly blocks: readonly BlockDescription[]
  /** Throws when the steps are not valid. Reads nothing. */
  check(steps: readonly Json[]): void
  run(
    input: TestInput,
    requests: readonly Request[],
    options?: EngineOptions,
  ): Promise<{
    readonly answers: readonly Answer[]
    /** Named amounts of work, before and after. Left out when the engine makes no plan. */
    readonly work?: {
      readonly planned: Readonly<Record<string, number>>
      readonly real: Readonly<Record<string, number>>
    }
  }>
}

function assertProgram(
  value: Json,
  steps: readonly Json[],
  blocks: ReadonlyMap<string, Block>,
): asserts value is Json & Program {
  checkSteps(steps, blocks)
}

/** Compare tables without the order and the numbering, which this engine takes from its tiles. */
function objectRows(rows: readonly Readonly<Record<string, number>>[]) {
  const number = (row: Readonly<Record<string, number>>, name: string) => row[name] ?? 0
  return rows
    .map(({ label: _, pixelCount: _count, pixelArea = Number.NaN, ...row }) => ({
      ...row,
      area: pixelArea,
    }))
    .sort((a, b) => {
      for (const name of ['y', 'x', 'height', 'width', 'area', 'centroidX', 'centroidY']) {
        const difference = number(a, name) - number(b, name)
        if (difference) return difference
      }
      return 0
    })
}

/** The engine in `src/blocks`. */
export function blocksEngine(custom: readonly Block[] = []): Engine {
  const blocks = new Map(custom.map((block) => [block.name, block]))
  async function chainOf(input: TestInput, { open, steps }: Request, options: EngineOptions) {
    const { data, name, companions } = input
    const settings = {
      blocks: custom,
      ...(options.maxWorkingBytes === undefined
        ? {}
        : { limits: { maxWorkingBytes: options.maxWorkingBytes } }),
    }
    const program: Json = { version: 1, open, steps }
    assertProgram(program, steps, blocks)
    if (typeof data === 'string')
      return createEntry<NodeInput>(localInput, async () => nodePlatform, options.tile).run(
        data,
        program,
        settings,
      )
    return createEntry<ImageInput>(inspectionInput, async () => browserPlatform, options.tile).run(
      data,
      program,
      { ...settings, name, ...(companions ? { companions } : {}) },
    )
  }
  async function answer(chain: Chain, { want }: Request): Promise<Answer> {
    const { open, steps } = chain.toJSON()
    const saved = { open, steps }
    if (want === 'pixels') {
      const { width, height, data, components } = await chain.pixels()
      const result = { kind: want, width, height, data, components: components.length }
      return { result, saved }
    }
    const rows = (await chain.table()).rows()
    const objects = Object.hasOwn(steps.at(-1) ?? {}, 'objects')
    return { result: { kind: want, rows: objects ? objectRows(rows) : rows }, saved }
  }
  return {
    name: 'blocks',
    rules: 'blocks',
    blocks: describeBlocks(custom),
    check: (steps) => void checkSteps(steps, blocks),
    async run(input, requests, options = {}) {
      return {
        answers: await Promise.all(
          requests.map(async (request) => answer(await chainOf(input, request, options), request)),
        ),
      }
    },
  }
}
