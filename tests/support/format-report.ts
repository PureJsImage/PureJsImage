import { analysisOperations } from './analysis-operations.ts'
import { axis, checkInput, checkOperation, type Operation } from './check-operation.ts'
import type { FormatSample, OpenedSample } from './every-format.ts'

// Only this exact failure may appear, and only in the cells pinned in the table.
// A changed reason, an unexpected pass or a new failure all break the test.
const expectedErrors = new Map([['Missing EBSP pattern 1', 'gap']])

async function cell(operation: Operation, input: OpenedSample) {
  const result = await checkOperation(operation, input, 1024 * 1024, (error) => {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
    return cause instanceof Error ? expectedErrors.get(cause.message) : undefined
  })
  if (result.refusal) return result.refusal
  return result.defects?.length ? result.defects.join('+') : 'ok'
}

export const header = [
  'format',
  ...analysisOperations.map((op) => op.name),
  'display',
  'fixed',
  'type',
  'components(units)',
  'levels',
]

export async function reportRow(sample: FormatSample) {
  const input = await sample.open()
  try {
    await checkInput(sample, input)
    const { dataset, displayAxes, fixedIndices } = input
    const { components, sampleType, levels } = dataset.descriptor
    const describe = (id: string) => {
      const a = axis(dataset, id)
      return `${id}[${a.length}]${a.unit ?? ''}`
    }
    const statuses = []
    for (const op of analysisOperations) {
      try {
        statuses.push(await cell(op, input))
      } catch (error) {
        throw Error(`${sample.id} ${op.name}`, { cause: error })
      }
    }
    return [
      sample.id.slice('purejsimage/'.length),
      ...statuses,
      displayAxes?.map(describe).join(',') ?? '-',
      fixedIndices.map((i) => `${describe(i.axisId)}=${i.index}`).join(',') || '-',
      sampleType,
      components.map((c) => c.id + (c.unit ? `(${c.unit})` : '')).join(','),
      levels.map((l) => l.level).join(','),
    ]
  } finally {
    await input.close()
  }
}
