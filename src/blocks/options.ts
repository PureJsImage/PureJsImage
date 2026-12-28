import type { ImageKind } from '../engine/types.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { DrawnPage, PictureInput } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import type { BlockDefinition } from './block.ts'
import type { builtIn } from './check.ts'

/** The part of an opening that a saved program keeps. */
export interface OpenSelection
  extends Pick<
    SelectionOptions,
    'reader' | 'page' | 'dataset' | 'axes' | 'channel' | 'frame' | 'level' | 'tolerantDecoding'
  > {
  /** Full-resolution pixels of the source, even with an explicit level. */
  readonly region?: NonNullable<SelectionOptions['region']>
  /** One index for each other axis. `all` opens every plane of one axis. */
  readonly at?: Readonly<Record<string, number | 'all'>>
  readonly component?: number
  /** What the samples mean, when the file does not say it: a mask, or numbered objects. */
  readonly kind?: ImageKind
  /**
   * Many files store small whole numbers with a scale and an offset. Blocks use the values that the
   * numbers stand for, in their unit. Set this to use the numbers. A mask and numbered objects
   * always do.
   */
  readonly stored?: boolean
}

/** Another image of a step: a program of its own. */
export interface NestedProgram {
  /** `file` is a name from `inputs`. Without `open`, the program starts from the opened image. */
  readonly open?: OpenSelection & { readonly file?: string }
  readonly steps?: readonly Step[]
}

type BuiltIns = typeof builtIn
export type BuiltIn = keyof BuiltIns

/** At least one of some fields. */
type SomeOf<V> = { [K in keyof V]: { readonly [P in K]: V[P] } & Partial<Omit<V, K>> }[keyof V]
type Span = SomeOf<{ readonly min: number; readonly max: number }>
/** Exactly one of some fields. */
type OneOf<V> = {
  [K in keyof V]: { readonly [P in K]: V[P] } & {
    readonly [P in Exclude<keyof V, K>]?: never
  }
}[keyof V]

type NumbersOf<F> = F extends { readonly properties: infer P }
  ? F extends { readonly minProperties: 1 }
    ? SomeOf<{ readonly [K in keyof P]: number }>
    : { readonly [K in keyof P]: number }
  : never

/** The type of one parameter, from its schema. `Other` is what a second image can be. */
type Value<F, Other> = F extends { readonly anyOf: readonly (infer Item)[] }
  ? Value<Item, Other>
  : F extends { readonly enum: readonly (infer Item)[] }
    ? Item
    : F extends { readonly type: 'object' }
      ? NumbersOf<F>
      : F extends { readonly type: 'span' }
        ? Span
        : F extends { readonly type: 'spans'; readonly names: readonly (infer Name)[] }
          ? { readonly [K in Name & string]?: Span }
          : F extends { readonly type: 'array'; readonly items: infer Item }
            ? readonly (Item extends 'image'
                ? Other
                : Item extends 'string'
                  ? string
                  : NumbersOf<Item>)[]
            : F extends { readonly type: 'image' }
              ? Other
              : F extends { readonly type: 'images' }
                ? Readonly<Record<string, Other>>
                : F extends { readonly type: 'string' | 'color' }
                  ? string
                  : F extends { readonly type: 'boolean' }
                    ? boolean
                    : F extends { readonly type: 'number' | 'integer' }
                      ? number
                      : never

type Listed<D, Field extends string> = D extends {
  readonly [K in Field]: readonly (infer Name)[]
}
  ? Name
  : never
type Defaulted<P> = { [K in keyof P]: P[K] extends { default: unknown } ? K : never }[keyof P]
type Values<D extends BlockDefinition, Other> = {
  readonly [K in keyof D['parameters']]: Value<D['parameters'][K], Other>
}
type Free<D extends BlockDefinition> = Listed<D, 'optional'> | Defaulted<D['parameters']>
type Picked<D extends BlockDefinition, Other, Name> = Pick<
  Values<D, Other>,
  Extract<keyof D['parameters'], Name>
>

/** Limits on any column of the table, beside the parameters that the block names. */
type ColumnsOf<V> = Partial<V> & { readonly [column: string]: Span | boolean }

type OptionsOf<D extends BlockDefinition, Other> = 'columns' extends keyof D
  ? ColumnsOf<Values<D, Other>>
  : FieldsOf<D, Other>
type FieldsOf<D extends BlockDefinition, Other> = Omit<
  Values<D, Other>,
  Extract<Listed<D, 'choose'> | Listed<D, 'some'> | Free<D>, PropertyKey>
> &
  Partial<Picked<D, Other, Free<D>>> &
  ([Listed<D, 'choose'>] extends [never] ? unknown : OneOf<Picked<D, Other, Listed<D, 'choose'>>>) &
  ([Listed<D, 'some'>] extends [never] ? unknown : SomeOf<Picked<D, Other, Listed<D, 'some'>>>)

/** Parameters of one built-in block. A second image is a step name, a program or a chain. */
export type BlockOptions<K extends BuiltIn, Other = string | NestedProgram> = OptionsOf<
  BuiltIns[K],
  Other
>

/** One method for each built-in block. Each returns a new chain and reads nothing. */
export type BlockMethods<Chain> = {
  readonly [K in BuiltIn]: (
    ...options: Record<never, never> extends BlockOptions<
      K,
      PictureInput<DrawnPage | string | URL | ImageInput> | NestedProgram | Chain
    >
      ? [
          options?: BlockOptions<
            K,
            PictureInput<DrawnPage | string | URL | ImageInput> | NestedProgram | Chain
          >,
        ]
      : [
          options: BlockOptions<
            K,
            PictureInput<DrawnPage | string | URL | ImageInput> | NestedProgram | Chain
          >,
        ]
  ) => Chain
}

/** One step: a block name with its parameters, and an optional name for later steps to use. */
export type Step =
  | {
      readonly [K in BuiltIn]: { readonly [P in K]: BlockOptions<P> } & { readonly name?: string }
    }[BuiltIn]
  | { readonly [block: `${string}.${string}`]: OperationJsonObject; readonly name?: string }
