# Show where an answer comes from

## Quick Answer

```sh
npx purejsimage cite report.pdf --find 0.38 --max-tokens 400
npx purejsimage cite report-cite-0.38-t400.json report.pdf
```

1. The first command looks for the value in the words of the PDF. It prints the page, the
   row and the headings. It writes a small picture of them and a JSON file, the citation.
2. Read `found`, not the exit code. Check the picture. A number can stand for something else.
3. The second command opens the citation again and says whether the file still shows the same there.

It needs version 0.31.0. Save [report.pdf](https://purejsimage.com/demo-data/app/pdf/sample.pdf).

## In code

For PDFs only, import from `purejsimage/cite/pdf` in the 0.33 build. It has the same types and
functions as `purejsimage/cite`. You can use `cite`, `openCitation`, `checkCitation`, `readTables`,
`findTableNames` and `checkSheets` with the same options. A citation saved with either import opens
with the other. This includes figures inside PDFs.

Use `purejsimage/cite` for photos, scientific files and other inputs. If the PDF entry opens a file
of another kind, it throws an `ImageError` with code `UNSUPPORTED_OPERATION`. As with the general
entry, `findTableNames` selects files by the `.pdf` suffix and `checkSheets` opens only marked files.

```js
import { writeFile } from 'node:fs/promises'
import { cite, openCitation } from 'purejsimage/cite'

const answer = await cite('report.pdf', { find: '0.38', maxTokens: 400 })
console.log(answer.found) // yes

const [citation] = answer.citations
for (const { role, text } of citation.regions) console.log(`${role}: ${text}`)
console.log(citation.notes) // []
await writeFile('evidence.png', answer.picture.bytes)
await writeFile('citation.json', JSON.stringify(citation))
console.log(answer.picture.tokens < 0.2 * answer.overviewTokens) // true

const again = await openCitation(citation, { file: 'report.pdf' })
console.log(again.same, again.reason) // yes The file, the words and the pixels are the same.
```

```text printed
place: 0.38
label: 30
row: 30 15.8 0.38 2.57
heading: Bits per pixel
title: Table 1. File size and mean color difference for each quality setting.
```

In a browser pass a File, Blob, bytes or a URL. Nothing is uploaded. `runCommand` from `purejsimage/command` runs
the command on the files of another shell.

## Read the answer

| `found` | Meaning | What to do |
| --- | --- | --- |
| `yes` | One place fits | Look at the picture. Read `notes` |
| `unclear` | Several places fit, or something is in doubt | Set `near` to words that `reason` names, or set `page` |
| `no` | The words are not there | Read `reason` and `pagesWithoutWords` |

- `find` matches `1,234` or `1 234` for `1234`, with a note. Ask for the whole number.
- A number that can mean something else is `unclear`: `23.4` where the file says `-23.4`, `(23.4)`,
  `23.4 × 10³` or `23.4-25`, and `5 m` where it says `5 m/s`.
- `near` takes words of the row, of a heading or of the title: `near: 'fan A high power'`. A word that names
  another row or column gives `unclear`, also when the title has it. So does a missing number, sign or unit.
- `citations` has up to 8 places, and `reason` their count. The first one is in the picture.
- `pagesWithoutWords` lists scans. Tesseract can
  [read them](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md). Or use `region`.
- `pagesNotRead` lists pages whose words could not be read, for example because of a limit. Then
  the answer is `unclear` and not `no`.

## Ask by names

When you do not know the value, name its row and its column. This needs version 0.32.0 or newer.

```sh
npx purejsimage cite report.pdf --row 30 --heading 'Bits per pixel'
```

In code: `cite('report.pdf', { row: '30', heading: 'Bits per pixel' })`. A list also works, such as a wide heading
and the one below it.

- Words can have another order, and a unit can be missing. For a shorter name, such as `Max. power`, `notes`
  gives the full one.
- One name is enough if the table has no other.
- Two cells that fit are `unclear`. Add `near` or `page`.
- Headings of a table that goes on can be on an earlier page. Such a region has `page`.
- `no` says which name is there, and lists the others.
- Empty cells, dashes and shared cells are named. A visible line through a word can make any PDF citation `unclear`.

## The row and the headings are experimental

`cite` reads them from the layout of the page, and this can go wrong. Look at the picture. With `find`, the
place of the value does not depend on it.

| 492 values in tables of 300 real files that were new to it | 0.31.0 | Now |
| --- | ---: | ---: |
| Right | 288 | 291 |
| Right, with extra words | 30 | 46 |
| Not right, with a note | 102 | 119 |
| Wrong without a note | 52 | 17 |
| Not found | 20 | 19 |

Of the 119 without a note, 102 are right (0.31.0: 179 of 231). [Asked by names](#ask-by-names), 277 of 1,277 values had
no note, and 270 were right. For all cells, use [tables](tables.md).

- A row with a name and a code gives both. Lists have no heading.
- A note with `Look at the page` means that a name can be wrong, incomplete or missing. It gives reasons.

## The size of the picture

`maxTokens` is a hard limit for the picture. The parts go on top of each other, at a size that a model can read:
the title, the headings, the row name and the value. When they do not fit, other columns go first, then
the title, the headings and the name. `picture.shows` says what is in it and what was left out.
`tokens` is an estimate by the rule of the model in `for`, as in [`openView`](view.md).

`picture.place` is the rectangle of the value in the picture. `picture.toFile(x, y)` leads from a pixel
of the picture to the page, and `fromFile` back.

## Cite a part of a picture

`region` works for everything that opens, not only for PDF pages. It counts in pixels of the upright picture.

```js
import { cite } from 'purejsimage/cite'

const photo = await cite('photo.jpg', { region: { x: 200, y: 150, width: 240, height: 180 } })
console.log(photo.found, photo.citations[0].size) // yes { width: 696, height: 472 }

// A plane of measured values keeps the range that became black and white.
const plane = await cite('hela-z.gsf', { region: { x: 20, y: 20, width: 60, height: 40 } })
console.log(plane.citations[0].range.length) // 2
```

Choose a page, a plane or a channel as in [`view`](view.md): `{ page: 5, region }` or
`{ dataset: 2, at: { z: 7 }, region }`. For a place from `findCopies`, pass its `picture`, and its `box` as `region`.
For a PDF page, the boxes of `purejsimage text report.pdf --page 2 --json` fit as they are. In code, call
[`paper.text`](pdf-pages.md#in-code) with the `width` of `citation.size`.

## Cite a number

A citation can hold a number, its unit and the way to calculate it. `openCitation` then calculates the number
again from the file. This needs version 0.32.0 or newer.

```js
import { cite, openCitation } from 'purejsimage/cite'

// The sample that the file stores for one pixel.
const point = await cite('hela-z.gsf', { point: { x: 30, y: 40 } })
console.log(point.reason) // The sample at this pixel is 0.0000013589 m.

// The mean, minimum or maximum of a part.
const region = { x: 20, y: 20, width: 60, height: 40 }
const mean = await cite('hela-z.gsf', { region, measure: 'mean' })
console.log(mean.citations[0].value.samples.valid) // 2400

// One number from the table of a program.
const measure = { version: 1, steps: [{ threshold: { above: 1.4e-6 } }, { objects: {} }] }
const object = await cite('hela-z.gsf', { measure, object: 1, column: 'area' })
console.log(object.reason) // "area" of object 1 is 9 pixel².

const [citation] = mean.citations
const wrong = { ...citation, value: { ...citation.value, value: 2e-6 } }
const again = await openCitation(wrong, { file: 'hela-z.gsf' })
console.log(again.same, again.checks.value, again.value.value === citation.value.value) // no false true
```

In a shell, `--measure` also takes the file of a request or a program:

```sh
npx purejsimage cite hela-z.gsf --point 30,40
npx purejsimage cite hela-z.gsf --region 20,20,60,40 --measure mean
npx purejsimage cite raman.wdf --measure raman.json --point 2,1
```

| `measure` | What is cited |
| --- | --- |
| Left out, with `point` | The stored sample. `stored` is the number before the scale and offset of the file |
| `mean`, `minimum`, `maximum` | A statistic of `region` or of the whole plane, with the count of missing samples |
| A request of `run --request`, for a peak ratio or NDVI | The mean over its `roi`, or the ratio at `point` |
| A [program](blocks.md) or a chain of `openImage` | `column` of the row with the label `object`. Without them, the number of rows |

- A photo has several numbers for each pixel. Choose one with `component`.
- A statistic keeps the SHA-256 of its samples, row by row and little endian, for parts of up to 4 million pixels.
- **PDF words** can give a number, as in `4 × 10²` for 400. A unit can stand beside it or in its heading.
  For `1,234`, `1.234`, `3,8`, `5.150-5.250`, `<20`, `±1.2` or `1e400`, a note explains why `value` is missing.

## Open a citation again

A citation is plain JSON: the name, size and SHA-256 of the file, the page, and the parts with their words
and a hash of their pixels. It has no path and no picture.

`openCitation(citation, { file })` believes none of it. It looks for the value, reads the row and the
headings again, and draws the parts again from the file that you pass.

| `same` | Meaning |
| --- | --- |
| `yes` | The file is the same, and so is the place |
| `unclear` | Another file shows the same, or something cannot be confirmed, such as pixels that are only nearly the same |
| `no` | Something else stands there now, or the page is gone |

`reason` names each difference and `checks` has each comparison. `picture` and `notes` come from the file. The command ends with exit code 1 for `no` or an error and 2 for `unclear`, so a script
can test all citations.

For a number, `value` is what this file gives now. A mean, a ratio and a number of a table may differ by one part
in 10⁹. All else must be equal: a sample, the unit, the counts and the sample hash. Another number is `no`.
Another file with the same number is `unclear`, as is a calculation that cannot run. A calculation from a
citation has at most 32 steps and 60 seconds, and it reads only the file that you pass.

The SHA-256 covers only the file that you open. Zarr, ENVI, NRRD and other formats that keep data in more
files are always `unclear`. Peak ratios and NDVI are the exception: they keep the hash of each file that they read.

To read the JSON without the file, use `checkCitation(json)`. It throws an `ImageError` for damaged input.

**What this does not show:** whether the value answers your question. It shows that the value stands there.
