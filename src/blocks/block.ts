import type { ImageKind } from '../engine/types.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { BlockParameter } from './definitions.ts'
import type { Connect } from './step.ts'

/** A number, or a word that stands for a number found in the image. */
export interface NumberOrWord {
  readonly description?: string
  readonly anyOf: readonly [{ readonly type: 'number' }, { readonly enum: readonly string[] }]
}
export type Parameter = BlockParameter | NumberOrWord

/** What a block is called, takes and gives. This part is always loaded, so it holds no loops. */
export interface BlockDefinition {
  /** One line that says when to use the block, and its rule for missing samples. */
  readonly purpose: string
  readonly parameters: Readonly<Record<string, Parameter>>
  /** Exactly one of these parameters is required. */
  readonly choose?: readonly string[]
  /** At least one of these `optional` parameters is required. */
  readonly either?: readonly string[]
  /** These parameters may be left out, although they have no default. */
  readonly optional?: readonly string[]
  /** Kinds of image that the block takes. */
  readonly accepts: readonly ImageKind[]
  /**
   * What it gives. `same` passes the kind of its input on. `smaller` does too, but a mask becomes
   * the share of marked pixels, which are values.
   */
  readonly gives: ImageKind | 'same' | 'smaller'
  /** True when the block adds a table. */
  readonly table?: boolean
  /** Names of the same thing in other tools. */
  readonly otherNames: readonly string[]
  readonly example: readonly OperationJsonObject[]
  /** Load the loops, when a program uses the block. */
  readonly load: () => Promise<{ readonly connect: Connect }>
}

export const everyKind: readonly ImageKind[] = ['color', 'values', 'mask', 'labels']
export const objectKinds: readonly ImageKind[] = ['mask', 'labels']
