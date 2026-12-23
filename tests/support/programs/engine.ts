import type { BlockParameter } from '../../../src/blocks/definitions.ts'
import type { InspectionOptions } from '../../../src/inspect/types.ts'
import type { OperationJsonObject } from '../../../src/operations/descriptor.ts'
import type { ImageSource } from '../../../src/source.ts'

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
  /** The positions along y become smaller from row to row, as in a map with its north at the top. */
  readonly backwards?: boolean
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

/** What the random programs need to know about a block. */
export interface TestBlock {
  readonly name: string
  /** What the checks look at. */
  readonly gives: 'image' | 'table'
  readonly properties: Readonly<Record<string, BlockParameter>>
  /** Sets of parameters. A step uses exactly one of them. */
  readonly choices: readonly (readonly string[])[]
  readonly required: readonly string[]
  readonly example: readonly Json[]
}

/**
 * What the checks need from an engine. Requests in one `run` are made together, so that an engine
 * can share work between them.
 */
export interface Engine {
  readonly name: string
  readonly blocks: readonly TestBlock[]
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
  /** All tiles of the largest level of a view, and whether the view says that they are exact. */
  view(
    input: TestInput,
    request: Request,
    options: { readonly tile: number },
  ): Promise<{ readonly pixels: Pixels; readonly exact: boolean }>
}
