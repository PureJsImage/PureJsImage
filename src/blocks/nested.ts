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

/** Whether a program opens the input of its own run again. */
const mentionsSource = (value: OperationJsonValue): boolean =>
  Array.isArray(value)
    ? value.some((item: OperationJsonValue) => mentionsSource(item))
    : isObject(value) &&
      Object.entries(value).some(
        ([key, item]) =>
          (key === 'open' && isObject(item) && item.file === 'source') || mentionsSource(item),
      )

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
    if (file.resolve === outer.file.resolve) return 'source'
    const [, stem = wanted, number = '1'] = /^(.*?)(\d*)$/u.exec(wanted) ?? []
    let name = wanted
    for (let i = Number(number || 1) + 1; name === 'source' || taken(name, file); i++)
      name = `${stem}${i}`
    inputs.set(name, file)
    return name
  }
  const taken = (name: string, { resolve }: FileInput) =>
    inputs.has(name) && inputs.get(name)?.resolve !== resolve
  // In the inner program, `source` is the file of the inner chain.
  const own = id === 'with' || id === 'measure' ? 'input2' : id
  const names = new Map(Array.from(inner.inputs ?? [], ([name, file]) => [name, add(name, file)]))
  if (mentionsSource(inner.steps)) names.set('source', add(own, inner.file))
  const steps = renamed(inner.steps, names)
  // An inner program takes over what it does not name, so it cannot take a field back.
  const same =
    inner.file.resolve === outer.file.resolve &&
    Object.keys(outer.open).every((key) => Object.hasOwn(inner.open, key)) &&
    Object.keys(isObject(outer.open.at) ? outer.open.at : {}).every(
      (axis) => isObject(inner.open.at) && Object.hasOwn(inner.open.at, axis),
    )
  const changed = Object.entries(inner.open).filter(([key, item]) => !equal(outer.open[key], item))
  const open = same ? Object.fromEntries(changed) : { ...inner.open, file: add(own, inner.file) }
  return { value: { ...(Object.keys(open).length ? { open } : {}), steps }, inputs }
}
