# The same values from many files

## Quick Answer

Write the questions once, as JSON. Then run them over a folder.

```sh
npx purejsimage evidence reports/ --job power.json --output result/
npx purejsimage evidence result/ --check
```

1. The first command writes `result/table.csv` and `result/report.html`. Each value has its page, a small picture and a
   [citation](cite.md), a JSON file that opens the place again.
2. Open `report.html` in a browser. The lines that need a person come first.
3. The second command checks the table, source files, citations and pictures. It lists what changed.

This needs a version after 0.31.0. The name of the command can still change.

This is `power.json` for a report with a table of fans:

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

When the reports come from different laboratories, look at their row names and headings before you write the job.

```sh
npx purejsimage tables reports --names "output power" --names "limit" > names.json
```

1. Read `results` in the order of your phrases. Each group counts files once. The most common names come first.
   `by` says which side matched. The row and heading are from the same cell. `also` lists other names on the opposite side.
2. Check `example` for the file, page, text and whether the reader was sure. Check `ranges` separately for each unit.
   An empty unit means none was read. The ranges cover the whole group, including cells with doubts.
3. Copy the `draft` object into `power.json`. The questions of `q1` follow the groups of the first phrase, `q2` the second.
   Each question uses one example. Remove questions about other quantities before you run the job.
   For instance, a limit may be for temperature or for power.
4. Look at `missing.files` next. These PDFs had no match for any phrase, even among the groups left out.
   A scan or a missed table can cause this. Up to 20 paths are shown. A file that failed has a separate count.

All words must occur, in any order. Plurals and short forms such as `Pwr` for `power` count. Try fewer words to find more.
A `numbered` group includes names like `Channel 1` and `Channel 2`. The draft asks about the printed example alone.
With no phrase, `--names` lists common names and gives each group its own question. With no groups shown there is no draft.

The JSON counts groups left out in `omitted`. Add `--max-names 40` for up to 40 groups per phrase, up to 100.
Each list of 20 questions after the first starts another value. For a sample, give several PDF paths in place of the folder.

```js
import { findTableNames } from 'purejsimage/cite'

const { results, missing, draft } = await findTableNames('reports', { names: ['output power', 'limit'] })
console.log(results, missing, JSON.stringify(draft))
```

In a browser pass the files of an input element. The same [table limits and reading errors](tables.md#what-can-go-wrong) apply.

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
| `each` | One line for each row of a table. Set it to the heading over the names of the rows, such as `"Fan"`. `"value"` gives one line for each value |
| `unit` | The unit in the table. `812 mW` becomes `0.812` for `"W"`. `"1"` is a number without a unit |
| `min`, `max` | A number, the name of another value, or a heading of the same row. They need `unit` |

- `each: "row"` is for a table whose names have no heading. `each: "object"` gives a line for each object that a
  [program](blocks.md) in `measure` finds. A path in `measure` starts at the folder of the job.
- `each: "value"` takes every value of a row or a column, such as three units under three loads. Give `row`, `heading` or both. The
  limit can stand in the same row, also as one merged cell for several rows:
  `{ "row": "Standby power", "each": "value", "unit": "W", "max": { "heading": "Limit" } }`. Look at the names with
  [`tables`](tables.md) first.
- When one name stands over several rows, the second name is added: `Weight (kg) > No load`. When a name stands several times in a
  table, the group above it is added: `Fan B, 30 cm > High`.
- Each question in `ask` can have its own `each`, when laboratories name the first column in different ways. An `each` beside
  `ask` is for all questions without one.
- For a limit in another table, use the same row names and the same heading over those names. The rows can be in a different order.
- Several tables with the same heading: add `near` with words of the title.
- A wrong job fails before a file is read. The message names the field and says what to write there.

## Read the table

| `state` | Meaning | What to do |
| --- | --- | --- |
| `yes` | Found, and nothing about it is in doubt | Look at a few of them |
| `look` | Found, with a note | Read `notes` and look at the picture |
| `unclear` | Several places fit, or something is drawn or crossed out there | Look at the picture, or ask more exactly |
| `no` | The file does not say it | Check the names. Add another question to `ask` |
| `failed` | The file or the question could not be read | Read `notes` |

- Nothing is left out. A missing value and a damaged file each have a line, and the last output counts every state.
- `within` is `yes` or `no` when both the value and the limit are `yes`. If not, it is empty, and `notes` says why.
- Written numbers and integers compare exactly, while fractional samples and calculations count as equal within twice `Number.EPSILON` times the larger absolute value.
- `text` and `unit in file` keep what the file says. Missing or conflicting units give `look`. Check the heading, title and unit column.
- A large whole number can be text. Comparisons keep its digits. If a conversion would give zero or infinity for a nonzero
  number, the table keeps the digits and gives `look`.
- `citation` and `picture` are paths in the result folder. `npx purejsimage cite CITATION.json FILE` opens one place.
- A text that a spreadsheet would run as a formula starts with `'`.
- Exit code 2: something needs a person. Exit code 1: a value is missing, or an error. A value outside its limit
  does not change the exit code. `outside` counts these.

## Know the mistakes

`yes` can still be wrong. Look at some of the pictures before you use the table.

- A pen line can be missed. Check the row name, heading, value, unit and limit in the pictures.
- A table that goes on on the next page without its headings: the rows there are not read. A line says how many.
- A limit in a footnote or for a class of rows cannot be asked for each row.

We counted wrong answers with `yes`:

| Files | `yes` | Wrong |
| --- | --- | --- |
| 9 sets of made reports with known numbers | 172 | 0 |
| 200 real reports, 10 questions about words and numbers | 66, all of them words | 3. Two took other words, and one had words too many |

Real reports have many names for the same thing. In these 200, only 58 had a `yes`, and most answers were `no`. Try the
job on a few of your files first, and add the names that they use to `ask`.

## Many files

- After a stop, run the same command again. Finished files are not read again, and the table is the same as without the stop.
- After a change in the job, all files are read again. The next run reads new and changed files, including a header whose data file changed.
- One file at a time is in memory. A run over 1,000 real reports with 4 questions used at most 460 MB. It took 28 minutes on a
  busy computer, and the slowest file took 2 minutes. In code, a run can use more, because the command makes Node.js free memory earlier.
- A file may take 300 seconds. Change it with `--max-seconds`. Its open questions then are `failed`, and the run goes on.
- `RESULT --check` finds the files by the path in `job.json`. When they have moved, give the folder too:
  `evidence result reports --check`. The table keeps SHA-256 hashes of the source, citation and picture for each line.
  If evidence changed or an older result has no hashes, run the job in a new folder.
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

A table of values does not show which pictures of a folder changed. Use [`compare OLD NEW`](compare.md) for that.
