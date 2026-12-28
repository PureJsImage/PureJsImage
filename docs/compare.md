# Compare two versions

## Quick Answer

`compare` says what changed between two folders of pictures or two PDF files:

```sh
npx purejsimage compare photos-2025 photos-2026 --sheet changes.png
npx purejsimage compare manual-1.pdf manual-2.pdf --pictures changes
```

This needs version 0.32.0 or newer. The answer is short JSON with one line for each change:

```text
{"schemaVersion":1,
"summary":"12 pictures: 9 same, 1 edited, 2 other",
"same":"8 smaller, 1 a little brighter or darker (A-104.jpg)",
"changed":[
{"verdict":"edited","name":"A-106.jpg","about":"smaller, 0.5 times the width","changes":[{"old":[272,384,272,280],"new":[136,192,136,140]}]},
{"verdict":"other","name":"A-103.jpg","was":"A-111.jpg"},
{"verdict":"other","name":"A-111.jpg","was":"A-103.jpg"}
]}
```

A box is x, y, width and height in pixels, in the old and in the new picture. `--sheet NEW.png` draws old and new
next to each other. `--pictures FOLDER` saves each changed part as `NAME-old.png` and `NAME-new.png`.
The answer has about 4,000 characters. `--all` lists everything.

## The words for a picture

| `verdict` | Meaning |
| --- | --- |
| `same` | The same picture. It can be saved again, smaller, in another format, a little brighter, or without a strip at an edge |
| `edited` | Something in the picture changed. `changes` has each place |
| `other` | Another picture with the same name. `was` names it when the old version has it under another name |
| `moved` | The same picture under another name, or in another place of a PDF |
| `mirrored`, `turned` | The same picture, mirrored or turned by 90, 180 or 270 degrees |
| `new`, `gone` | Only the new or only the old version has it. `like` names an old picture that it can be a copy of |
| `unclear` | Not enough to decide. `reason` says why. Look at both pictures |

Files belong together when their names are equal. The ending can differ. The others are searched for in the whole old version.

**`unclear` means that a change is still possible. Check both pictures.** It comes with a second photo of the same thing, a turn by a
few degrees, very strong compression, a faint mark, an icon on a page, other transparent parts, or a page whose words only one file
stores as text. Unreadable files are in `failed`.

## Two PDF files

`words` lists what changed in the text, and `changed` the pictures:

```text
{"kind":"value","old":{"page":2,"box":[439,565,27,19],"text":"499"},"new":{"page":2,"box":[439,565,27,19],"text":"745"},"near":"M-13, Power (W)"}
```

- `kind` is `value` for a number, `words` for other words, `new` and `gone` for text that only one file has.
- `cell` is a value under another heading or beside another name. `was` names its old cell, and `near` the new one.
- `running` is a line at the top or bottom of the pages, or the same words on one place of many pages. `times` counts the pages.
- Text that only moved to another line or page is counted in `summary` and not listed. A sign, a hyphen or a space that comes or goes
  is a change, except for a hyphen that divides a word at the end of a line.
- A page that another program saved is no change when it looks the same.
- A page without stored words, such as a scan, is compared as a picture with the name `page 3`. A note lists them.
  `--words tesseract` [reads its words](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) too.

Pages count from 1. Boxes are pixels of the page as in `view --page` and [`cite`](cite.md). Cite each side:

```sh
npx purejsimage cite manual-1.pdf --page 2 --region 439,565,27,19
```

`--page N` compares one page of each file as pictures.

### Catalogs

Each picture with its lines is one item. Items are paired by the line that names them, such as a code, on all pages. `near` and `name`
give this line, `part` is what changed in a line, and `summary` counts the items:

```text
{"kind":"value","old":{…,"text":"Ships in 7 days."},"new":…,"part":{"old":"7","new":"8"},"near":"P-5171 / 20 cm"}
```

Others are paired by picture and price. When both changed, the answer is `unclear`.

## In code

```js
import { writeFile } from 'node:fs/promises'
import { findChanges } from 'purejsimage/changes'

const report = await findChanges('photos-2025', 'photos-2026', { sheet: true })
console.log(report.summary, report.failed, report.notes)
if (report.kind === 'pictures')
  for (const { verdict, old, new: next, changes } of report.pictures)
    if (verdict !== 'same') console.log(verdict, old, next, changes)
if (report.sheet) await writeFile('pairs.png', report.sheet.bytes)
```

Each version is a folder, a list of files, one PDF or one picture. For PDF files `report.kind` is `documents`, with `words`, `figures`,
`items` and `pages`. `pictures: true` gives the changed parts in `parts`. `signal` stops the run, and `onProgress` gets
`completed`, `total` and `file`.

A browser takes a `File`, a `Blob`, bytes, or a list of files, such as `input.files` of a chosen folder.

## Two pictures

`compare before.png after.png` starts with the same `verdict`. Then come the numbers: the share of pixels that differ, the
similarity and the changed places. A smaller copy is lined up first. [More about these numbers](locate.md).

## Limits

- Both pictures are compared at the size of the smaller one, up to 8 million pixels. What a small copy cannot show is not compared,
  and a note says when a new picture has less than half of the width.
- A mark of fewer than 10 of 255 levels is not reported. Strong compression can hide a clearer one.
- Of a file with several frames, only the first is compared. Put PDF files next to each other as `compare OLD.pdf NEW.pdf`.
- Files with measured values, such as FITS, are `same` only with equal bytes. When they look the same but were saved again, the
  answer is `unclear`. Compare the two files alone for numbers.
- Lines and shapes on a page are compared only where the words stay in place. A note names the other pages. Another color or line at
  equal words gives `unclear` with the name `drawing on page 3`.
- Words in a font that does not say which letters it has are left out, and a note names the pages.
