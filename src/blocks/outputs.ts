import { invalidInput } from '../errors.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import type { Output, OutputOptions, Outputs, TableOutput } from '../programs/types.ts'
import type { ProgramStep } from './check.ts'
import { checkKeys } from './definitions.ts'

/** The type makes sure that no option is forgotten here. */
const known: Readonly<Record<keyof OutputOptions, true>> = {
  range: true,
  palette: true,
  background: true,
  format: true,
  accept: true,
  quality: true,
  lossless: true,
  maxBytes: true,
  maxBase64Bytes: true,
}
export const outputKeys = Object.keys(known)

export const isTableOutput = (output: Output): output is TableOutput =>
  output.format === 'csv' || output.format === 'json'

/** Names of the options of a file. Their values are checked where the file is written. */
export function checkFileOptions(options: object, others: readonly string[] = []) {
  if ('width' in options || 'height' in options || 'fit' in options)
    throw invalidInput('A file has the size of the last step. Add resize({ width: 800 }) before.')
  const format = 'format' in options ? options.format : undefined
  if (format === 'csv' || format === 'json')
    throw invalidInput(`Use results({ table: { format: '${format}' } }) for a table.`)
  checkKeys(options, [...outputKeys, ...others], 'option')
}

/** The steps up to the one that an output takes. */
export function stepsFor(steps: readonly ProgramStep[], { from }: Output, name: string) {
  if (from === undefined) return steps
  const at = steps.findIndex((step) => step.name === from)
  if (at >= 0) return steps.slice(0, at + 1)
  const names = steps.flatMap((step) => (step.name ? [`"${step.name}"`] : []))
  throw invalidInput(
    `Output "${name}" takes "${String(from)}", and no step has that name. ${names.length ? `Named steps: ${names.join(', ')}.` : 'Name a step with "name", or with as().'}`,
  )
}

const measures = (steps: readonly ProgramStep[]) => steps.some(({ definition }) => definition.table)

function isOutputs(value: OperationJsonObject): value is OperationJsonObject & Outputs {
  return Object.values(value).every((item) => typeof item === 'object' && item !== null)
}

/** Check the outputs of a program from their text alone, and give back a copy. */
export function checkOutputs(value: unknown, steps: readonly ProgramStep[]): Outputs {
  const example =
    'Set "outputs" to an object of named outputs, such as { "picture": { "format": "webp" } }.'
  if (Array.isArray(value)) throw invalidInput(example)
  const outputs = normalizeOperationJsonObject(value)
  if (!isOutputs(outputs)) throw invalidInput(example)
  if (!Object.keys(outputs).length) throw invalidInput('Name at least one output.')
  for (const [name, output] of Object.entries(outputs)) {
    const used = stepsFor(steps, output, name)
    if (!isTableOutput(output)) {
      checkFileOptions(output, ['from'])
      continue
    }
    checkKeys(output, ['from', 'format'], 'option')
    if (!measures(used))
      throw invalidInput(
        `Output "${name}" needs a table. Add objects or statistics, or choose an image format.`,
      )
  }
  return outputs
}
