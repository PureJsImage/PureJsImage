// Find a value in a scanned PDF. Tesseract reads the words.
//   node tesseract.ts scan.pdf 23.4
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { cite, type PageToRead } from 'purejsimage/cite'

const run = promisify(execFile)

/** Tesseract gets the picture on its input. Its table has one row for each word. */
export async function tesseract({ bytes, dpi, signal }: PageToRead) {
  const { stdout: version } = await run('tesseract', ['--version'])
  // Mode 1 also finds out whether the page stands sideways or upside down.
  const args = ['stdin', 'stdout', '--dpi', `${Math.round(dpi)}`, '--psm', '1', 'tsv']
  const reading = run('tesseract', args, { signal, maxBuffer: 2 ** 26 })
  // A program that stops early closes its input. The line below reports why.
  reading.child.stdin?.on('error', () => {}).end(bytes)
  const rows = (await reading).stdout.split('\n').map((row) => row.split('\t'))
  const words = rows.flatMap(([level, , , , , , x, y, width, height, confidence, text = '']) =>
    level === '5'
      ? [
          {
            text,
            x: Number(x),
            y: Number(y),
            width: Number(width),
            height: Number(height),
            confidence: Number(confidence) / 100,
          },
        ]
      : [],
  )
  return { by: version.split('\n', 1)[0] ?? 'tesseract', words }
}

const [file, find] = process.argv.slice(2)
if (import.meta.main && file && find) {
  const { found, reason, citations, picture } = await cite(file, { find, words: tesseract })
  console.log(found, reason, citations[0]?.notes ?? [])
  if (picture) await writeFile('evidence.png', picture.bytes)
}
