import { commandArguments, onceEach } from '../cli/arguments.ts'
import { checkNewPicture, writeFiles } from '../cli/files.ts'
import { invalidInput } from '../errors.ts'
import { commandInput } from '../inspect/cli.ts'
import { locate } from '../node-functions.ts'

/** `purejsimage locate PART WHOLE [--sheet NEW.png]` */
export async function locateCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments('locate', args, {
    sheet: { type: 'string' },
  })
  onceEach(tokens)
  const [part, whole, ...more] = positionals
  if (!part || !whole || more.length)
    throw invalidInput('Use purejsimage locate PART WHOLE [--sheet NEW.png].')
  const { sheet: path } = values
  if (path !== undefined) await checkNewPicture('--sheet', path)
  const { sheet, ...found } = await locate(commandInput(part), {
    in: commandInput(whole),
    signal,
    ...(path === undefined ? {} : { sheet: true }),
  })
  if (path !== undefined && sheet) await writeFiles([{ path, data: sheet.bytes }], signal)
  return {
    schemaVersion: 1,
    ...found,
    ...(path === undefined
      ? { reason: `${found.reason} Use --sheet NEW.png to check this by eye.` }
      : { sheet: path }),
  }
}
