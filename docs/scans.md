# Find a value in a scanned PDF

## Quick Answer

For a scan without stored words, install
[Tesseract](https://tesseract-ocr.github.io/tessdoc/Installation.html) and add `--words tesseract`:

```sh
npx purejsimage cite scan.pdf --find 296.66 --words tesseract
npx purejsimage text scan.pdf --page 10 --words tesseract
npx purejsimage compare old-scan.pdf new-scan.pdf --words tesseract
```

In Node.js 26, save [tesseract.ts](#with-tesseract) first. Then run:

```js
import { cite } from 'purejsimage/cite'
import { tesseract } from './tesseract.ts'

const answer = await cite('scan.pdf', { find: '296.66', words: tesseract })
console.log(answer.found, answer.reason)
```

Look at the picture of the answer before you use the value. The program can read a 3 as an 8.

This needs version 0.32.0 or newer. You choose the program or service that reads the picture.

## The function

`cite`, `openCitation`, `findChanges`, `openPdfPages` and `runCommand` take `words`. It works the same in a
browser. `runCommand` uses it for `text` and `cite` without a flag.

| It gets | |
| --- | --- |
| `bytes`, `width`, `height` | The page as a gray PNG |
| `dpi` | Pixels for each inch of the page. 300, or less for a large map |
| `page` | The number of the page. The first one is 1 |
| `signal` | Aborts when the call is cancelled, or after ten minutes |

| It returns | |
| --- | --- |
| `by` | Who read the words, such as `tesseract 5.5.0`. Every answer names it |
| `words` | A list of `{ text, x, y, width, height, confidence }` |

- The box counts in pixels of the picture, from its upper left corner.
- `confidence` goes from 0 to 1. Tesseract gives 0 to 100, so divide by 100. Leave it out when the reader gives
  none. Then nothing says which values are in doubt, so look at every picture.
- An entry can be a word or a few words of one line, such as one cell. Never join two cells of a table.
- Give the words in reading order. It shows which way the lines run.

The function is called once for each page without words, and only when the answer needs that page. A page
with stored words or a blank page is never sent. A long scan takes about two seconds for each page
with Tesseract, so set `page` when you know it.

Invalid data such as a box outside the picture gives `WORDS_FAILED`. A misread number can pass.

## With Tesseract

If you made the project with `npm init`, run `npm pkg set type=module` once. Without it Node.js refuses the file.
Save this as `tesseract.ts` and run `node tesseract.ts scan.pdf 296.66`. It writes `evidence.png`.

```ts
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
```

## With a vision model

This sends the pages to a service. Ask the owner of the document first.

- Send the picture at a size that the model takes as it is. Otherwise the model makes it smaller, and its boxes
  count in the smaller picture.
- Check that the answer is complete. A page that was cut off looks like a page with fewer words.
- A project made with `npm init` needs `npm pkg set type=module` for this file too.
- We have no counts for vision models. The test of this example uses an answer that we wrote by hand.

```ts
// Find a value in a scanned PDF. A vision model reads the words. This sends pictures of the pages to
// the service of the model.
//   ANTHROPIC_API_KEY=... node vision-model.ts scan.pdf 23.4
// With the SDK of the service, replace `fetch` by its call. This example needs no package for it.
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { cite, type PageToRead, type ReadWord } from 'purejsimage/cite'

const model = 'claude-opus-5-6'
/** This model takes pictures up to 2576 pixels wide and high, and about 3.7 million pixels. */
const size = { width: 2576, height: 2576, fit: 'inside', maxPixels: 3_600_000 } as const
const prompt = `Copy all text of this page exactly as it is printed. Give one entry for each group of
words on one line, such as one cell of a table. Never join two cells, and never correct a number. Give
the box around the letters in pixels of this picture: x and y of the upper left corner, width and height.`

const number = { type: 'integer' }
const entry = {
  type: 'object',
  properties: { text: { type: 'string' }, x: number, y: number, width: number, height: number },
  required: ['text', 'x', 'y', 'width', 'height'],
  additionalProperties: false,
}
const schema = {
  type: 'object',
  properties: { words: { type: 'array', items: entry } },
  required: ['words'],
  additionalProperties: false,
}

/** Only the fields that are used here. The words are checked by `cite`. */
interface Reply {
  readonly stop_reason: string
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}

export const visionModel =
  (key: string, send: typeof fetch = fetch) =>
  async ({ bytes, width, signal }: PageToRead) => {
    // A model makes a large picture smaller, and its boxes then count in the smaller one.
    const small = await convert(bytes, { format: 'png', ...size })
    const image = {
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from(small.bytes).toString('base64'),
      },
      // Get an error, not wrong places, if the picture is still too large.
      transformations: { oversized_image: 'error' },
    }
    const response = await send('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
      },
      body: JSON.stringify({
        model,
        max_tokens: 32_000,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        messages: [{ role: 'user', content: [image, { type: 'text', text: prompt }] }],
      }),
      signal,
    })
    if (!response.ok) throw new Error(`The model answered ${response.status}.`)
    const { stop_reason: end, content }: Reply = await response.json()
    // A page that was cut off or refused would look like a page with fewer words.
    if (end !== 'end_turn') throw new Error(`The model stopped early: ${end}.`)
    const text = content.findLast((block) => block.type === 'text')?.text ?? ''
    const { words }: { words: readonly ReadWord[] } = JSON.parse(text)
    const scale = width / small.width
    return {
      by: model,
      words: words.map(({ text, x, y, width, height }) => ({
        text,
        x: x * scale,
        y: y * scale,
        width: width * scale,
        height: height * scale,
      })),
    }
  }

const [file, find] = process.argv.slice(2)
const key = process.env.ANTHROPIC_API_KEY
if (import.meta.main && file && find && key) {
  const { found, reason, citations, picture } = await cite(file, { find, words: visionModel(key) })
  console.log(found, reason, citations[0]?.notes ?? [])
  if (picture) await writeFile('evidence.png', picture.bytes)
}
```

## Read the answer

- `notes` name the reader: `tesseract 5.5.0 read these words from the picture.` The citation keeps the note.
- `found` is `unclear` when the reader is less than 80% sure of a word in the value. It is also `unclear`
  when the picture shows a decimal point, a sign or a first digit that the word lacks.
- A digit gets a warning when its shape fits three examples of another digit much better than examples of its own
  at a similar size and weight. The check uses the page first, then pages already read from the same file, and
  leaves the reading as it was, such as `[? 310]` when the `1` looks like a `7`.
- A single digit is `unclear` until you set `near`, because it often stands in more places than the reader sees.
- `found` is never `no` for a page that was read from its picture. The reader can miss a word.
- `row` and `heading` ask for a value by its names, as on other pages. The answer is also `unclear` when the reader is
  not sure of a name with a digit, such as `S-101`, and when the cell looks empty.
- `openCitation` without `words` compares the file and the pixels. It answers `unclear`, because it cannot tell
  whether somebody changed the words. Pass the reader again to check the words.
- `compare` lists changed words and also changed parts of the picture. A change with `unsure: true` can be a
  mistake of the reader.

## How often this goes wrong

We made 679 scans of 58 pages with known words: generated tables and pages of public reports. Some have noise, a small
turn and JPEG compression, or are in black and white. Tesseract 5.5.0 read them. Then `cite` looked for numbers with at
least two digits.

| Scan | Numbers on the page | `yes` | `unclear` | Not found | `yes` for a wrong place |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 dpi | 5,160 | 35% | 29% | 36% | 3 |
| 150 dpi | 5,062 | 49% | 31% | 20% | 5 |
| 200 dpi | 4,978 | 53% | 30% | 17% | 3 |
| 300 dpi | 4,979 | 55% | 30% | 15% | 1 |

- `unclear` is mostly a number that stands in several places. `near` or `page` chooses one.
- Of 24,721 numbers that are not on the page, 30 got a `yes`, and 27 of these at 100 or 150 dpi. Typical mistakes are
  `15` for `1.5` and `76` for `16`. Without the limit of 80% and the look at decimal points there were 386.
- In 3 to 8 of 100 answers with `yes`, the page has the number in another place too, and Tesseract missed it.

We checked individual readings before and after adding the digit check and looking for smaller points.
These counts include the 80% rule in both runs. Each number counts once, even when it has several warnings.

| Pages | Check | Right, unmarked | Right, marked | Wrong, marked | Wrong, unmarked |
| --- | --- | ---: | ---: | ---: | ---: |
| 400 made tables | Before | 15,962 | 1,899 | 814 | 137 |
| Same tables | After | 15,961 | 1,900 | 912 | 39 |
| 300 pages of 138 public filings | Before | 9,046 | 2,884 | 1,219 | 212 |
| Same filings | After | 9,042 | 2,888 | 1,305 | 126 |

The tables used ten fonts at 7 to 14 points and 100 to 300 dpi, with gray and black and white scans, JPEG,
noise, small turns, blur and fax lines. Tesseract 5.5.0 gave a number at 18,812 of 20,000 places.
Of the 98 extra mistakes caught, 23 were found by digit shape and 75 by punctuation.
Repeated errors can still look right, and digits that touch can be too hard to separate.

For the filings we drew the pages with Poppler and matched 13,361 readings to stored numbers by position.
Here “right” means agreement with the stored words. In 40 random new warnings the picture showed 38 mistakes.
Some disagreements were about the point after a list number.

We also read 107 pages of 22 real scans again. They are public reports with hidden words from another program. Of 946
numbers in these hidden words, 61% got a `yes`, 28% `unclear`, and 11% were not found. Six answers with `yes` did not
agree with the hidden words. The picture showed that Tesseract was right each time.

Names of rows and headings go wrong more often. We asked 947 times for values with known names, at 200 and 300 dpi. 421
answers had the right place, row and headings, and 356 said that a name or the place is in doubt. 129 values were not
found, 30 answers had a wrong or missing name and 11 a wrong place, with only the general note about the reader. Wrong
names are as frequent on the original pages with stored words: 6 of 102.

## A scan that has words already

Many scanners add an invisible layer of words. The library uses these words and does not call your function.
A note says `Invisible text can contain OCR errors. Check the scan.`

In 204 public reports, 26 have such a layer. We checked 101 pages of 22 of them with Tesseract. In 21 files the
layer had nearly all words. In one it was poor: it had 82% of them, and `065` in place of `0.65`.

If you get strange words or miss a value that you see, have the page read again:

```sh
npx purejsimage cite old-report.pdf --find 0.65 --words tesseract --hidden-words replace
```

In code, add `hiddenWords: 'replace'`. Pages with visible words keep them.

## Limits

- `--words` takes `tesseract`, or languages such as `tesseract:deu+eng`. The program must be in a folder of
  `PATH`. It is started without a shell and gets two minutes for a page.
- Microscopes print a caption on a dark or light strip below or above the picture. `--words tesseract` reads that strip a
  second time, at twice its size when it is small, and keeps the better reading. In 53 pictures that we made with such a
  strip, 33 captions were complete and right, instead of 20.
- A page can stand sideways or upside down. Tell your program to look for that. Tesseract does it with
  `--psm 1`, which `--words tesseract` uses. In its usual mode it reads upside-down digits as other numbers.
- A color scan with 600 dpi is given to the function with 147 dpi, because the whole picture would need too much memory.
- A word that is only `|` is left out. Programs read the lines of a table as this letter.
- A page can have up to 100,000 words. Its picture takes about 80 MB of memory more while it is made and read.
- Only `--words tesseract` checks numbers at another size on pictures and scans with up to 100 words, at most
  12 of them with digits. When the readings differ, `text` marks the word, for example `[? 16]`, and `cite`
  reports `unclear` for that value on a PDF scan.
