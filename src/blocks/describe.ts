import type { ImageKind } from '../engine/types.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import type { BlockDefinition, Parameter } from './block.ts'
import { blocks as builtIn } from './check.ts'
import { customDefinition } from './custom/block.ts'
import type { Block } from './definitions.ts'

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

function schemaOf(field: Parameter): OperationJsonObject {
  const text = field.description ? { description: field.description } : {}
  if (field.type === 'image') return { ...text, ...image }
  if (field.type === 'images') return { ...text, type: 'object', additionalProperties: image }
  if (field.type === 'span')
    return {
      ...text,
      type: 'object',
      properties: { min: { type: 'number' }, max: { type: 'number' } },
      minProperties: 1,
      additionalProperties: false,
    }
  if (field.type === 'color')
    return normalizeOperationJsonObject({
      ...field,
      type: 'string',
      pattern: '^#[0-9a-fA-F]{6}$',
    })
  return normalizeOperationJsonObject(field)
}

function describe(name: string, definition: BlockDefinition): BlockDescription {
  const { purpose, parameters, columns, choose, optional = [], accepts, gives, table } = definition
  // Any column will do for a block that takes the columns of a table.
  const some = columns ? undefined : definition.some
  const open = [...(choose ?? []), ...(definition.some ?? []), ...optional]
  const fields = Object.entries(parameters)
  const each = (keys: readonly string[]) => keys.map((key) => ({ required: [key] }))
  return {
    name,
    purpose,
    accepts,
    gives: gives === 'smaller' ? 'same' : gives === 'numbers' ? 'values' : gives,
    table: table === true,
    otherNames: definition.otherNames,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(fields.map(([key, field]) => [key, schemaOf(field)])),
      required: fields
        .filter(([key, field]) => !('default' in field) && !open.includes(key))
        .map(([key]) => key),
      additionalProperties: columns ? schemaOf(columns) : false,
      ...(choose ? { oneOf: each(choose) } : {}),
      ...(some ? { anyOf: each(some) } : {}),
    },
    example: definition.example,
  }
}

/** Describe every built-in block, then the custom blocks you pass. The result is yours to change. */
export function describeBlocks(blocks: readonly Block[] = []): readonly BlockDescription[] {
  const custom = blocks.map((block) => [block.name, customDefinition(block)] as const)
  // These are the rules that check every step, so hand out a copy.
  return structuredClone([...builtIn, ...custom].map((item) => describe(...item)))
}
