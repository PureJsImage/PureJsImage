# Cite a picture, and be there when the agent starts

The plan for the release after 0.30.0. All of it lands on one branch, `inprogress-31`, and in one pull request.

## Summary

1. **Cite.** An answer about a document comes with the exact place it was read from. A person or a program can open that place
   again later and see whether it still says the same. New import: `purejsimage/cite`.
2. **PDF speed and coverage.** Slow pages get faster, and fewer pages stop at a limit.
3. **PDF text.** Read letters that a file does not map to characters, when its fonts still say which letters they are.
4. **Agents.** A tool for Pi, an integration for the Vercel AI SDK, and an offline install for sandboxes and dev containers.
5. **Proof.** Numbers from real filings, and a new run of the agent benchmark with 0.30.0.

`npx purejsimage setup` is on `main` already (pull request 131).

## What was measured before the work

400 PDF files, drawn at random from 445,540 different public filings of the FCC. From each file, page 1 and the middle page:
534 pages, drawn 1,200 pixels wide, each file in a fresh process on Node.js 26.15.1. These files stay out of the repository.

| | 0.30.0 |
| --- | ---: |
| Files that open | 400 of 400 |
| Pages drawn | 523 of 534 |
| Stopped at the size or work limit | 8 |
| Stopped at a bad ICC header, or a damaged stream | 2, 1 |
| Time to draw, median / 90% / 99% / slowest | 0.24 / 0.52 / 2.2 / 6.2 s |
| Peak memory of the process, median / largest | 120 / 340 MB |
| Pages without stored words | 94 |

Reading the page and its pictures takes two thirds of the time, and painting one third. In the slow files the time goes to
printing inks (`ink`), ICC profiles (`contribution`, `applyRgbLutPixels`), functions in shadings, and transparent layers.
Most of the pages with wrong or missing letters use fonts without a `ToUnicode` table.

## The contract of `purejsimage/cite`

```js
import { cite, openCitation } from 'purejsimage/cite'

const answer = await cite('report.pdf', { find: '23.41', near: 'output power', maxTokens: 400 })
answer.found // 'yes', 'unclear' or 'no', as in locate
answer.reason // why it is unclear or missing
answer.picture // the row and its column headings, as bytes for a model, with `tokens`
answer.citations[0] // plain JSON to store next to the answer

const again = await openCitation(answer.citations[0], { file: 'report.pdf' })
again.same // 'yes', 'no' or 'unclear', with `reason`
again.picture // the same pixels, drawn again
```

A citation is plain JSON without a path and without the bytes of the picture:

```ts
interface Citation {
  /** Version of this format. */
  readonly citation: 1
  readonly file: { readonly name?: string; readonly bytes: number; readonly sha256: string }
  /** What to open: the selection of a picture address, such as `{ page: 5 }` or `{ dataset: 2, at: { z: 7 } }`. */
  readonly picture: PictureChoice
  /** The grid that `regions` count in. For a drawn page, the page at this width. Otherwise the pixels of the upright picture. */
  readonly size: { readonly width: number; readonly height: number }
  /** The parts that support the answer. The first one is the place itself. */
  readonly regions: readonly CitedRegion[]
  /** What was looked for, when words were given. */
  readonly find?: string
  /** Degrees clockwise that make sideways words upright. */
  readonly turn?: 90 | 180 | 270
  /** The measured values that became black and white. */
  readonly range?: readonly [black: number, white: number]
  /** What a reader must know, such as a replaced font or text from recognition. */
  readonly notes: readonly string[]
  readonly madeBy: string
}
interface CitedRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly role: 'place' | 'label' | 'row' | 'heading' | 'title' | 'context'
  /** The stored words inside, when the file has them. */
  readonly text?: string
  /** SHA-256 of the RGB pixels on that grid, and a fingerprint that survives small differences. */
  readonly pixels?: { readonly sha256: string; readonly fingerprint: string }
}
```

Changed while it was built:

- `pixels` belongs to each region and not to the whole citation, so opening again can say which part looks different.
- The role `label` is the cell that names the row. The picture needs it apart from `row` to leave out the columns between the
  label and the value when the budget is small.
- `turn` is set for a table that is printed sideways, and `range` for measured values, so that the same picture is drawn again.
- The answer also has `overviewTokens`, what the whole page would cost, and `pagesWithoutWords`. `picture` has `place`, the
  rectangle of the value in it, and `position`, `toFile` and `fromFile` as the pictures of `openView` do.
- The check of the pixels always uses the built-in letters. `fonts` changes only the picture. Fonts of a computer would make the
  same file look different on another one.
- `openCitation` also gives `overviewTokens`, and `checks.parts` says whether the row and the headings belong to the place. Its
  `notes` are made from the file that you pass and never copied from the citation.
- `checkCitation(json)` reads a citation without its file, for a page or program that has only the JSON.
- `reason` of an `unclear` answer says what differs between the places: a word of the row, the heading or the line, or the part
  of the page. These words work as the next `near`.
- Only the first citation of an answer has all its notes. The others say so when their page has a warning.
- `picture.shows` names each part, and the parts that the budget left out.
- A heading needs something that ties it to the column, such as a rule, drawn cells or values below each other. Otherwise it is
  left out, and a note says that no heading was found.
- `format` chooses PNG or JPEG for the picture. Without it the content decides.
- An entry of a contents page or index has the name before its dots and needs no heading.
- When a picture on the page is too large to be drawn at the wanted size, the part is drawn at the size of the page and `shows`
  says so.

Rules:

1. **Never pick in silence.** Two places that fit equally well give `unclear` and both citations. A value that is not there gives `no`
   and says where it looked. A page that has no stored words is named, because the value can be in the picture.
2. **The budget holds.** `tokens` never exceeds `maxTokens`. When the parts do not fit at a readable size (10 pixels for codes and
   numbers, see [the measurement](../view.md#size-of-the-pictures)), headings and context go first, and a note says what was left out.
3. **Opening again is a check.** The file is compared by SHA-256, then the words, then the pixels. The result names what differs.
   Anyone can change the JSON, so `openCitation` believes none of it. It looks for the words of `find` at the place, reads the row
   and the headings again and makes the notes again. A citation that is changed gives `no` or `unclear`, or a `reason` that says
   what is different. A test changes each field.
4. **It works for every picture address.** `cite(address, { region })` makes a citation for a place in a photo, a figure of a PDF, a
   scientific plane or a match of `locate` and `findCopies`. `find` needs stored words, so it is for PDF pages.
5. **A citation is hostile input** when it is opened. Check each field, and limit counts and lengths.
6. **It costs nothing for others.** It is a separate import. The root import and `purejsimage/pdf-pages` do not grow by it.
7. **It runs in a browser**, from a File and the JSON.

The command is `purejsimage cite FILE --find TEXT [--near TEXT] [--page N] [--max-tokens N]`, or `--region X,Y,W,H` for a chosen part.
It writes a picture and the citation as JSON files next to each other, with names made from the question, and prints a short
report: the hashes in a citation would cost a model more tokens than the picture. An unclear answer writes all its citations as a
list. `purejsimage cite CITATION.json FILE` opens a citation or a list again. It writes a picture only with `--output`. Exit code 1
means `no` and 2 means `unclear`. The code is in `src/cite/command.ts` and uses `CommandHost`, so `purejsimage/command` runs it on the
files of other shells.

### How often the row and the headings are right

The goal was 95% with the right row and headings, and a note at each other one. **Generated tables reach it. Real documents do
not.** `benchmark/cite/run.ts` counts both. "First look" means pages that nobody had used for the code before.
Defects that were found there are fixed, so the public pages are development data now. In a new run with 0.31.0, 6 of the 18
values of part 2 are right and 7 have a note. The other 5 are wrong without a note, and it was 1 at the first look. Four of
them are in the index of one old book, where the heading "Page." is not found.

| Values in tables | Values | Right | With more words | Not right, with a note | Wrong without a note |
| --- | ---: | ---: | ---: | ---: | ---: |
| Generated, seeds 181 to 240, first look | 180 | 176 | 0 | 1 | 3 |
| Generated with other designs, first look | 180 | 155 | 3 | 14 | 8 |
| The same designs with new seeds, after fixes | 360 | 354 | 0 | 4 | 2 |
| The same designs, a second set of 120 pages, after fixes | 360 | 353 | 0 | 4 | 3 |
| Public PDF files, first look, part 1 | 41 | 4 | 5 | 26 | 6 |
| Public PDF files, first look, part 2 | 18 | 3 | 3 | 11 | 1 |

The picture took 25 to 110 tokens as the median of these sets, and the whole page about 1,500. No picture was over its budget
of 150 or 400 tokens. Posters, maps, forms and tables inside of tables cause most of the wrong answers.

## Parts and who owns which files

| Part | Files | Done when |
| --- | --- | --- |
| `cite` | `src/cite/`, `src/cli/cite.ts`, `docs/cite.md` | On public and generated tables, 95% of the values come with their row label and column heading, and each other one has a note or `unclear`. The budget always holds. 500 damaged citations end in an answer or an `ImageError` |
| `pdf-speed` | `src/readers/pdf/`, `src/pdf-pages/` without text and fonts, `src/codecs/icc.ts` | The pictures stay equal. The pages that 0.30.0 draws in more than a second take at most half the time. Bad profiles and streams cost one picture, with a note, and not the page |
| `pdf-letters` | `src/pdf-pages/fonts/`, `src/pdf-pages/text.ts`, `words.ts` | Letters come from the font when the file has no map. A guess is marked. No page of the test set gets a wrong letter that it did not have |
| `agent-tools` | `packages/pi/`, `packages/ai-sdk/`, `packages/shared/` | The tools run in the real hosts, offline, and bound their answers |
| `just-bash` | `packages/just-bash/`, `src/command/` | The command line runs in just-bash with the same answers, and reaches only the files of the shell |
| `offline` | `sandboxes/`, `docs/offline-install.md` | A new shell of another user, without a network, runs `inspect` and `convert` |
| `cite-site` | `docs-astro/` | A person opens a file and a citation in the browser and sees the place. Nothing is uploaded |

## Left out

- Text recognition. A scan without words gives `no` with the page number, and `region` still works.
- A search over many files by meaning. `findCopies` finds a picture in a folder. For words, loop over the files.
