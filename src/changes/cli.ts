import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { escaped } from '../cli/escaped.ts'
import { checkNewPicture, writeFiles } from '../cli/files.ts'
import { nodeHost } from '../cli/node-host.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { nodeFormats } from '../inspect/node-formats.ts'
import { fileInfo } from '../inspect/node-input.ts'
import type { Source } from '../sheet/read.ts'
import { answerOf, described } from './answer.ts'
import { findChanges } from './node.ts'
import type { ChangeReport } from './types.ts'
import { verdictFor } from './verdict.ts'

interface Flags {
  readonly sheet?: string | undefined
  readonly pictures?: string | undefined
  readonly all?: boolean | undefined
  /** The values of `--words` and `--hidden-words`. */
  readonly words?: string | undefined
  readonly hiddenWords?: string | undefined
}

/** A folder for new files. An existing one must be empty, so that nothing old is taken for new. */
async function checkFolder(path: string) {
  const info = await fileInfo(path)
  if (info && (!info.isDirectory() || (await readdir(path)).length))
    throw invalidInput(`"${path}" exists already. Choose a new or an empty folder for --pictures.`)
}

const hintFor = (report: ChangeReport, sheet: boolean) => {
  const shown = Object.keys(report.counts).some(
    (name) => !['same', 'moved', 'failed'].includes(name),
  )
  return shown && !sheet ? ['Use --sheet NEW.png to see before and after next to each other.'] : []
}

/** `purejsimage compare OLD NEW` for two folders or two PDF files. */
export async function versionsCommand(
  old: string,
  next: string,
  { sheet, pictures, all = false, words, hiddenWords }: Flags,
  signal: AbortSignal,
) {
  if (sheet !== undefined) await checkNewPicture('--sheet', sheet)
  if (pictures !== undefined) await checkFolder(pictures)
  const reading = await nodeHost.words(words, hiddenWords)
  if (reading.words && (await fileInfo(old))?.isDirectory())
    throw invalidInput('Use --words with two PDF files. It reads the words of their scans.')
  // The report stays alone on stdout. Only a terminal gets a line every second.
  const pause = process.stderr.isTTY ? 1_000 : 10_000
  let told = performance.now()
  const report = await findChanges(old, next, {
    ...reading,
    signal,
    sheet: sheet !== undefined,
    pictures: pictures !== undefined,
    onProgress({ completed, total, file }) {
      const now = performance.now()
      if (now - told < pause) return
      told = now
      console.error(`compare: ${completed} of ${total} pictures. ${JSON.stringify(file)}`)
    },
  })
  const said = report.notes.map((note) =>
    note.replace('Set "words" to compare', 'Use --words tesseract to compare'),
  )
  const notes = [...said, ...hintFor(report, sheet !== undefined)]
  if (report.kind === 'documents' && report.words.length)
    notes.push(
      'A box is x, y, width, height on its page. Prove a change with purejsimage cite FILE --page N --region X,Y,W,H for each file.',
    )
  const more: Record<string, string> = {}
  if (pictures !== undefined) {
    const parts = report.parts ?? []
    if (parts.length) {
      await mkdir(pictures, { recursive: true })
      await writeFiles(
        parts.map(({ name, bytes }) => ({ path: join(pictures, name), data: bytes })),
        signal,
      )
      more.pictures = pictures
      notes.push(
        `${pictures} has ${parts.length} files. Names end in -old.png or -new.png, such as ${parts[0]?.name}.`,
      )
    } else notes.push('No picture changed, so --pictures wrote no files.')
  }
  if (sheet !== undefined) {
    if (report.sheet) {
      await writeFiles([{ path: sheet, data: report.sheet.bytes }], signal)
      more.sheet = sheet
    } else notes.push('Nothing changed, so no sheet was written.')
  }
  return escaped(answerOf({ ...report, notes }, { all, more }))
}

/** The first words of the answer for two pictures. The numbers behind them can still be right. */
export async function pairVerdict(old: () => Promise<Source>, next: () => Promise<Source>) {
  try {
    return await verdictWords(await old(), await next())
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    return { verdict: 'unclear', reason: error.message, resized: false }
  }
}

async function verdictWords(old: Source, next: Source) {
  const {
    verdict,
    reason,
    changes = [],
    sizes,
    ...found
  } = await verdictFor(old, next, nodeFormats)
  const about = described({ verdict, ...found })
  return {
    resized: sizes[0]?.join() !== sizes[1]?.join(),
    verdict,
    ...(about && { about }),
    ...(reason && { reason }),
    ...(changes.length
      ? { changed: changes.slice(0, 20).map(({ old, new: next }) => ({ old, new: next })) }
      : {}),
  }
}
