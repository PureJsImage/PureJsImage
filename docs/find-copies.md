# Find copies of pictures

## Quick Answer

`findCopies` finds a picture that was resized, cropped, recolored, mirrored or turned by any angle, also as
a small part of another one. It reads photos, PDF scans and figures, PSD layers and TIFF pages.
[Try it in your browser](https://purejsimage.com/copies/), or run
`purejsimage copies photos --index photos.index --sheet groups.png`.
The command prints JSON and draws the groups in `groups.png`. `1.2` marks the second name of the
first group. In code, set `sheet: true` and write `report.sheet.bytes` to a PNG file.

This needs version 0.30.0 or newer. In Node.js, put two copies of a photo in
`photos`. Save this as `copies.mjs` and run `node copies.mjs`.

```js
import { findCopies } from 'purejsimage'

const report = await findCopies('photos', { index: 'photos.index' })
console.log(report.groups, report.failed, report.notes)
console.log('Reused', report.reused)
```

The two names should be in one group with a `bytes` link. A list can contain paths or named paths such as
`{ name: 'a.jpg', input: '/photos/a.jpg' }`.
Pass an `AbortSignal` as `signal` to stop.

## Find one picture

Group a folder once, then search for single crops with `of`. Asking for each file without a group
takes seconds per file. It can still have a copy: groups can miss small pictures on a page, and a
large folder or reused index checks only likely pairs. Read `failed`, `truncated` and `notes`.
Save a crop as `detail.jpg` outside `photos` and search the originals in that folder.

```js
import { findCopies } from 'purejsimage'

const { places, truncated, failed, unchecked } = await findCopies('photos', {
  of: 'detail.jpg',
  index: 'photos.index',
})
for (const { picture, box, kind, share } of places) {
  console.log(picture, box, kind, share)
}
console.log(truncated, failed, unchecked)
```

For JSON, run `purejsimage copies photos --of detail.jpg --index photos.index`.
With `--sheet NEW.png` or `sheet: true` it draws up to 20 places.

`places` starts with the closest agreement. Each `picture` is a [picture address](https://github.com/PureJsImage/PureJsImage/blob/main/docs/picture-addresses.md).
A folder gives absolute paths. A list gives back the paths, bytes or files you passed.
`page` is the page of a PDF. For a figure, `region` is its place on that page, from the top left, in pixels
of `view --page`. Pass both to `cite`, or run `purejsimage view paper.pdf --page 3 --zoom X,Y,W,H`.
The `corners` trace the query in pixels from the top left. The integer `box`
stops at the picture edges. Check [`kind`](#read-the-links) before acting.

With `of`, the search follows links and lists matches in `files`.
`groups` and `links` stay empty.

**An empty `places` proves nothing until these are empty or 0:**

| Field | What was left out | What to do |
| --- | --- | --- |
| `truncated` | Pictures of `file` after the first `read` | Raise `maxEntriesPerFile` |
| `failed` | A `file`, or one picture (`name`) | Read `message` |
| `unchecked` | Candidates after 128 or several misses | Set `maxChecks`, up to 1024 |

Also read `notes`. The search can miss tiny crops, repeated patterns or a small
part of a big picture. Try a larger one or [`locate`](locate.md).

Use `locate` for a cutout on plain paper. On `unclear`, search for a crop
of one object with `of`.

## Zoom into a figure in a PDF

Put the PDFs in `papers` and a crop of a figure in `crop.png`. The box uses
pixels of the figure when the address selects a figure. A page address uses
pixels of the page.

```js
import { writeFile } from 'node:fs/promises'
import { findCopies, openView } from 'purejsimage'

const { places, notes, failed } = await findCopies('papers', {
  of: 'crop.png',
  index: 'papers.index',
})
console.log(notes, failed)
const [first] = places
if (first) {
  console.log(first.picture, first.kind, first.box)
  const view = await openView(first.picture, { maxEdge: 1024 })
  try {
    const detail = await view.zoom(first.box)
    await writeFile(detail.mimeType === 'image/png' ? 'detail.png' : 'detail.jpg', detail.bytes)
  } finally {
    await view.close()
  }
}
```

In a browser pass PDFs and a crop as Files. The box can be a pixel off.

## Pictures in a file

| Picture | Example address |
| --- | --- |
| PDF scan | `{ file: 'paper.pdf', page: 1 }` |
| PDF figure | `{ file: 'paper.pdf', dataset: 0 }` |
| PSD layer | `{ file: 'design.psd', dataset: 1 }` |
| TIFF page | `{ file: 'stack.tif', frame: 0 }` |

PDF pages start at one. Figures, layers and frames use the zero-based numbers
from `inspect`. Dataset zero of a PSD is the finished picture. A scanned page
appears once, as its page. DNG files use the camera preview or developed photo.

Every entry in `files` has a `picture` and a `name` such as `paper.pdf#dataset=0`.
Links use the names. A group has `names` and `pictures` with the addresses.
Use an address in `of` or the input list.
For example, `findCopies([{ file, dataset: 2 }], { of: crop })` checks just
that figure. A bare PDF includes its scanned pages and the figures on other pages.

The search reads up to 4096 entries per file. Raise `maxEntriesPerFile` or
`--max-entries` up to 65536. A lower limit keeps the entries of an index.
JPEGs over four megapixels and PDF pages over one
are read smaller and have `reduced: true`. They match by bytes or view, not
exact pixels.

## Read the links

`files` has the dimensions, `format` and `byteLength`. A standard JPEG quantization table can
give an estimate in `jpegQuality`. `exifDate` gives the original, digitized or modified time.

Each entry in `links` names two files. Its `foundBy` says what found the pair.

| `foundBy` | Evidence |
| --- | --- |
| `bytes` | The files have the same SHA-256 digest. |
| `pixels` | The dimensions, sample type, channel count and digest of decoded samples match. |
| `hash` | The two image hashes were close and a pixel check passed. |
| `locate` | Matching details or a small preview gave a position. A pixel check measured the agreement. |

Its `kind` says how `from` relates to `to`. In `places`, `from` is the picture you asked for.

| Kind | Meaning |
| --- | --- |
| `identical`, `equal-pixels` | The bytes or the decoded pixels are equal. |
| `reencoded`, `resized`, `edited` | The whole picture, saved again, at another size or with changes. |
| `turned`, `mirrored` | Also turned or reflected. It can be a part of `to`. |
| `inside` | `from` is a part of `to`. |
| `contains` | Only in `places`: the file is a part of your picture. |
| `shared` | Only a region of `from` is in `to`. In `links` a photo has it for its crop. |
| `variant` | Details line up but pixels differ. |
| `separate-shot` | Probably another photo of the scene. |

`corners` are the four corners of `from` in the displayed pixels of `to`, starting
at the top left of `from`. A scale of 2 doubles the sides.
`turn` is in degrees clockwise. `mirrored` means a horizontal reflection before
the turn. `same` is the fraction of blocks with detail that agree. `share` is
the fraction of the whole source view covered by agreeing blocks.

Copy links join a group, sometimes through another file. Its first name in sort order names it.
`shared` and `variant` links do not join groups. A common crop cannot join two such pages.
When crops on one sheet have no common area, their positions stay in `links` only.
Visual matches use brightness and can miss color changes, tiny crops and plain
pictures.

After 12 pairs look like separate shots or share at least 65% of the view without grouping,
the search stops comparing frames within that file. Exact copies still count.

### Separate shots

A `separate-shot` link has a `reason` and keeps the pair apart. The check looks
for different capture times, camera image numbers or raw picture dimensions. In
another photo of a scene, near and far things also move by different amounts.
The search measures this in crops, turned pictures and pages. For
photos of the same size it compares up to 64 patches of 24 by 24 pixels too.

Edits and changed metadata can trigger this. Two shots from the same spot
can end up together. A copy has a `reason` when it is too small to tell,
when its parts moved a little, or when `from` fits at several places in `to`.
`corners` show one of them. Keep the originals until you check.

## Scientific files

A TIFF and an NPY export can match at the original sample precision. A 2D
NumPy array has rows then columns. A third axis of up to four entries holds
components. The preview of that array uses the first component. Units, labels
and calibration can differ even when samples match. Read each file's `note`.
A default plane or frame cannot establish that two stacks are the same.
If the reader needs a choice, extract the desired plane first.

## Reuse an index

Give each collection its own private index. Open only indexes you made.
Give each sheet a new name outside the folder. The index holds names, facts, hashes,
links, corner lists and thumbnails.

The first search reads every picture. Later questions take seconds. To follow a long
search, pass `onProgress({ phase, completed, total, file, page })`. It runs per picture.
The command reports to stderr every ten seconds, or every second in a terminal.
If you stop it, run it again. It continues from the last save.

Node waits while another search writes the same index. It makes a hidden lock folder beside
the index, so keep the index on a local disk. Use one writer at a time in the browser.

For a large PDF scan or figure, the index also keeps a gray view with a long side of up to 512 pixels.
[Search uses fewer shades](https://github.com/PureJsImage/PureJsImage/blob/main/docs/pdf.md#limits) for scans. Check fine marks with `openView`.

After damage or with an older format, `notes` names a rebuild. Without a signature, use a new path.

In a browser import `findCopies` from `purejsimage/browser`. Pass the selected
`File` objects. Save `report.index` and pass that `Uint8Array` as `index` next
time. For a large index, pass a File and keep the new File in `report.index`, or pass a
writable `FileSystemFileHandle` from private storage. The handle gets updated
in place and comes back in `report.index`. Both runtimes accept
named inputs such as `{ name: 'a.png', input: bytes }`. Use distinct names.

Unchanged files reuse their saved results. Removed names disappear. Node checks
the device, inode, size, modification time and status change time.
Browsers know only the name, size and modification time of a `File`. A note says
when that decided. If edits keep them, use a fresh index. Named byte arrays
get read each time. A folder scan skips hidden files and symbolic links.
`failed` lists unusable names and folders over 16 levels deep. A new question
reads the query and can reopen candidates to check the pixels.

## Space

A test index used 1.62 GB for 1,000 photos and 99,000 modified copies of
their descriptions. A fresh index reclaims the space of old parts.

A lookup uses a 4 MiB score table, a 1 MiB directory per active part read in
turn, and up to 32 read buffers of 48 KiB each. Decoding and results need more. For 1,000 photos and 200 copies the first group
search used about 500 MiB of process memory. Browser byte indexes have a
384 MiB limit and an update can hold both versions. Use a file handle for
large collections. Split the collection before the index reaches 1,048,576
entries including removed entries, or 16 MiB of catalog data.
