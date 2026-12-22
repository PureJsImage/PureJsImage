import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import type { Block, BlockParameter } from '../definitions.ts'

function exampleValue(field: BlockParameter) {
  if (field.default !== undefined) return field.default
  if (field.type === 'boolean') return false
  if (field.type === 'string') return field.enum?.[0] ?? 'text'
  const { minimum, exclusiveMinimum, maximum = Number.MAX_SAFE_INTEGER } = field
  if (field.enum?.[0] !== undefined) return field.enum[0]
  if (minimum !== undefined) return minimum
  if (exclusiveMinimum === undefined) return Math.min(1, maximum)
  const next = Math.floor(exclusiveMinimum) + 1
  return next <= maximum ? next : (exclusiveMinimum + maximum) / 2
}

const known = new WeakMap<Block, BlockDefinition>()
let count = 0

/** A block from `defineBlock`, written like a built-in one. */
export function customDefinition(block: Block): BlockDefinition {
  const found = known.get(block)
  if (found) return found
  // Two blocks can have the same name, and their pixels must never be mixed up.
  const id = ++count
  const { name, parameters } = block
  const values = Object.entries(parameters).map(([key, field]) => [key, exampleValue(field)])
  const definition: BlockDefinition = {
    parameters,
    accepts: everyKind,
    gives: 'numbers',
    otherNames: [],
    example: [{ [name]: Object.fromEntries(values) }],
    load: async () => ({ connect: (await import('./kernel.ts')).customConnect(block, id) }),
  }
  known.set(block, definition)
  return definition
}

export const customText = ({ purpose }: Block): BlockText => ({ purpose, parameters: {} })
