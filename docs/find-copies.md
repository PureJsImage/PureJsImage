# Find copies of pictures

## Quick Answer

`findCopies` finds a picture that was resized, cropped, recolored, mirrored or turned by any angle, also as
a small part of another one. It reads photos, PDF scans and figures, PSD layers and TIFF pages.
[Try it in your browser](https://purejsimage.com/copies/), or run
`purejsimage copies photos --index photos.index --sheet groups.png`.
The command prints JSON and draws each group as rows of `groups.png`.

This needs a version after 0.29.0. In Node.js, put two copies of a photo in
`photos`. Save this as `copies.mjs` and run `node copies.mjs`.

```js
import { findCopies } from 'purejsimage'

const report = await findCopies('photos', {
  index: 'photos.index',
  onProgress({ phase, completed, total }) {
    if (completed === total) console.error(phase, completed)
  },
})
console.log(report.groups, report.failed, report.notes)
console.log('Reused', report.reused)
```

The two names should appear in one group with a `bytes` link. Run it again.
Expect two reused files. A list can contain paths or named paths such as
`{ name: 'a.jpg', input: '/photos/a.jpg' }`.
Pass an `AbortSignal` as `signal` to cancel.

## Find one picture

Groups can miss small pictures on a page. Save a crop as `detail.jpg`
outside `photos` and search the originals in that folder.

```js
import { findCopies } from 'purejsimage'

const { places, failed, notes } = await findCopies('photos', {
  of: 'detail.jpg',
  index: 'photos.index',
})
for (const { picture, box, kind, share } of places) {
  console.log(picture, box, kind, share)
}
console.log(failed, notes)
```

For JSON, run
`purejsimage copies photos --of detail.jpg --index photos.index`.
Add `--max-checks 200` when a note says that candidates were not checked. Add `--sheet NEW.png`,
or `sheet: true` in code for `report.sheet.bytes`, to see up to 20 places next to your picture.

`places` starts with the closest agreement. Each `picture` is a [picture address](https://github.com/PureJsImage/PureJsImage/blob/main/docs/picture-addresses.md).
A folder gives absolute paths. A list gives back the paths, bytes or files you passed.
For PDFs, `page` gives the page number.
The `corners` trace the query in pixels from the top left. The integer `box`
stops at the picture edges.
Check [`kind`](#read-the-links) before acting.

With `of`, the search follows links and lists matches in `files`.
`groups` and `links` stay empty.

**An empty list can mean the search stopped early.** Check `unchecked` and
`notes`. The search can stop after several different pictures fail to match
or at 128 candidates. Set `maxChecks` to 1 through 1024 to keep checking up
to that limit. A tiny crop or a repeated pattern can still escape the search.
Try a larger crop with distinctive details.

Use [`locate`](locate.md) for a cutout on plain paper. On `unclear`, crop one object
from the page. Search for that crop in the original with `of`.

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
  onProgress({ phase, file, completed, total, entries, page, waiting }) {
    if (waiting) console.error('Waiting for the writer of', file)
    else if (phase === 'read' && entries) {
      console.error(completed, 'of', total, 'files done.', { file, entries, page })
    }
  },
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

In a browser pass PDFs and a crop as Files. A visual match estimates the edges. In a test with
a 1024 by 768 crop of a PDF figure, the box was one pixel off on each axis.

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
Links use the names. A group has `names` and the addresses in `pictures`.
Use an address in `of` or in the input list to select a particular picture.
For example, `findCopies([{ file, dataset: 2 }], { of: crop })` checks just
that figure. A bare PDF includes its scanned pages and the figures on other pages.
Group and link names stay relative to the folder.

A note names a file with more than 4096 entries. Set `maxEntriesPerFile` or
`--max-entries` up to 65536. JPEGs over four megapixels and PDF pages over one
are read smaller and have `reduced: true`. They match by bytes or view, not
exact pixels.

## Read the links

Check `failed` and `notes` first. Other files still get compared. `files` has
the dimensions, `format` and `byteLength`. A standard JPEG quantization table can
give an estimate in `jpegQuality`. When known, `exifDate` gives the original,
digitized or modified time, in that order. No time zone is assumed.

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

Read `corners` as the four corners of `from` in the displayed pixels of `to`,
starting at the top left of `from`. A scale of 2 doubles the length of a side.
`turn` is in degrees clockwise. `mirrored` means a horizontal reflection before
the turn. `same` is the fraction of blocks with detail that agree. `share` is
the fraction of the whole source view covered by agreeing blocks.

A group contains files connected by copy links. Its name is the first file
name in sort order. Two group members can be connected through another file.
`shared` and `variant` links do not join groups. A common crop cannot join two such pages.
When crops on one sheet have no common area, their positions stay in `links` only.
Visual matches use brightness and can miss color changes, tiny crops and pictures
with little unique detail.

### Separate shots

A `separate-shot` link has a `reason` and keeps the pair apart. The check looks
for different capture times, camera image numbers or raw picture dimensions. In
another photo of a scene, near and far things also move by different amounts.
The search measures this at any size, in a crop, a turned picture or a page. For
photos of the same size it compares up to 64 patches of 24 by 24 pixels too.

Edits and changed metadata can trigger this warning. Two shots from the same spot
can still end up together. A copy has a `reason` when it is too small to tell, or
when its parts moved a little. Keep the originals until you have seen the files.

## Scientific files

A TIFF and an NPY export can match at the original sample precision. A 2D
NumPy array has rows then columns. A third axis of up to four entries holds
components. The preview of that array uses the first component. Units, labels
and calibration can differ even when samples match. Read each file's `note`.
A default plane or frame cannot establish that two stacks are the same.
If the reader needs a choice, extract the desired plane first.

## Reuse an index

Give each collection its own private index. Open only indexes you made.
Give each sheet a new name outside the folder. The index holds names,
facts, hashes, links, corner lists and thumbnails.

On one computer, Node waits if another search is writing the same index.
It needs permission to create a hidden lock folder beside the index. Keep
the index on a local disk. Use one writer at a time in the browser.

The first search reads the pictures. During a long read, Node reports
progress about once a second or more often. Counts can repeat while one
page is being decoded. The command writes progress to stderr. After a
long first read with `--of` and `--index`, it can estimate the time for a
similar question from the time spent reading the question and checking
matches. A different picture can take more checks.

If you stop a long search, run the same command again. Node saves progress
about every ten seconds, even partway through a PDF. It can repeat work
since the last save. Changing a file makes the search read it again.

For a large PDF scan or figure, the index can hold a compressed gray view
with a long side of 512 pixels. Photos outside PDFs add no such data.
[Search](https://github.com/PureJsImage/PureJsImage/blob/main/docs/pdf.md#limits) can use fewer shades and smaller
JPEG 2000 layers for the paper and ink. The mask still supplies the
shape of the text. It opens the PDF for larger checks or if the view exceeds
100 KiB. Check fine marks with `openView`.

Updates append new parts. Eight parts of one level merge. An interrupted
write can leave the previous version readable. For damage or an older
format, check `notes` for a rebuild. If the signature is gone, use a new path.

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
their descriptions. Size depends on the corner count. Old parts
can remain in the file after updates. A fresh index reclaims that space.

A lookup uses a 4 MiB score table, a 1 MiB directory per active part read in
turn, and up to 32 read buffers of 48 KiB each. Allow extra memory for decoding,
the catalog and results. Building or updating the index and listing all groups
also need the file inventory. For 1,000 photos and 200 copies the first group
search used about 644 MiB of process memory. Browser byte indexes have a
384 MiB limit and an update can hold both versions. Use a file handle for
large collections. Split the collection before the index reaches 1,048,576
entries including removed entries, or 16 MiB of catalog data.
