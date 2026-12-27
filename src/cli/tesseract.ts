// Only the command line imports this module. It starts a program that the person has installed.
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { ImageError, invalidInput } from '../errors.ts'
import type { Gray } from '../pdf-pages/marks.ts'
import type { PageToRead, ReadWord, ReadWords } from '../pdf-pages/page-reader.ts'

const name = 'tesseract'
const mostOutput = 64 * 2 ** 20
/** The slowest page of our tests took a tenth of this. */
const mostSeconds = 120

/**
 * The program in the folders of PATH. The current folder never counts, because a file with this
 * name can lie beside a document.
 */
async function pathOf(): Promise<string> {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue
    const path = join(folder, file)
    const usable = await stat(path).then(
      (info) => info.isFile() && access(path, constants.X_OK).then(() => true),
      () => false,
    )
    if (usable) return path
  }
  throw new ImageError(
    'UNSUPPORTED_OPERATION',
    '--words tesseract starts the program tesseract, and it is not installed here. Install Tesseract, or cite a part of the picture with --region.',
  )
}

/** Run the program without a shell. It gets the picture on its input and writes no file. */
function run(path: string, args: readonly string[], input?: Uint8Array, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(path, args, {
      env: { ...process.env, OMP_THREAD_LIMIT: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      killSignal: 'SIGKILL',
      timeout: 1000 * mostSeconds,
      ...(signal && { signal }),
    })
    const output: Buffer[] = []
    let size = 0
    let problem = ''
    child.stdout.on('data', (part: Buffer) => {
      size += part.length
      if (size > mostOutput) child.kill('SIGKILL')
      else output.push(part)
    })
    child.stderr.on('data', (part: Buffer) => {
      problem = (problem + part.toString('utf8')).slice(-1000)
    })
    child.once('error', reject)
    child.once('close', (code, stopped) => {
      if (code === 0) return resolve(Buffer.concat(output).toString('utf8'))
      if (stopped)
        return reject(
          new ImageError(
            'WORDS_FAILED',
            `The program tesseract was stopped. It gets ${mostSeconds} seconds for a page and may write ${mostOutput / 2 ** 20} MiB.`,
          ),
        )
      const said = problem.replace(/[\p{Cc}\s]+/gu, ' ').trim()
      reject(new ImageError('WORDS_FAILED', `The program tesseract stopped with an error. ${said}`))
    })
    // The program can end before it has read everything.
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** The rows of its table that are words. Other rows are blocks and lines. */
export function wordsOfTable(table: string): readonly ReadWord[] {
  return table.split('\n').flatMap((row) => {
    const [level, , , , , , x, y, width, height, confidence, ...text] = row.split('\t')
    return level === '5'
      ? [
          {
            text: text.join('\t'),
            x: Number(x),
            y: Number(y),
            width: Number(width),
            height: Number(height),
            confidence: Number(confidence) / 100,
          },
        ]
      : []
  })
}

/** Letters that the program is sure about, minus the others. */
const certain = (words: readonly ReadWord[]) =>
  words.reduce((sum, { text, confidence = 0 }) => sum + text.trim().length * (confidence - 0.5), 0)

/** The function for `--words`. */
export async function wordReader(choice: string): Promise<ReadWords> {
  const known = /^tesseract(?::([a-z_]+(?:\+[a-z_]+)*))?$/iu.exec(choice)
  if (!known)
    throw invalidInput(
      '--words takes the name of a program that is known here. Use --words tesseract, or --words tesseract:deu+eng for other languages.',
    )
  const [, languages = 'eng'] = known
  const path = await pathOf()
  const [version = name] = (await run(path, ['--version'])).split('\n')
  return async ({ bytes, dpi, signal }: PageToRead) => {
    // Mode 1 finds out whether the page stands sideways or upside down. It works without the data for that.
    const size = `${Math.round(dpi)}`
    const args = (mode: string) => [
      'stdin',
      'stdout',
      '-l',
      languages,
      '--dpi',
      size,
      '--psm',
      mode,
      'tsv',
    ]
    let words = [...wordsOfTable(await run(path, args('1'), bytes, signal))]
    const by = version.trim()
    const { originals } = await import('../pdf-pages/picture-words.ts')
    const gray = originals.get(bytes)
    if (gray) {
      const { captions, cut } = await import('./caption.ts')
      const { grayPng } = await import('../pdf-pages/gray-png.ts')
      const read = async (part: Gray) =>
        wordsOfTable(await run(path, args('6'), await grayPng(part), signal))
      const doubled: ReadWord[] = []
      for (const strip of captions(gray)) {
        const { from, to } = strip
        const part = cut(gray, strip)
        const extra = await read(part)
        const good = extra.filter((w) => w.text.trim() && (w.confidence ?? 0) >= 0.85)
        // A pattern gives many poor words.
        const before = words.filter((w) => w.y + w.height / 2 >= from && w.y + w.height / 2 < to)
        const keep =
          good.length >= 2 && good.length >= 0.6 * extra.length && certain(before) < certain(extra)
        // A doubled strip can still check a number even when the whole line scored lower.
        if (keep) words = words.filter((w) => !before.includes(w))
        else if (part.scale === 1 || extra.length > 100) continue
        const target = keep ? words : doubled
        for (const { x, y, width, height, ...word } of extra)
          target.push({
            ...word,
            x: x / part.scale,
            y: from + y / part.scale,
            width: width / part.scale,
            height: height / part.scale,
          })
      }
      // Skip dense pages. The captions in our sample had at most seven words with digits.
      if (words.length <= 100) {
        const numbers = words.filter((w) => /\d/u.test(w.text))
        if (numbers.length && numbers.length <= 12) {
          const { checkReadings } = await import('./second-look.ts')
          await checkReadings(gray, numbers, doubled, read)
        }
      }
    }
    return { by, words }
  }
}
