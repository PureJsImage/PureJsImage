import { answerOr } from '../../blocks/cli/program.ts'
import { run } from '../../blocks/node.ts'
import { invalidInput } from '../../errors.ts'
import { commandInput } from '../../inspect/flags.ts'
import type { Program } from '../../programs/types.ts'

/** As for a program file, run checks every step and the opening before reading the image. */
function program(text: string): Program {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw invalidInput('Pass a program as JSON or the path to a program file.')
  }
  if (isProgram(value)) return value
  throw invalidInput('Use a version 1 program with a list of steps.')
}

const isProgram = (value: unknown): value is Program =>
  typeof value === 'object' &&
  value !== null &&
  'version' in value &&
  value.version === 1 &&
  'steps' in value &&
  Array.isArray(value.steps)

export async function inlineTable(args: string[], signal: AbortSignal) {
  const [text, file, ...more] = args
  if (!text || !file || more.length || file.startsWith('-'))
    throw invalidInput(
      'Use run JSON FILE for a table. Save the program to a file to use more options.',
    )
  try {
    const table = await run(commandInput(file), program(text), { signal }).table()
    const { rowCount, report, exact, columns } = table
    return {
      schemaVersion: 1,
      report,
      exact,
      rowCount,
      columns: columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
      rows: Array.from({ length: Math.min(rowCount, 10) }, (_, i) => table.printedRow(i)),
      ...(rowCount > 10
        ? {
            more: 'These are the first 10 rows. Save the program to a file and use --out table=NEW.csv for all.',
          }
        : {}),
      program: table.program,
    }
  } catch (error) {
    return answerOr(error)
  }
}
