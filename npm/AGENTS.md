# purejsimage

Node.js 22+ and browsers. No dependencies.

Run `npx purejsimage inspect FILE`. Check `status`, then `can` for commands.
It reads over 180 formats:
JPEG, PNG, WebP, AVIF, JPEG XL, JPEG 2000, TIFF, PDF, PSD, DNG, OpenEXR, DICOM, NIfTI, NRRD, FITS, HDF5, NetCDF, GRIB,
GeoTIFF, Zarr, OME-Zarr, OME-TIFF, CZI, LIF, ND2, SVS, NDPI, MRXS, MRC, DM3, DM4, EMD, SXM, SPM,
GWY, GSF, X3P, SUR, OPD, PLUX and [more](docs/index.md#scientific-formats).

| Task | Import | Guide |
| --- | --- | --- |
| Look into a file, read values | `preview`, `readPoint`, `extract` from `purejsimage/inspect` | [inspect](docs/inspect.md) |
| Look at a large picture | `openView` from `purejsimage` | [view](docs/view.md) |
| Draw PDF pages, read words | `openPdfPages` from `purejsimage/pdf-pages` | [pdf-pages](docs/pdf-pages.md) |
| Cite or recheck a value | `cite`, `openCitation` from `purejsimage/cite` | [cite](docs/cite.md) |
| Tables of a PDF as data | `readTables` from `purejsimage/cite` | [tables](docs/tables.md) |
| Same values from many files | `collectFolder` from `purejsimage/collect` | [evidence](docs/evidence.md) |
| Find a copy or crop in pictures, PDF or PSD | `locate`, `findCopies` from `purejsimage` | [find-copies](docs/find-copies.md) |
| What changed in folders, PDFs, pictures | `findChanges` from `purejsimage/changes` | [compare](docs/compare.md) |
| Resize or change format | `convert` from `purejsimage` | [convert](docs/convert.md) |
| Filter, turn, draw, keep EXIF | `createImageLibrary` from `purejsimage` | [convert](docs/convert.md) |
| Count and measure objects | `openImage` from `purejsimage` | [blocks](docs/blocks.md) |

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

After `npx purejsimage` use `view FILE`, `text PDF`, `tables PDF`, `cite PDF --find TEXT` or `--row NAME --heading NAME`, `evidence FOLDER --job JOB.json --output NEW`, `convert FILE NEW.webp --width 480`,
`copies FOLDER --of PICTURE`, `compare OLD NEW`,
`run PROGRAM.json FILE_OR_FOLDER --out table=NEW.csv`.

- Results asked together read a file once. `runMany` takes a folder.
- A browser takes a File, Blob, Uint8Array or URL, not a path.
- `convert` turns photos upright and never enlarges. `changes` lists what the new file lost. TIFF
  and NPY keep measured values.
- Check `notes` before using a value.
- `look()` shows every step. `CHECK` lines in `report` name likely mistakes.
- Block regions and areas use full-resolution pixels.

[All blocks and options](docs/index.md).
