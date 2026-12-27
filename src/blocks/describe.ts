import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import type { BlockDefinition, BlockText, Parameter } from './block.ts'
import { builtIn, texts } from './catalog.ts'
import { customDefinition, customText } from './custom/block.ts'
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
