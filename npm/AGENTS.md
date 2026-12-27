# purejsimage

Node.js 22+ and browsers. No dependencies.

Before you decode a file, run `npx purejsimage inspect FILE`. Its `can` lists commands.
It reads over 180 formats:
JPEG, PNG, WebP, AVIF, JPEG XL, JPEG 2000, TIFF, PDF, PSD, DNG, OpenEXR, DICOM, NIfTI, NRRD, FITS, HDF5, NetCDF, GRIB,
GeoTIFF, Zarr, OME-Zarr, OME-TIFF, CZI, LIF, ND2, SVS, NDPI, MRXS, MRC, DM3, DM4, EMD, SXM, SPM,
GWY, GSF, X3P, SUR, OPD, PLUX and [more](docs/index.md#scientific-formats).

| Task | Import | Guide |
| --- | --- | --- |
| Say what a file is | `inspect` from `purejsimage` | [docs/inspect.md](docs/inspect.md) |
| View it or read original values | `preview`, `readPoint`, `extract` from `purejsimage/inspect` | [docs/inspect.md](docs/inspect.md) |
| Look at a large picture, zoom | `openView` from `purejsimage` | [docs/view.md](docs/view.md) |
| Draw PDF pages, read words | `openPdfPages` from `purejsimage/pdf-pages` | [docs/pdf-pages.md](docs/pdf-pages.md) |
| Cite a value of a PDF or image | `cite` from `purejsimage/cite` | [docs/cite.md](docs/cite.md) |
| Find a picture, also resized, cropped or turned, in a picture, folder, PDF, PSD | `locate`, `findCopies` from `purejsimage` | [docs/find-copies.md](docs/find-copies.md) |
| What changed in folders, PDFs, pictures | `findChanges` from `purejsimage/changes` | [docs/compare.md](docs/compare.md) |
| Resize or change format | `convert` from `purejsimage` | [docs/convert.md](docs/convert.md) |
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

Shell: `npx purejsimage view FILE`, `text PDF`, `cite PDF --find TEXT|--row NAME --heading NAME`, `convert FILE NEW.webp --width 480`,
`copies FOLDER --of PICTURE`, `compare OLD NEW`,
`run PROGRAM.json FILE_OR_FOLDER --out table=NEW.csv`.

- Results asked together read the file once. `runMany` takes a folder.
- A browser takes a File, Blob, Uint8Array or URL, not a path.
- `convert` turns photos upright and never enlarges. `changes` lists what the new file lost. TIFF,
  COG and NPY keep measured values.
- `inspect` throws for a missing path. Otherwise check `status`.
- `look()` shows every step. `CHECK` lines in `report` name likely mistakes.
- Block regions and areas use full-resolution pixels at every level.

[Index of blocks and options](docs/index.md).
