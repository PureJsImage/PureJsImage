# purejsimage

Node.js 22+ and browsers. No dependencies.

`npx purejsimage inspect FILE` gives `status` and `can`.
It reads over 180 formats:
JPEG, PNG, WebP, AVIF, JPEG XL, JPEG 2000, TIFF, PDF, PSD, DNG, OpenEXR, DICOM, NIfTI, NRRD, FITS, HDF5, NetCDF, GRIB,
GeoTIFF, Zarr, OME-Zarr, OME-TIFF, CZI, LIF, ND2, SVS, NDPI, MRXS, MRC, DM3, DM4, EMD, SXM, SPM,
GWY, GSF, X3P, SUR, OPD, PLUX and [more](docs/index.md#scientific-formats).

| Task | Import |
| --- | --- |
| [Read values](docs/inspect.md) | `preview`, `readPoint`, `extract` from `purejsimage/inspect` |
| [View large pictures](docs/view.md) | `openView` from `purejsimage` |
| [PDF pages](docs/pdf-pages.md) | `readText`, `openPdfPages` from `purejsimage/pdf-pages` |
| [Check a value](docs/cite.md) | `cite`, `openCitation` from `purejsimage/cite` |
| [PDF tables](docs/tables.md) | `readTables` from `purejsimage/cite` |
| [Read many files](docs/evidence.md) | `collectFolder` from `purejsimage/collect` |
| [Find a copy or crop](docs/find-copies.md) | `locate`, `findCopies` from `purejsimage` |
| [Compare files](docs/compare.md) | `findChanges` from `purejsimage/changes` |
| [Resize](docs/convert.md) | `convert` from `purejsimage` |
| [Edit pixels or EXIF](docs/convert.md) | `createImageLibrary` from `purejsimage` |
| [Measure objects](docs/blocks.md) | `openImage` from `purejsimage` |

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

After `npx purejsimage` use `view FILE`, `text FOLDER`, `tables PDF`, `cite PDF --find TEXT` or `--row NAME --heading NAME`, `evidence FOLDER --job JOB.json --output NEW`, `convert FILE NEW.webp --width 480`,
`copies FOLDER --of PICTURE`, `compare OLD NEW`,
`run PROGRAM.json FILE_OR_FOLDER --out table=NEW.csv`.

[Limit buffers](docs/image-memory.md) with `convert(file, recipe, { maxManagedBytes })`
from `purejsimage/convert`.
On refusal before writing, retry once if `details.alternatives`
offers `sink` with `sameOutput: true`. Otherwise stop, report `details.required` or the reason and ask.
Ask before reducing size or quality. See `npx purejsimage convert --help`.

- Request results together to read once. `runMany` takes a folder.
- Browsers take File, Blob, Uint8Array or URL.
- `convert` turns photos upright and never enlarges. `changes` lists what the new file lost. TIFF
  and NPY keep measured values.
- Check `notes` before using a value.
- Check `look()` and `CHECK` lines in `report`.
- Regions use full-resolution pixels.

[All options](docs/index.md).
