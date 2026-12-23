import { extname } from 'node:path'
import { commandArguments, onceEach } from '../../cli/arguments.ts'
import { checkNewFile, writeFiles } from '../../cli/files.ts'
import { invalidInput } from '../../errors.ts'
import { commandInput, indexArgument, regionArgument } from '../../inspect/cli.ts'
import { run } from '../node.ts'
import { answerOr, lists, openingFlags, programOf } from './program.ts'

const options = {
  ...openingFlags,
  step: { type: 'string' },
  region: { type: 'string' },
  'panel-size': { type: 'string' },
} as const

/** `purejsimage look PROGRAM.json FILE NEW.png`: what each step made, in one picture. */
export async function lookCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments('look', args, options)
  onceEach(tokens, lists)
  const [path, file, output, ...more] = positionals
  if (!path || !file || !output || more.length)
    throw invalidInput('Use purejsimage look PROGRAM.json FILE NEW.png.')
  if (extname(output).toLowerCase() !== '.png')
    throw invalidInput(`The picture is a PNG. End the name "${output}" in .png.`)
  const { step, region, 'panel-size': size, ...rest } = values
  const job = await programOf(path, rest, signal)
  await checkNewFile(output)
  try {
    const look = {
      ...(step === undefined ? {} : { step: /^\d+$/u.test(step) ? Number(step) : step }),
      ...(region === undefined ? {} : { region: regionArgument(region) }),
      ...(size === undefined ? {} : { panelSize: indexArgument(size, '--panel-size') }),
    }
    const { bytes, report, program, exact, width, height, panels } = await run(
      commandInput(file),
      job.program,
      job.options,
    ).look(look)
    await writeFiles([{ path: output, data: bytes }], signal)
    return { schemaVersion: 1, report, exact, output, width, height, panels, program }
  } catch (error) {
    return answerOr(error)
  }
}
