# Read the tables of a PDF as data

## Quick Answer

```sh
npx purejsimage tables report.pdf --page 2
npx purejsimage tables reports --row High --output power.csv --pictures power
```

1. The first command prints the tables on page 2. Names in merged cells repeat on every row they cover. A `?` marks an uncertain value. See the reason below the table.
2. The second command reads a folder. It saves a CSV line and a picture for each row named High.
3. Check the picture for each row where `sure` says `no`.

These commands need PureJsImage 0.32.0 or newer and PDFs with stored words.

Add [`--names "power"`](evidence.md#find-the-names-first) to find names across files and draft a job, or
[`--check check.png`](evidence.md#check-the-pictures) to see doubtful cells in one picture.

## In code

Find standby power readings over the limit. Three rows share one limit cell.

```js
import { readTables } from 'purejsimage/cite'

const { tables, notes } = await readTables('power-report.pdf', { row: 'Standby power' })
for (const { page, rows } of tables)
  for (const { row, values } of rows) {
    const limit = values.find(({ heading }) => heading.at(-1).startsWith('Limit'))
    for (const { heading, text, number, sure, notes, region } of values) {
      if (!heading.at(-1).startsWith('Unit')) continue
      // A value without a number, or with a doubt, needs a look. An empty cell is no reading.
      const isOver = number > limit?.number
      if (isOver || (text && !(number && sure && limit?.sure)))
        console.log(page, row.join(' > '), heading.at(-1), text || 'empty', isOver, notes.length)
    }
  }
console.log(notes) // []
```

```text printed
1 Standby power > Half load Unit 2 512 true 0
1 Standby power > Half load Unit 3 - false 1
1 Standby power > Full load Unit 3 530 true 0
```

Save one column from several files as CSV.

```js
import { readdir, writeFile } from 'node:fs/promises'
import { readTables } from 'purejsimage/cite'

const lines = [['file', 'page', 'group', 'row', 'text', 'number', 'unit', 'sure']]
for (const file of await readdir('reports')) {
  const { tables } = await readTables(`reports/${file}`, { heading: 'Power' })
  for (const { page, rows } of tables)
    for (const { group, row, values } of rows)
      for (const { text, number, unit, sure } of values)
        lines.push([file, page, group, row.join(' > '), text, number, unit, sure])
}
const quoted = (value = '') => `"${String(value).replaceAll('"', '""')}"`
await writeFile('values.csv', lines.map((line) => line.map(quoted).join(',')).join('\n'))
console.log(lines.length) // 13
```

Save a picture of the largest value in a column.

```js
import { writeFile } from 'node:fs/promises'
import { cite, readTables } from 'purejsimage/cite'

const { tables } = await readTables('report.pdf', { heading: 'Mean CIEDE2000' })
const values = tables.flatMap(({ page, size, rows }) =>
  rows.flatMap((row) => row.values.map((value) => ({ ...value, page, size }))),
)
const [top] = values.filter((one) => one.number !== undefined).sort((a, b) => b.number - a.number)
console.log(top.row, top.text, top.sure) // [ '20' ] 2.91 true
console.log(values.filter(({ sure }) => !sure).length) // 0

const { picture } = await cite('report.pdf', { row: top.row, heading: top.heading })
await writeFile('largest.png', picture.bytes)
```

In a browser, pass a File, Blob, bytes or a document from `openPdfPages`. Set `page` to read one page.

## What a value has

| Field | Meaning |
| --- | --- |
| `text` | The words of the cell. `''` is an empty cell |
| `row`, `heading` | The names, from the group or the wide heading down. A merged name stands in each of its rows |
| `number`, `unit` | Omitted if uncertain. For `3,188`, other numbers in the table or on the page must establish the decimal separator |
| `sure`, `notes` | `sure` is `false` when a name, the text or the number can be wrong. `notes` says why |
| `rows`, `headings` | All rows or columns of a merged cell. The cell stands in each of them |
| `region` | Its place, in pixels of the page at the `size` of the table |
| `column` | The place in `columns`, from 1. Two columns can have the same heading |
| `isName` | The cell is also a name in `row` |

Names match [`cite`](cite.md#ask-by-names). A table of `kind: 'list'` has lines such as
`Model: NX-200`, and no headings.

`tables` prints text. Add `--csv` or `--json`, or `--output`. In CSV, a cell is a plain number when it has the unit in
`unit of numbers`. It keeps the printed zeros, such as `7.70`. Long notes stand once at the end, as `[1]`.

## What can go wrong

We used Node.js to check every cell in two sets of generated PDFs against known values.
The counts below are from commit `582dd9bdb`.

| Cells | 60 reports with merged cells | 360 tables with lines or striped rows |
| --- | ---: | ---: |
| Right and `sure` | 1,390 | 8,288 |
| Right, with a note | 1,016 | 1,938 |
| Wrong, with a note | 380 | 4 |
| Wrong, without a note | 0 | 0 |
| Missing | 73 | 50 |

Real files have more designs. Look at some pictures.

- Tables without lines have more notes, and most of the wrong and missing values.
- Check headings on every page, even for a single row.
- A table can carry its headings and group across pages. `headingsOn`, `goesOnFrom` and `goesOnTo` identify the pages.
  If the next page omits the headings, check the notes before using its values.
  Rotated pages and shifted columns break the link and get a note.
- Table `notes` list text outside the rows, such as remarks.
- `pagesWithoutTables` lists pages with words and no table. `pagesWithoutWords` lists scans.
  [Read a scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) shows how to get their words.
- If only some rows have a group name, every row gets a note. A total gets a note if it could refer
  to the last group or to the whole table.
- A table gets a note if its caption calls it a figure. Most drawings are left out.
- A line through a value triggers a note. A scan can miss thin or dashed lines.
- `maxCells` stops at 20,000 cells, with a note.
