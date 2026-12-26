# Show where an answer comes from

## Quick Answer

```sh
npx purejsimage cite report.pdf --find 0.38 --max-tokens 400
npx purejsimage cite report-cite-0.38-t400.json report.pdf
```

1. The first command looks for the value in the words of the PDF. It prints the page, the name of the
   row and the headings of the column. It writes a small picture of them and a JSON file, the citation.
2. Look at the picture before you use the value. The same number can stand for something else.
3. The second command opens the citation again and says whether the file still shows the same there.

This needs version 0.31.0 or newer. It is a separate import, `purejsimage/cite`.

## In code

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

- `find` also matches other ways to write a number, such as `1,234` for `1234`, and says so in `notes`.
  It never takes a part of a longer number.
- A number that can mean something else is `unclear`: `23.4` where the file says `-23.4`, `(23.4)`,
  `23.4 × 10³` or `23.4-25`, and `5 m` where it says `5 m/s`.
- `near` takes words of the row, of a heading or of the title: `near: 'fan A high power'`. A word that names
  another row or column of the same table makes the answer `unclear`, also when the title has that word.
- `citations` has up to 8 places. The first one is in the picture.
- `pagesWithoutWords` lists pages that are only a picture. Text recognition is not included. Draw such
  a page with [`view`](view.md) and cite a part of it with `region`.
- `pagesNotRead` lists pages whose words could not be read, for example because of a limit. The value can
  stand there, so the answer is `unclear` and not `no`. `reason` names the cause.

## The row and the headings are experimental

`cite` reads them from the layout of the page, and this can go wrong. Look at the picture before you use a
row or a heading. The place of the value itself does not depend on it.

| Values in tables that were new to it | Values | Right | Right, with extra words | With a note | Wrong without a note |
| --- | ---: | ---: | ---: | ---: | ---: |
| Generated tables with other designs, first try | 180 | 155 | 3 | 14 | 8 |
| New tables of these designs, after fixes | 720 | 707 | 0 | 8 | 5 |
| Public reports, posters and maps, first try | 59 | 7 | 8 | 37 | 7 |

The middle row is two sets of 120 pages. One gave 354 of 360 values, the other 353. Wrong names are mostly
incomplete ones. These counts are from 0.31.0. The rules in the next table are newer.

| Where the value stands | What `label` and `heading` give |
| --- | --- |
| A table with drawn cells, or with lines between its rows only | The name of the row, and all headings above the column |
| A row with a name and a code, or with a name that comes several times | Both cells, such as `Wall bracket` and `WB-118` |
| A list of names and values, or a form with `Name: value` | The name. There is no heading |
| A list of contents | The entry with its number, also when it has two lines |
| An index | The entry, and the word that it belongs to |
| A sentence or a footnote | No name and no heading. `row` is the sentence |

Read `notes` before you use a name. These notes ask you to look at the page:

- `The name of this row can have more words.` A code or a sign beside the name can belong to it.
- `Another row has the same name as this row.` The name alone does not tell which row it is.
- `Which rows a name holds for is not clear here.` The name can belong to the row above or below.
- `Nothing marks the headings of this table. The first row is taken for them.`
- `Names can stand beside this line, so a name can be missing.` No table was found, but short words stand on the left.

A number that stands more than eight times on a page gives eight places. `reason` says how many there are. Set
`near` to words of the row or the heading to choose one.

Posters, maps, and tables inside of tables are hard. Expect missing names and notes there.

## The size of the picture

`maxTokens` is a hard limit for the picture. The parts go on top of each other, at a size that a model can read:
the title, the headings, the name of the row and the value. When they do not fit, other columns go first, then
the title, the headings and the name. `picture.shows` says what is in it and what was left out.
`tokens` is an estimate by the rule of the model in `for`, as in [`openView`](view.md).

`picture.place` is the rectangle of the value in the picture. `picture.toFile(x, y)` leads from a pixel
of the picture to the page, and `fromFile` back.

## Cite a part of a picture

`region` works for everything that opens, not only for PDF pages. It counts in pixels of the upright picture.

```js
import { findCopies } from 'purejsimage'
import { cite } from 'purejsimage/cite'

const photo = await cite('photo.jpg', { region: { x: 200, y: 150, width: 240, height: 180 } })
console.log(photo.found, photo.citations[0].size) // yes { width: 696, height: 472 }

// A plane of measured values keeps the range that became black and white.
const plane = await cite('hela-z.gsf', { region: { x: 20, y: 20, width: 60, height: 40 } })
console.log(plane.citations[0].range.length) // 2

// The place of a match. `picture` is the address of the page or figure.
const { places } = await findCopies('papers', { of: 'crop.png' })
const [{ picture, box }] = places
const match = await cite(picture, { region: box, name: 'paper.pdf' })
console.log(match.citations[0].file.name) // paper.pdf
```

Choose a page, a plane or a channel in the same way as for [other functions](view.md):
`{ page: 5, region }` or `{ dataset: 2, at: { z: 7 }, region }`.
For a PDF page, the boxes of `purejsimage text report.pdf --page 2 --json` fit as they are. In code, call
[`paper.text`](pdf-pages.md#in-code) with the `width` of `citation.size`.

In a shell: `npx purejsimage cite photo.jpg --region 200,150,240,180`.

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

`reason` names each difference and `checks` has each comparison. `picture` and `notes` are made from the file and
not copied from the JSON. The command ends with exit code 1 for `no` or an error and 2 for `unclear`, so a script
can test all citations of a document.

The SHA-256 covers only the file that you open. Zarr, ENVI, NRRD and other formats that keep data in more
files are always `unclear`.

A person or a page without the file can read the JSON with `checkCitation(json)`, which throws an
`ImageError` for damaged input.

**What this does not show:** whether the value answers your question. It shows that the value stands there.
