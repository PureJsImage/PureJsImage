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
  /** SHA-256 of the RGB pixels of each region on that grid, and a fingerprint that survives small differences. */
  readonly pixels?: { readonly sha256: string; readonly fingerprint: string }
  /** What a reader must know, such as a replaced font or text from recognition. */
  readonly notes: readonly string[]
  readonly madeBy: string
}
interface CitedRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly role: 'place' | 'row' | 'heading' | 'title' | 'context'
  /** The stored words inside, when the file has them. */
  readonly text?: string
}
```

Rules:

1. **Never pick in silence.** Two places that fit equally well give `unclear` and both citations. A value that is not there gives `no`
   and says where it looked. A page that has no stored words is named, because the value can be in the picture.
2. **The budget holds.** `tokens` never exceeds `maxTokens`. When the parts do not fit at a readable size (10 pixels for codes and
   numbers, see [the measurement](../view.md#size-of-the-pictures)), headings and context go first, and a note says what was left out.
3. **Opening again is a check.** The file is compared by SHA-256, then the words, then the pixels. The result names what differs.
4. **It works for every picture address.** `cite(address, { region })` makes a citation for a place in a photo, a figure of a PDF, a
   scientific plane or a match of `locate` and `findCopies`. `find` needs stored words, so it is for PDF pages.
5. **A citation is hostile input** when it is opened. Check each field, and limit counts and lengths.
6. **It costs nothing for others.** It is a separate import. The root import and `purejsimage/pdf-pages` do not grow by it.
7. **It runs in a browser**, from a File and the JSON.

The command is `purejsimage cite FILE --find TEXT [--near TEXT] [--page N] [--max-tokens N]`, which writes the picture and prints the
JSON, and `purejsimage cite CITATION.json FILE` to open one again.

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
