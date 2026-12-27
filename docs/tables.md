# Read the tables of a PDF as data

## Quick Answer

```sh
npx purejsimage tables report.pdf --page 2
npx purejsimage tables reports --row High --output power.csv --pictures power
```

1. The first command prints each table. Every row has the names of its merged cells. A `?` marks a value that is not sure, and
   the reason stands below the table.
2. The second one reads a folder. It writes one line for each row of all files, and a small picture of each row.
3. Read the column `sure`. Look at the picture of a line that says `no`.

It works for PDF files with stored words. This needs a version after 0.31.0.

Use [`tables reports --names "power"`](evidence.md#find-the-names-first) to find names across files and draft a job.

Run `npx purejsimage tables reports --check check.png` to [see doubtful cells in one picture](evidence.md#check-the-pictures).

## In code

This finds every reading of the standby power over its limit. The limit is one merged cell for three rows.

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

All values of one column of many files, as CSV:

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

The largest value of a column, with a picture of its place:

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

In a browser pass a File, Blob or bytes. When you have a document of `openPdfPages` open, pass it instead of the file. `page` reads
one page.

## What a value has

| Field | Meaning |
| --- | --- |
| `text` | The words of the cell. `''` is an empty cell |
| `row`, `heading` | The names, from the group or the wide heading down. A merged name stands in each of its rows |
| `number`, `unit` | Left out when the file does not say them for certain. `3,188` is a number when other numbers of the table or the page show which mark is the decimal one |
| `sure`, `notes` | `sure` is `false` when a name, the text or the number can be wrong. `notes` says why |
| `rows`, `headings` | All rows or columns of a merged cell. The cell stands in each of them |
| `region` | Its place, in pixels of the page at the `size` of the table |
| `column` | The place in `columns`, from 1. Two columns can have the same heading |

Names follow the rules of [`cite`](cite.md#ask-by-names), so both give the same. A table of `kind: 'list'` has lines such as
`Model: NX-200`, and no headings.

`tables` prints text. Add `--csv` or `--json`, or `--output`. In CSV, a cell is a plain number when it has the unit in
`unit of numbers`. It keeps the printed zeros, such as `7.70`.

## What can go wrong

We made PDF files with known values and compared every cell.

| Cells | 60 reports with merged cells | 360 tables with lines or striped rows |
| --- | ---: | ---: |
| Right and `sure` | 1,389 | 8,293 |
| Right, with a note | 996 | 1,936 |
| Wrong, with a note | 395 | 4 |
| Wrong, without a note | 0 | 3 |
| Missing | 79 | 44 |

We used the 60 reports to correct mistakes, and the 360 tables only for this count. The three wrong values stand in the middle of two columns. Real files have more designs, so look at some pictures.

- Tables without lines have more notes, and most of the wrong and missing values.
- **The next page:** a table that goes on there is a table of its own. When it has no headings there, a note says so.
- **No table:** `pagesWithoutTables` lists pages with words and no table. `pagesWithoutWords` lists scans.
  [Read a scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) shows how to get their words.
- **Several lines in a cell** are one row when no other column has several lines there.
- **Groups:** when some rows have the name of a group and others have none, all of them have a note.
- **Figures:** a table has notes when its caption calls it a figure. Most drawings with words between their lines are left out.
- A line through a value gives a note. A thin or short one can be missed.
- `maxCells` stops after 20,000 cells, and a note says so.

To ask many files the same question and keep a citation for each value, use [`evidence`](evidence.md).
