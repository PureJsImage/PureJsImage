/// <reference types="vite/client" />
// What the pages about many reports and about scans show. All of it comes from a real run of
// scripts/lamp-samples.ts, and tests/lamp-guides.test.ts runs it again.
import job from '../../public/demo-data/app/lamps/lamps.json?raw'
import table from '../../public/demo-data/app/lamps/result/table.csv?raw'
import answers from './lamp-answers.json' with { type: 'json' }

export { answers, job }

/** Rows of a CSV text. Cells in quotes can hold commas and doubled quotes. */
const rowsOf = (csv: string) =>
  csv
    .trimEnd()
    .split('\r\n')
    .map((line) =>
      Array.from(line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/gu), ([, quoted, plain]) =>
        quoted === undefined ? (plain ?? '') : quoted.replaceAll('""', '"'),
      ),
    )

const [columns = [], ...lines] = rowsOf(table)

export { columns }
export const lampLines = lines.map((cells) =>
  Object.fromEntries(columns.map((name, i) => [name, cells[i] ?? ''])),
)
