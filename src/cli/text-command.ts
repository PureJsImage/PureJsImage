import { once } from 'node:events'
import { type FileHandle, open, stat } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { invalidInput } from '../errors.ts'
import { escaped } from '../escaped.ts'
import { isHttpInput } from '../inspect/flags.ts'
import { writeNewFiles } from '../inspect/output.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { textFiles } from '../pdf-pages/text-files.ts'
import { nodeHost } from './node-host.ts'
import { printText, textOptions } from './text.ts'

export async function textCommand(args: string[], signal: AbortSignal) {
  const settings = await textOptions(nodeHost, args, signal)
  const { paths, output, json, options } = settings
  const [first = ''] = paths
  const single =
    paths.length === 1 &&
    (isHttpInput(first) || !(await stat(first).catch(() => undefined))?.isDirectory())
  const note = (line: string) => process.stderr.write(`${escaped(JSON.stringify(line))}\n`)
  let handle: FileHandle | undefined
  if (output) {
    if ((await nodeHost.present(output)) !== 'nothing')
      throw invalidInput('The output exists already. Choose a new file.')
    handle = await open(output, 'wx')
  }
  try {
    const stream = !single || (options.pages !== undefined && !settings.one)
    let saved = '',
      tables = '',
      started = stream
    const emit = async (text: string) => {
      if (handle) await handle.writeFile(`${text}\n`)
      else if (!started && !saved) saved = text
      else {
        started = true
        const chunk = saved ? `${saved}\n${text}\n` : `${text}\n`
        saved = ''
        if (!process.stdout.write(chunk)) await once(process.stdout, 'drain', { signal })
      }
    }
    const result = await printText(
      textFiles(paths, options, output),
      settings,
      {
        short: single,
        jobs: options.words ? Math.min(4, availableParallelism()) : 1,
        hint(pdf, page, result) {
          if (
            paths.length !== 1 ||
            first.length > 160 ||
            (json && !output) ||
            tables ||
            result.lines.length < 2
          )
            return
          const suffix = single && (settings.one || pdf.pages.length === 1) ? ` --page ${page}` : ''
          tables =
            'For table values with their rows and headings, use npx purejsimage tables ' +
            quoted(first) +
            suffix
        },
      },
      nodeHost.scanHint,
      emit,
      note,
      (files) => writeNewFiles(files, signal),
    )
    if (tables) note(tables)
    if (result.failures) process.exitCode = 2
    return output ? `${result.pages} pages written. ${result.failures} errors.` : saved
  } finally {
    await handle?.close()
  }
}
