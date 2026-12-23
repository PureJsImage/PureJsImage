import type { ImageKind } from '../engine/types.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { BlockParameter } from './definitions.ts'
import type { LoadStep } from './kernels.ts'
import type { Connect } from './step.ts'

type NumberField = Extract<BlockParameter, { readonly type: 'number' | 'integer' }>

/** A few numbers with names, such as `{ min: 50 }`. */
export interface NumbersParameter {
  readonly type: 'object'
  readonly description?: string
  readonly properties: Readonly<Record<string, NumberField>>
  readonly required?: readonly string[]
  readonly minProperties?: 1
  readonly additionalProperties: false
}

/** A number, or a rule that finds the number in the image. */
export interface NumberOrRule {
  readonly type?: undefined
  readonly description?: string
  readonly anyOf: readonly [
    { readonly type: 'number' },
    { readonly enum: readonly string[] },
    NumbersParameter,
  ]
}
/** Another image: the name of an earlier step, or a program of its own, `{ open?, steps? }`. */
export interface ImageParameter {
  readonly description?: string
  readonly type: 'image'
  /** Kinds that fit. Every kind when it is left out. */
  readonly accepts?: readonly ImageKind[]
}
/** Several other images. Each one has a name that the block uses. */
export interface ImagesParameter {
  readonly description?: string
  readonly type: 'images'
}
/** `{ min, max }`. One of the two may be left out. */
export interface SpanParameter {
  readonly description?: string
  readonly type: 'span'
}
/** `{ red: { min, max } }`: such a pair for some of the names. */
export interface SpansParameter {
  readonly description?: string
  readonly type: 'spans'
  readonly names: readonly string[]
}
/** A color as `#rrggbb`. */
export interface ColorParameter {
  readonly description?: string
  readonly type: 'color'
  readonly default?: string
}
export interface ListParameter {
  readonly type: 'array'
  readonly items: 'image' | 'string' | NumbersParameter
  readonly minItems: number
  readonly maxItems: number
  readonly description?: string
}
export type Parameter =
  | ListParameter
  | BlockParameter
  | ColorParameter
  | NumberOrRule
  | NumbersParameter
  | ImageParameter
  | ImagesParameter
  | SpanParameter
  | SpansParameter

/** What a block is called, takes and gives. This part is always loaded, so it holds no loops. */
export interface BlockDefinition {
  readonly parameters: Readonly<Record<string, Parameter>>
  /** Every column of the table is a parameter too, and it has this form. */
  readonly columns?: SpanParameter
  /** Exactly one of these parameters is required. */
  readonly choose?: readonly string[]
  /** At least one of these parameters or a column is required. */
  readonly some?: readonly string[]
  /** Values that people try and that have no single meaning, with what to use in their place. */
  readonly refused?: Readonly<Record<string, string>>
  /** These parameters may be left out, although they have no default. */
  readonly optional?: readonly string[]
  /** Kinds of image that the block takes. */
  readonly accepts: readonly ImageKind[]
  /**
   * What it gives. `same` passes the kind of its input on. `smaller` does too, but a mask becomes
   * the share of marked pixels, which are values. With `numbers`, colors stay colors and everything
   * else becomes values.
   */
  readonly gives: ImageKind | 'same' | 'smaller' | 'numbers'
  /** True when the block adds a table. */
  readonly table?: boolean
  /**
   * True for the block that combines every plane of an axis, opened with `at: { z: 'all' }`. Any
   * other block works on one plane after the other.
   */
  readonly planes?: boolean
  /** Names of the same thing in other tools. */
  readonly otherNames: readonly string[]
  /** Complete steps for a program that uses the block. Messages about other names show it too. */
  readonly example: readonly OperationJsonObject[]
  /** The loops of a block that is not built in. The built-in ones are in `kernels.ts`. */
  readonly load?: (builtIn: LoadStep) => Promise<{ readonly connect: Connect }>
}

/**
 * What `describeBlocks` tells about a block. It lies beside the definition, and an app that does not
 * describe the blocks never downloads it.
 */
export interface BlockText<Definition extends BlockDefinition = BlockDefinition> {
  /** One line that says when to use the block, and its rule for missing samples. */
  readonly purpose: string
  readonly parameters: { readonly [Key in keyof Definition['parameters']]?: string }
  readonly columns?: string
}

export const everyKind: readonly ImageKind[] = ['color', 'values', 'mask', 'labels']
export const objectKinds: readonly ImageKind[] = ['mask', 'labels']
