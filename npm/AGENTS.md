# purejsimage

Reads, converts, measures and draws images in Node.js 22+ and browsers. No native code, no
dependencies. These notes match the installed version.

| Task | Import | Guide |
| --- | --- | --- |
| Say what a file is | `inspect` from `purejsimage` | [docs/inspect.md](docs/inspect.md) |
| View it or read original values | `preview`, `readPoint`, `extract` from `purejsimage/inspect` | [docs/inspect.md](docs/inspect.md) |
| Resize, shrink or change format | `convert` from `purejsimage` | [docs/convert.md](docs/convert.md) |
| Filter, turn, draw, keep EXIF | `createImageLibrary` from `purejsimage` | [docs/convert.md](docs/convert.md) |
| Count, measure and outline objects | `open` from `purejsimage/blocks` | [docs/blocks.md](docs/blocks.md) |

```js
import { writeFile } from 'node:fs/promises'
import { convert, inspect } from 'purejsimage'
import { open } from 'purejsimage/blocks'

console.log((await inspect('galaxy.jpg')).status) // open

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 20_000 })
await writeFile('small.webp', small.bytes)

const spots = (await open('galaxy.jpg')).blur({ sigma: 1 }).threshold({ above: 200 }).objects()
console.log((await spots.table()).rowCount) // 8
await writeFile('steps.png', (await spots.outline().look()).bytes)
```

Shell: `npx purejsimage inspect FILE`, `npx purejsimage convert FILE NEW.webp --width 480`.

- Each call returns a promise. A browser takes a File, Blob, Uint8Array or URL, not a path.
- `convert` turns photos upright and never enlarges. `changes` lists what the new file lost. TIFF,
  COG and NPY keep measured values.
- `inspect` reports a problem in `status` and `message` instead of throwing.
- `look()` shows every step, so a wrong threshold is visible there.
- Previews change colors. Exact numbers come from `table()`, `readPoint()` and `extract()`.

`docs/index.md` has one line per block, option and format, made for `grep`.
