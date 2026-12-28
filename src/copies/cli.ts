import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { commandArguments, onceEach } from '../cli/arguments.ts'
import { checkNewFile, writeFiles } from '../cli/files.ts'
import { invalidInput } from '../errors.ts'
import { indexArgument } from '../inspect/cli.ts'
import { findCopies } from './node.ts'

/** A path that does not exist gets the message of the search. */
const isFolder = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => true,
  )

export async function copiesCommand(args: string[], signal: AbortSignal) {
  const { values, positionals, tokens } = commandArguments('copies', args, {
    index: { type: 'string' },
    sheet: { type: 'string' },
    of: { type: 'string' },
    'max-checks': { type: 'string' },
    'max-entries': { type: 'string' },
  })
  onceEach(tokens, [])
  const [first, ...more] = positionals
  const { index, sheet: path, of, 'max-checks': checks, 'max-entries': entries } = values
  if (!first)
    throw invalidInput(
      'Use purejsimage copies FOLDER [--of PICTURE] [--index FILE] [--sheet NEW.png]. Several files can take the place of FOLDER.',
    )
  if (checks !== undefined && of === undefined)
    throw invalidInput('Use --max-checks together with --of PICTURE.')
  if (path !== undefined) {
    if (!/\.png$/i.test(path) || (index && resolve(index) === resolve(path)))
      throw invalidInput('Choose a separate .png file for the contact sheet.')
    await checkNewFile(path)
  }
  const folder = await isFolder(first)
  for (const path of more)
    if (folder || (await isFolder(path)))
      throw invalidInput(
        `Pass one folder, or only files. ${JSON.stringify(folder ? first : path)} is not a file.`,
      )
  const files = folder ? first : positionals
  // Nobody can tell a long run from a hanging one. The report itself stays alone on stdout.
  // Each line costs an agent tokens, so only a terminal gets one every second.
  const pause = process.stderr.isTTY ? 1_000 : 10_000
  const start = performance.now()
  let told = start,
    waiting = false
  let reading: number | undefined, searching: number | undefined
  const report = await findCopies(files, {
    signal,
    onProgress({ phase, completed, total, entries, page, file, waiting: busy }) {
      const now = performance.now()
      if (phase === 'read') reading ??= now
      if (phase === 'search') searching ??= now
      const firstWait = busy && !waiting
      if (now - told < pause && !firstWait) return
      told = now
      if (busy) {
        waiting = true
        console.error(
          `copies: Waiting for another search to finish writing ${JSON.stringify(file)}.`,
        )
        return
      }
      const detail =
        entries === undefined
          ? ''
          : ` ${JSON.stringify(file)}, ${entries} pictures read${page ? `, page ${page}` : ''}.`
      console.error(
        total
          ? `copies: ${phase} ${completed} of ${total}.${detail}`
          : 'copies: Preparing the search.',
      )
    },
    ...(index !== undefined ? { index } : {}),
    ...(of !== undefined ? { of } : {}),
    sheet: path !== undefined,
    ...(checks !== undefined ? { maxChecks: indexArgument(checks, '--max-checks') } : {}),
    ...(entries !== undefined
      ? { maxEntriesPerFile: indexArgument(entries, '--max-entries') }
      : {}),
  })
  // Exclude the time spent building the index. The next question
  // still has to read its picture, rank the candidates and check them.
  if (index && of && !waiting && reading !== undefined && searching !== undefined) {
    const build = searching - reading
    const question = reading - start + performance.now() - searching
    if (build > 3000 && question < build / 2) {
      report.notes.push(
        `With this index and unchanged files, allow about ${Math.ceil(question / 1000)} s for a similar question. More checks can take longer.`,
      )
    }
  }
  const { sheet, ...facts } = report
  if (path === undefined) {
    const shown =
      of === undefined
        ? report.groups.length && 'the groups'
        : report.places.length && 'each place next to the picture'
    return shown
      ? { ...facts, notes: [...facts.notes, `Use --sheet NEW.png to see ${shown}.`] }
      : facts
  }
  if (!sheet)
    return {
      ...facts,
      notes: [
        ...facts.notes,
        `There is no ${of === undefined ? 'group' : 'place'} to show, so no sheet was written.`,
      ],
    }
  await writeFiles([{ path, data: sheet.bytes }], signal)
  return { ...facts, sheet: path }
}
