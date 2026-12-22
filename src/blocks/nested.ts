import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { FileInput, Inputs } from './sources.ts'

/** A chain as a value: what it opens, its saved steps, and the files that these name. */
export interface ChainValue {
  readonly file: FileInput
  /** The saved part of what it opens. Only JSON. */
  readonly open: OperationJsonObject
  readonly steps: readonly OperationJsonObject[]
  readonly inputs?: Inputs
}

const isObject = (value: OperationJsonValue | undefined): value is OperationJsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const equal = (a: OperationJsonValue | undefined, b: OperationJsonValue) =>
  JSON.stringify(a) === JSON.stringify(b)

/** Give files other names, wherever a program opens them. */
function renamed(
  value: OperationJsonValue,
  names: ReadonlyMap<string, string>,
): OperationJsonValue {
  if (Array.isArray(value)) return value.map((item: OperationJsonValue) => renamed(item, names))
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key !== 'open' || !isObject(item) || typeof item.file !== 'string')
        return [key, renamed(item, names)]
      return [key, { ...item, file: names.get(item.file) ?? item.file }]
    }),
  )
}

/**
 * Write a chain as the second image of a step of another chain. `id` is the parameter, or the name
 * in a formula, and names the file when the two chains read different ones. The result is the JSON
 * value, and all files that the outer program needs.
 */
export function nestedProgram(
  outer: ChainValue,
  id: string,
  inner: ChainValue,
): { readonly value: OperationJsonObject; readonly inputs: Inputs } {
  const inputs = new Map(outer.inputs)
  const add = (wanted: string, file: FileInput) => {
    let name = wanted
    for (let i = 2; inputs.has(name) && inputs.get(name)?.resolve !== file.resolve; i++)
      name = `${wanted}${i}`
    inputs.set(name, file)
    return name
  }
  const names = new Map(Array.from(inner.inputs ?? [], ([name, file]) => [name, add(name, file)]))
  const steps = renamed(inner.steps, names)
  // An inner program takes over what it does not name, so it cannot take a field back.
  const same =
    inner.file.resolve === outer.file.resolve &&
    Object.keys(outer.open).every((key) => Object.hasOwn(inner.open, key)) &&
    Object.keys(isObject(outer.open.at) ? outer.open.at : {}).every(
      (axis) => isObject(inner.open.at) && Object.hasOwn(inner.open.at, axis),
    )
  const changed = Object.entries(inner.open).filter(([key, item]) => !equal(outer.open[key], item))
  const open = same
    ? Object.fromEntries(changed)
    : { ...inner.open, file: add(id === 'with' || id === 'measure' ? 'other' : id, inner.file) }
  return { value: { ...(Object.keys(open).length ? { open } : {}), steps }, inputs }
}
