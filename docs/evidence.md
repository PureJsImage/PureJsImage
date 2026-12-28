# The same values from many files

## Quick Answer

Write the questions once in JSON for a folder of files.

```sh
npx purejsimage evidence reports/ --job power.json --output result/
npx purejsimage evidence result/ --check
```

1. The first command writes `result/table.csv` and `result/report.html`. Each value has a page, a picture and
   a [JSON citation](cite.md) to reopen that spot.
2. Open `report.html` in a browser. Rows needing review come first.
3. The second command lists changes to the table, sources, citations and pictures.

This needs version 0.32.0 or newer. The name of the command can still change.

Save this fan report job as `power.json`.

```json
{
  "values": {
    "power": { "each": "Speed", "heading": "Power (W)", "unit": "W", "max": 30 }
  }
}
```

It works for PDF files with stored words, and for measured data with [`measure` or `point`](cite.md#cite-a-number).
A scan has no words. It gets one line that is `unclear`.

## Find the names first

```sh
npx purejsimage tables labs --names 'standby power' --output standby.json
npx purejsimage evidence labs --job standby.json --output standby
```

The first command prints matching names, units, numbers and an example from the tables.
Check the draft. For columns with several readings, one question covers all rows with [`"each": "row"`](#write-a-job).
If only the table title or the heading over the row names matches, the list shows the columns. Choose a column yourself.
The draft skips these matches and columns whose values all serve as row names.
Ranges include other columns and doubtful cells.
A `?` marks a doubt. The command does not replace a job file.

All words must occur, in any order. Plurals and short forms such as `Pwr` count. Use `--names` alone for common names. It
reads up to 30 files and 20 pages of each, spread from first to last. Add `--all` to read every page.
Use `--max-names 40` for more groups or `--json` for full names, missing files and the draft. A phrase with no match has no question.
The draft uses one example of numbered names like `Channel 1`. The output flags files with more values than requested.
The draft groups up to 20 questions per value.

Pass a folder or browser files to `findTableNames` from `purejsimage/cite` with `{ names: ['power'] }`.

## Check the pictures

Add `--check check.png` to `text`, `tables` or `evidence` to see marked words or cells beside their readings.
Use new filenames. Each sheet shows up to 20 places. Further sheets run from `check-2.png` to `check-8.png`.
The output counts places shown and omitted.

`text` shows crossed, hidden and unsure words, `tables` unsure cells, and `evidence` the lines that say `look`, `unclear` or `no`. Doubts about
headings or the layout need the whole page. In code, `checkSheets(file, await readTables(file))` from `purejsimage/cite` returns the same `sheets`
as PNG bytes. It takes the result of `readText` too. For several files pass a function that returns a file by its name.

## Write a job

A question has the words of [`cite`](cite.md): `row`, `heading`, `find`, `near`, `page`, `region`, `point`, `measure`,
`object`, `column`, and the choice of a dataset. Try a question with `cite` on one file first.

```json
{
  "values": {
    "power": {
      "ask": [
        { "row": "Power at full load", "heading": "Measured" },
        { "row": "Full load", "heading": "Reading" }
      ],
      "unit": "W",
      "max": "limit"
    },
    "limit": {
      "ask": [
        { "row": "Power at full load", "heading": "Limit" },
        { "row": "Full load", "heading": "Limit" }
      ],
      "unit": "W"
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `ask` | Several questions for one value, when laboratories use other names. The first one with a `yes` counts. The table says which |
| `each` | `"row"` gives one line for each row below `heading`, and `"value"` one for each value. The heading over the row names, such as `"Fan"`, takes only its table |
| `unit` | The unit in the table. `812 mW` becomes `0.812` for `"W"`. `"1"` is a number without a unit |
| `min`, `max` | A number, the name of another value, or a heading of the same row. They need `unit` |

- `each: "object"` gives a line for each object that a [program](blocks.md) in `measure` finds. A path in `measure` starts at the folder of the job.
- With `each: "value"`, `heading: "Power (W)"` can also match "Power limit (W)". Extra matches get `look`
  and a note. Use `each: "row"` for the closest heading.
- `each: "value"` takes every value of a row or a column, such as three units under three loads. Give `row`, `heading` or both. The
  limit can stand in the same row, also as one merged cell for several rows:
  `{ "row": "Standby power", "each": "value", "unit": "W", "max": { "heading": "Limit" } }`. Look at the names with
  [`tables`](tables.md) first.
- With `"each": "Pump"`, set `"max": { "heading": "Limit" }` to compare each pump with the limit in its row.
- When one name stands over several rows, the second name is added: `Weight (kg) > No load`. When a name stands several times in a
  table, the group above it is added: `Fan B, 30 cm > High`.
- Each question in `ask` can have its own `each`. An `each` beside `ask` is for all questions without one.
- For a limit in another table, use the same row names and the same heading over those names. The rows can be in a different order.
- Several tables with the same heading: add `near` with words of the title. A title without the same word, sign or unit is `unclear`.
- A wrong job fails before a file is read. The message names the field and says what to write there.

## Read the table

| `state` | Meaning | What to do |
| --- | --- | --- |
| `yes` | Found, and nothing about it is in doubt | Look at a few of them |
| `look` | Found, with a note | Read `notes` and look at the picture |
| `unclear` | Several places fit, or something is drawn or crossed out there | Look at the picture, or ask more exactly |
| `no` | The file does not say it | Check the names. Add another question to `ask` |
| `failed` | The file or the question could not be read | Read `notes` |

- A missing value and a damaged file each have a line, and the last output counts every state.
- `within` is `yes` or `no` when both the value and the limit are `yes`. If not, it is empty, and `notes` says why.
- Written numbers and integers compare exactly. Fractional samples and calculations count as equal
  within twice `Number.EPSILON` times the larger absolute value.
- `text` and `unit in file` keep what the file says. Missing or conflicting units give `look`. Check the heading, title and unit column.
- JSON rounds whole numbers beyond 2^53. Write such a limit in quotes. If a conversion would give zero or infinity for a nonzero
  number, the table keeps the digits and gives `look`.
- `citation` and `picture` are paths in the result folder. `npx purejsimage cite CITATION.json FILE` opens one place.
- A text that a spreadsheet would run as a formula starts with `'`.
- Exit code 2 means review is needed. Exit code 1 means a missing value or an error.
  Values outside their limits count toward `outside` without changing the exit code.

## Know the mistakes

`yes` can still be wrong. Look at some of the pictures before you use the table.

- A pen line can be missed. Check the row name, heading, value, unit and limit in the pictures.
- All forms of `each` for PDF tables follow rows across pages. A split row has one line on the page with the value.
  The citation gives the page of each earlier heading or name. Check the names at the break and any count of rows left out.
- A limit in a footnote or for a class of rows cannot be asked for each row.

In the Node.js run recorded at `e8b0de138`, we checked PDF answers marked `yes`.

| Files | `yes` | Wrong |
| --- | --- | --- |
| 9 sets of generated reports with known numbers | 172 | 0 |
| 394 real reports, 12 questions about names, dates and types | 225 | 2. One name lost its second line, and one ID has extra spaces |

Different labels caused most answers to be `no`. Try a few reports and add their labels to `ask`.

## Many files

- After a stop, run the same command again. It skips finished files and gives the same table.
- Changing the job rereads all files. Otherwise only new or changed files are read, including headers whose data files changed.
- The Node.js CLI holds one file at a time. The test recorded at `d006975c3` (between 0.31.0 and 0.32.0)
  asked 4 questions about 1,000 public filings on a busy host. Peak RSS was at most 460 MB. It took 28 minutes,
  including 2 minutes for the slowest file. The API can use more memory because the CLI triggers earlier garbage collection.
- Each file gets 300 seconds by default. Set `--max-seconds` to change it. On timeout, open questions become `failed` and the run continues.
- `RESULT --check` finds the files by the path in `job.json`. When they have moved, give the folder too:
  `evidence result reports --check`. The table keeps SHA-256 hashes of the source, citation and picture for each line.
  A later version can check a result too. Run the job again when a picture or citation is missing or changed. It reads that file again.
- Only this computer reads the files. The report loads nothing from a network.

## In code

```js
import { collectFolder } from 'purejsimage/collect'

const job = { values: { power: { each: 'Speed', heading: 'Power (W)', unit: 'W', max: 30 } } }
const { found, outside } = await collectFolder('reports', 'new-result', job)
console.log(found.yes, outside) // 12 2
```

`collect` gives the answers without a disk. In a browser, pass it the files of an input element.

```js
import { collect, csvOf } from 'purejsimage/collect'

const job = { values: { power: { each: 'Speed', heading: 'Power (W)', unit: 'W' } } }
const input = document.querySelector('input')
input.onchange = async () => {
  const lines = []
  for await (const answers of collect(input.files, job)) lines.push(...answers.lines)
  console.log(csvOf(lines))
}
```

`Job` is the type of a job. Each line has `state`, `value`, `citations` and `picture`.

## Compare two versions

Find changed pictures with [`compare OLD NEW`](compare.md).
