import type { ImageKind } from '../engine/types.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { BlockParameter } from './definitions.ts'
import type { Connect } from './step.ts'

/** A number, or a word that stands for a number found in the image. */
export interface NumberOrWord {
  readonly type?: undefined
  readonly description?: string
  readonly anyOf: readonly [{ readonly type: 'number' }, { readonly enum: readonly string[] }]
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
export type Parameter =
  | BlockParameter
  | NumberOrWord
  | ImageParameter
  | ImagesParameter
  | SpanParameter

/** What a block is called, takes and gives. This part is always loaded, so it holds no loops. */
export interface BlockDefinition {
  /** One line that says when to use the block, and its rule for missing samples. */
  readonly purpose: string
  readonly parameters: Readonly<Record<string, Parameter>>
  /** Exactly one of these parameters is required. */
  readonly choose?: readonly string[]
  /** These parameters may be left out, although they have no default. */
  readonly optional?: readonly string[]
  /** Kinds of image that the block takes. */
  readonly accepts: readonly ImageKind[]
  /** What it gives. `same` passes the kind of its input on. */
  readonly gives: ImageKind | 'same'
  /** True when the block adds a table. */
  readonly table?: boolean
  /** True for the block that takes every plane of an axis, opened with `at: { z: 'all' }`. */
  readonly planes?: boolean
  /** Names of the same thing in other tools. */
  readonly otherNames: readonly string[]
  readonly example: readonly OperationJsonObject[]
  /** Load the loops, when a program uses the block. */
  readonly load: () => Promise<{ readonly connect: Connect }>
}

export const everyKind: readonly ImageKind[] = ['color', 'values', 'mask', 'labels']
export const objectKinds: readonly ImageKind[] = ['mask', 'labels']
