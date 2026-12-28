import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { invalidInput } from '../errors.ts'
import { commandInput, isHttpInput, limitsFrom } from '../inspect/cli.ts'
import { inspect } from '../inspect/node.ts'
import { checkDirectory, fileInfo, missing } from '../inspect/node-input.ts'
import { replaceManaged, writeNewFile, writeNewFiles } from '../inspect/output.ts'
import { inspectionInput } from '../inspect/source.ts'
import { nodeInput } from '../view/node.ts'
import { replaced } from './arguments.ts'
import { checkName } from './endings.ts'
import type { CommandHost } from './host.ts'
import { inputConflict } from './picture.ts'

async function identity(path: string) {
  try {
    const { dev, ino } = await stat(resolve(path), { bigint: true })
    return `${dev}:${ino}`
  } catch (error) {
    if (!missing(error)) throw error
  }
}

/** The fonts of the computer stand in for those that a PDF omits, after the folder of the caller. */
async function fontsFor(choice?: string) {
  if (choice === 'none') return {}
  if (choice !== undefined && !(await stat(choice).catch(() => undefined))?.isDirectory())
    throw invalidInput('Give --fonts a folder with font files, or "none".')
  const { systemFonts } = await import('../pdf-pages/system-fonts.ts')
  return { fonts: systemFonts(choice) }
}

/** The command line: files of the disk and URLs. */
export const nodeHost: CommandHost<string | URL> = {
  program: 'npx purejsimage',
  nameOf(path) {
    if (!isHttpInput(path)) return basename(path)
    const { pathname, hostname } = new URL(path)
    return decodeURIComponent(basename(pathname)) || hostname
  },
  open: async (path) => commandInput(path),
  limits: limitsFrom,
  isPdf: (file) => /\.pdf$/iu.test(typeof file === 'string' ? file : file.pathname),
  inspect,
  fonts: fontsFor,
  scanHint: 'Use --words tesseract to read a scan.',
  async words(choice, hidden) {
    const again = replaced(choice !== undefined, hidden)
    if (choice === undefined) return {}
    const { wordReader } = await import('./tesseract.ts')
    return { words: await wordReader(choice), ...again }
  },
  async pages(input, { limits, signal }, fonts, reading) {
    const { openPdfPages } = await import('../pdf-pages/node.ts')
    const file =
      input instanceof URL
        ? (await inspectionInput(input, { ...(signal && { signal }) })).input
        : input
    return openPdfPages(file, {
      ...(limits && { limits }),
      ...(signal && { signal }),
      ...(await fontsFor(fonts)),
      ...reading,
    })
  },
  viewed: nodeInput,
  convert: async (input, recipe, options) =>
    (await import('../convert/node.ts')).convert(input, recipe, options),
  explainConvert: async (input, recipe, options) =>
    (await import('../convert/node.ts')).explainConvert(input, recipe, options),
  async convertTo(output, input, recipe, options) {
    const { convert, folderSink } = await import('../convert/node.ts')
    // OME-Zarr is a folder of files, unless the name asks for one ZIP file.
    if (recipe.format === 'ome-zarr' && !/\.(?:zip|ozx)$/iu.test(output))
      return convert(input, recipe, { ...options, sink: folderSink(output) })
    const { FileSink } = await import('../node-sink.ts')
    return writeNewFile(
      output,
      async (path) => {
        const facts = await convert(input, recipe, { ...options, sink: new FileSink(path) })
        // With --accept, only the encoder knows which format won.
        if (recipe.accept) checkName(output, facts.mimeType.slice('image/'.length))
        return facts
      },
      options.signal,
    )
  },
  async protect(outputs, inputs) {
    const existing = new Map<string, string>()
    for (const path of outputs) {
      const id = await identity(path)
      if (id) existing.set(id, path)
    }
    if (!existing.size) return this
    for (const input of inputs) {
      if (!input || isHttpInput(input)) continue
      const path = existing.get((await identity(input)) ?? '')
      if (path) throw inputConflict(path)
    }
    // A reader can treat a missing companion as optional. Keep the conflict until the write.
    let conflict: string | undefined
    return {
      ...this,
      viewed: (file) =>
        nodeInput(file, (id) => {
          conflict ??= existing.get(id)
        }),
      present: (path, data) => {
        if (conflict) throw inputConflict(conflict)
        return this.present(path, data)
      },
    }
  },
  async present(path, data) {
    const known = await fileInfo(resolve(path))
    if (!known) return 'nothing'
    if (data && (!known.isFile() || known.nlink !== 1n))
      throw invalidInput(
        `"${path}" is a link, folder or special file. Choose another --output name.`,
      )
    const equal = data && known.isFile() && known.size === BigInt(data.length)
    if (equal && Buffer.compare(await readFile(resolve(path)), data) === 0) return 'same'
    if (data) await checkDirectory(dirname(resolve(path)))
    return 'other'
  },
  write: (path, data, replace, signal) =>
    replace ? replaceManaged(resolve(path), data, signal) : writeNewFiles([{ path, data }], signal),
}
