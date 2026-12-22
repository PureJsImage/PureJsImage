import type { OperationJsonValue } from '../operations/descriptor.ts'
import { blocks } from './check.ts'
import { isObject } from './other.ts'

/** Names that people try for a result, with the method that gives it. */
const results: Readonly<Record<string, readonly string[]>> = {
  'file()': [
    ...['save', 'toFile', 'write', 'encode', 'toBuffer', 'toBlob', 'output', 'render'],
    ...['png', 'jpeg', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'npy'],
  ],
  'look()': ['preview', 'show', 'plot', 'display', 'draw', 'debug'],
  'pixels()': ['data', 'raw', 'toRaw', 'getPixels', 'toArray', 'values'],
  'table()': ['rows', 'measure', 'measurements', 'toTable'],
  "results({ table: { format: 'csv' } })": ['toCSV', 'csv', 'exportCSV', 'export'],
  'explain()': ['plan', 'cost'],
  'toJSON()': ['toProgram', 'program', 'serialize'],
}

const written = (value: unknown) =>
  JSON.stringify(value)
    .replace(/"([A-Za-z]\w*)":/gu, '$1: ')
    .replace(/,(?=\w+: )/gu, ', ')
    .replace(/\{(?=\w)/gu, '{ ')
    .replace(/(?<=[\w"\]])\}/gu, ' }')

/** The block that another tool calls `name`, with the values of its example. */
function meant(name: string) {
  for (const [block, { otherNames, example }] of blocks) {
    if (!otherNames.includes(name)) continue
    const values = example.find((step) => Object.hasOwn(step, block))?.[block]
    // The operation has the name that was tried, such as erode.
    const own = isObject(values) && 'operation' in values && isOperation(block, name)
    return { block, values: own ? { ...values, operation: name } : (values ?? {}) }
  }
  return undefined
}
function isOperation(block: string, name: string) {
  const field = blocks.get(block)?.parameters.operation
  return field?.type === 'string' && field.enum?.includes(name)
}

const callOf = (block: string, values: OperationJsonValue) =>
  isObject(values) && Object.keys(values).length ? `${block}(${written(values)})` : `${block}()`

/** What to use when a program names a block that does not exist. */
export function blockMeantBy(name: string): string | undefined {
  const found = meant(name)
  if (found) {
    const { block, values } = found
    return `Use "${block}", such as ${JSON.stringify({ [block]: values })}.`
  }
  const [result] = Object.entries(results).find(
    ([method, names]) => names.includes(name) || method.startsWith(`${name}(`),
  ) ?? ['']
  return result ? `Steps only change or measure the image. Use ${result} on the chain.` : undefined
}

/** Every other name with the call that it stands for. */
export function otherMethods(): ReadonlyMap<string, string> {
  const methods = new Map<string, string>()
  for (const { otherNames } of blocks.values())
    for (const name of otherNames) {
      const found = meant(name)
      if (found && !methods.has(name)) methods.set(name, callOf(found.block, found.values))
    }
  for (const [method, names] of Object.entries(results))
    for (const name of names) if (!methods.has(name)) methods.set(name, method)
  return methods
}
