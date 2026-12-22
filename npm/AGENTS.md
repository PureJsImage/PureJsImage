# purejsimage

Reads, converts, measures and draws images in Node.js 22+ and browsers. No native code, no
dependencies. For this version.

| Task | Import | Guide |
| --- | --- | --- |
| Say what a file is | `inspect` from `purejsimage` | [docs/inspect.md](docs/inspect.md) |
| View it or read original values | `preview`, `readPoint`, `extract` from `purejsimage/inspect` | [docs/inspect.md](docs/inspect.md) |
| Resize, shrink or change format | `convert` from `purejsimage` | [docs/convert.md](docs/convert.md) |
| Filter, turn, draw, keep EXIF | `createImageLibrary` from `purejsimage` | [docs/convert.md](docs/convert.md) |
| Count, measure and outline objects | `openImage` from `purejsimage` | [docs/blocks.md](docs/blocks.md) |

```js
import { writeFile } from 'node:fs/promises'
import { convert, inspect, openImage } from 'purejsimage'

console.log((await inspect('galaxy.jpg')).status) // open

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 20_000 })
await writeFile('small.webp', small.bytes)

const bright = openImage('galaxy.jpg').blur({ sigma: 1 }).threshold({ above: 200 })
const spots = bright.objects().keep({ area: { min: 20 } })
const [table, steps] = await Promise.all([spots.table(), spots.outline().look()])
console.log(table.rowCount) // 2
console.log(table.report)
await writeFile('steps.png', steps.bytes)
```

Shell: `npx purejsimage inspect FILE`, `convert FILE NEW.webp --width 480`,
`run PROGRAM.json FILE_OR_FOLDER --out table=NEW.csv`.

- Results asked for together read the file once. `runMany` takes a folder.
- A browser takes a File, Blob, Uint8Array or URL, not a path.
- `convert` turns photos upright and never enlarges. `changes` lists what the new file lost. TIFF,
  COG and NPY keep measured values.
- `inspect` reports a problem in `status` and `message`.
- `look()` shows every step. `CHECK` lines in `report` name likely mistakes.
- Exact numbers come from `table()`, `readPoint()` and `extract()`.

`docs/index.md` has one line per block and option. Use `grep`.
