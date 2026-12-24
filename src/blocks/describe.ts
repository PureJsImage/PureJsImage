import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import type { BlockDefinition, BlockText, Parameter } from './block.ts'
import { text as blur } from './blur/block.ts'
import { text as calculate } from './calculate/block.ts'
import { builtIn } from './check.ts'
import { text as compare } from './compare/block.ts'
import { text as component } from './component/block.ts'
import { customDefinition, customText } from './custom/block.ts'
import type { Block } from './definitions.ts'
import { text as despeckle } from './despeckle/block.ts'
import { text as evenLight } from './evenLight/block.ts'
import { text as expect } from './expect/block.ts'
import { text as fillHoles } from './fillHoles/block.ts'
import { text as flip } from './flip/block.ts'
import { text as gray } from './gray/block.ts'
import { text as keep } from './keep/block.ts'
import { text as mask } from './mask/block.ts'
import { text as match } from './match/block.ts'
import { text as matchColor } from './matchColor/block.ts'
import { text as median } from './median/block.ts'
import { text as merge } from './merge/block.ts'
import { text as montage } from './montage/block.ts'
import { text as morphology } from './morphology/block.ts'
import { text as objects } from './objects/block.ts'
import { text as outline } from './outline/block.ts'
import { text as overlay } from './overlay/block.ts'
import { text as pageFacts } from './pageFacts/block.ts'
import { text as project } from './project/block.ts'
import { text as rectify } from './rectify/block.ts'
import { text as region } from './region/block.ts'
import { text as removeBorders } from './removeBorders/block.ts'
import { text as resize } from './resize/block.ts'
import { text as rotate } from './rotate/block.ts'
import { text as scaleBar } from './scaleBar/block.ts'
import { text as sharpen } from './sharpen/block.ts'
import { text as split } from './split/block.ts'
import { text as statistics } from './statistics/block.ts'
import { text as straighten } from './straighten/block.ts'
import { text as subtractBackground } from './subtractBackground/block.ts'
import { description as text } from './text/block.ts'
import { text as threshold } from './threshold/block.ts'

const texts = {
  region,
  component,
  resize,
  flip,
  rotate,
  gray,
  blur,
  median,
  sharpen,
  matchColor,
  subtractBackground,
  calculate,
  match,
  project,
  mask,
  threshold,
  morphology,
  fillHoles,
  split,
  objects,
  keep,
  statistics,
  outline,
  merge,
  overlay,
  montage,
  text,
  scaleBar,
  compare,
  despeckle,
  removeBorders,
  evenLight,
  pageFacts,
  straighten,
  rectify,
  expect,
} satisfies { readonly [Name in keyof typeof builtIn]: BlockText<(typeof builtIn)[Name]> }

/** Plain JSON for docs and for the tool definitions an AI model receives. */
export interface BlockDescription {
  readonly name: string
  readonly purpose: string
  /** Kinds of image that the block takes. */
  readonly accepts: readonly ImageKind[]
  /** The kind of image that it gives. `same` is the kind that it received. */
  readonly gives: ImageKind | 'same'
  /** True when the block adds a table. */
  readonly table: boolean
  /** What other tools call it. */
  readonly otherNames: readonly string[]
  /** Standard JSON Schema for the parameters of the step. */
  readonly parameters: {
    readonly type: 'object'
    readonly properties: Readonly<Record<string, OperationJsonObject>>
    readonly required: readonly string[]
    /** Limits on any column of the table, or `false`. */
    readonly additionalProperties: false | OperationJsonObject
    /** Exactly one of these must be set. */
    readonly oneOf?: readonly { readonly required: readonly string[] }[]
    /** At least one of these must be set. */
    readonly anyOf?: readonly { readonly required: readonly string[] }[]
  }
  /** Complete `steps` for a program that uses the block. */
  readonly example: readonly OperationJsonObject[]
}

const image = {
  anyOf: [
    { type: 'string', description: 'The name of an earlier step, or "source".' },
    {
      type: 'object',
      description: 'A program that gives an image. Without "open" it starts from the opened image.',
      properties: { open: { type: 'object' }, steps: { type: 'array' } },
      additionalProperties: false,
    },
  ],
}

const span = {
  type: 'object',
  properties: { min: { type: 'number' }, max: { type: 'number' } },
  minProperties: 1,
  additionalProperties: false,
}

function schemaOf(
  field: Parameter,
  description: string | undefined = field.description,
): OperationJsonObject {
  const text = description ? { description } : {}
  if (field.type === 'array')
    return {
      ...field,
      ...text,
      items:
        field.items === 'image'
          ? image
          : field.items === 'string'
            ? { type: 'string' }
            : schemaOf(field.items),
    }
  if (field.type === 'image') return { ...text, ...image }
  if (field.type === 'images') return { ...text, type: 'object', additionalProperties: image }
  if (field.type === 'span') return { ...text, ...span }
  if (field.type === 'spans')
    return {
      ...text,
      type: 'object',
      properties: Object.fromEntries(field.names.map((name) => [name, span])),
      additionalProperties: false,
    }
  const plain = { ...field, ...text }
  if (field.type === 'color')
    return normalizeOperationJsonObject({
      ...plain,
      type: 'string',
      pattern: '^#[0-9a-fA-F]{6}$',
    })
  return normalizeOperationJsonObject(plain)
}

function describe(name: string, definition: BlockDefinition, text: BlockText): BlockDescription {
  const { parameters, columns, choose, optional = [], accepts, gives, table } = definition
  // Any column will do for a block that takes the columns of a table.
  const some = columns ? undefined : definition.some
  const open = [...(choose ?? []), ...(definition.some ?? []), ...optional]
  const fields = Object.entries(parameters)
  const each = (keys: readonly string[]) => keys.map((key) => ({ required: [key] }))
  return {
    name,
    purpose: text.purpose,
    accepts,
    gives: gives === 'smaller' ? 'same' : gives === 'numbers' ? 'values' : gives,
    table: table === true,
    otherNames: definition.otherNames,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(
        fields.map(([key, field]) => [key, schemaOf(field, text.parameters[key])]),
      ),
      required: fields
        .filter(([key, field]) => !('default' in field) && !open.includes(key))
        .map(([key]) => key),
      additionalProperties: columns ? schemaOf(columns, text.columns) : false,
      ...(choose ? { oneOf: each(choose) } : {}),
      ...(some ? { anyOf: each(some) } : {}),
    },
    example: definition.example,
  }
}

/** Describe every built-in block, then the custom blocks you pass. The result is yours to change. */
export function describeBlocks(blocks: readonly Block[] = []): readonly BlockDescription[] {
  const known: Readonly<Record<string, BlockText>> = texts
  const own = Object.entries<BlockDefinition>(builtIn).flatMap(([name, definition]) => {
    const text = known[name]
    return text ? [describe(name, definition, text)] : []
  })
  if (!Array.isArray(blocks))
    throw invalidInput(
      'describeBlocks takes a list of your own blocks. For one step use describeBlocks().find(({ name }) => name === "blur").',
    )
  const custom = blocks.map((block) =>
    describe(block.name, customDefinition(block), customText(block)),
  )
  // These are the rules that check every step, so hand out a copy.
  return structuredClone([...own, ...custom])
}
