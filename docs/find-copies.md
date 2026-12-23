# Find copies of pictures

## Quick Answer

[Try it in your browser](https://purejsimage.com/copies/), or run
`purejsimage copies photos --index photos.index --sheet groups.png`.
The command prints JSON. Each group starts on a new row of the gray contact sheet.
Files appear in name order. No file gets a score for which one to keep.

This needs a version after 0.29.0. In Node.js, put two copies of one image in a
folder called `photos`. Save this as `copies.mjs` and run `node copies.mjs`.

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
The count of reused files should be two. You can also pass an array of paths.
Pass an `AbortSignal` as `signal` to cancel. The phases are `read`, `index`,
`search` and `verify`. A run can skip phases.

## Find one picture

For example, look for a crop called `detail.jpg` among photos and PDFs in
`photos`. Keep the crop outside the folder if you want to skip its own file.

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

The shell command prints the same report as JSON:
`purejsimage copies photos --of detail.jpg --index photos.index`.
Add `--max-checks 200` when a note says that candidates were not checked.

`places` starts with the closest agreement. Each `picture` is a [picture address](https://github.com/PureJsImage/PureJsImage/blob/main/docs/picture-addresses.md).
A folder search gives an absolute path. A list gives back the path, bytes or
File you passed. Pass the address straight to `convert` or `openView`.
The four `corners` trace the query in that picture's pixels. The integer
`box` bounds them and stops at the picture edges. The origin is the top left.
Shared regions, variants and likely separate shots can appear here. Check `kind` before acting.

A question returns matching entries in `files` and leaves `groups` and
`links` empty. Exact matches need no pixel check. After a match the search
also checks its group and links. A crop can lead to a whole photo with many
more corners. The search can use those to find other versions.

**Read `notes` before treating the list as complete.** The search checks
up to 32 candidates to the end. With more, it stops after several misses or 128
candidates. If it skips candidates, the note says why, gives
the count and a value for `maxChecks`. Set it to an integer from 1 to 1024
to keep checking up to that limit, even after misses. More checks can reopen
more files. The count covers candidates the index identified. A tiny crop,
a repeated pattern or an edit can escape the index or fail the pixel check.
Try a larger crop with distinctive details.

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

In a browser pass the PDF files and a crop File. The same `openView` and
`zoom` calls work there. A visual match estimates the edges. In a test with
three JOSS papers, the box of a 1024 by 768 crop from figure index 2 of
`joss-06775.pdf` was one pixel off on each axis in both Node and Firefox.

## Pictures in a file

| Picture | Example address |
| --- | --- |
| PDF scan | `{ file: 'paper.pdf', page: 1 }` |
| PDF figure | `{ file: 'paper.pdf', dataset: 0 }` |
| PSD layer | `{ file: 'design.psd', dataset: 1 }` |
| TIFF page | `{ file: 'stack.tif', frame: 0 }` |

PDF pages start at one. Figures, layers and frames use the zero-based numbers
from `inspect`. Dataset zero of a PSD is the finished picture. A scan and
a figure covering the whole page can refer to the same pixels. DNG files use
the camera preview or developed photo.

Every file entry has a `picture`. Groups give the addresses in `pictures`. All
of them open from any working directory, like the ones in `places`.
Names such as `paper.pdf#dataset=0` identify entries in `files` and links.
Use an address in `of` or in the input list to select a particular picture.
For example, `findCopies([{ file, dataset: 2 }], { of: crop })` checks just
that figure. A bare PDF includes its readable figures and scanned pages.
Group and link names stay relative to the folder.

Each file has a limit of 64 entries. Set `maxEntriesPerFile` from 1 to 256.
Check `notes` for skipped entries. For JPEGs above four megapixels,
`reduced: true` means the decoder made a smaller picture. Those entries
support byte and visual matches. Exact pixel matches require a full decode.

## Read the links

Check `failed` and `notes` first. A bad image has a file name and a message.
The other files still get compared. Look in `files` for the dimensions, format
and byte count. A standard JPEG quantization table can give an estimate in
`jpegQuality`. When available, `exifDate` gives the original, digitized or
modified time, in that order of preference. No time zone is assumed.

Each entry in `links` names two files. Its `step` says what found the pair.

| Step | Evidence |
| --- | --- |
| `bytes` | The files have the same SHA-256 digest. |
| `pixels` | The dimensions, sample type, channel count and digest of decoded samples match. |
| `hash` | The two image hashes were close and a pixel check passed. |
| `locate` | Matching details or a small preview suggested a placement. A pixel check measured the agreement there. |

Read `corners` as the four corners of `from` in the displayed pixels of `to`,
starting at the top left of `from`. A scale of 2 doubles the length of a side.
`turn` is in degrees clockwise. `mirrored` means a horizontal reflection before
the turn. `same` is the fraction of blocks with detail that agree. `share` is
the fraction of the whole source view covered by agreeing blocks.

A group contains files connected by copy links. Its name is the first file
name in sort order. Two group members can be connected through another file.
A `shared` region, such as one photo on two pages, and a `variant`, where details
line up but pixels differ, appear only in `links`. Neither connects groups.
A common crop cannot join two pages with a `shared` or `variant` link.
When crops on one sheet have no common area, their positions stay in `links` only.
Check visual matches before acting. They use brightness and can miss color
changes, tiny crops and pictures with little unique detail.

### Separate shots

A `separate-shot` link has a `reason` and keeps the pair out of the same
group. The check looks for different original capture times, camera image
numbers or raw picture dimensions. For aligned photos of the same size it
also checks fine detail in up to 64 patches of 24 by 24 pixels. Movement
in different directions can give away a second shot even when the camera
recorded the same second. Large JPEGs can need a second decode at full
resolution for this check.

This is a warning based on evidence. Edits and changed metadata can trigger
it. Two exposures can still end up together if the scene was still or the
movement fell between patches. Small pictures and resized photos can lack
comparable details. Keep the originals until you have inspected the files.

## Scientific files

A TIFF and an NPY export can match at the original sample precision. A 2D
NumPy array has rows then columns. A third axis of up to four entries holds
components. The preview of that array uses the first component. Units, labels
and calibration can differ even when samples match. Read each file's `note`.
A default plane or frame cannot establish that two stacks are the same.
If the reader needs a choice, extract the desired plane first.

## Reuse an index

Use a dedicated index path. Allow one writer at a time. Keep the sheet
outside the folder and choose a new sheet name each time. The index holds
names, facts, hashes, corner lists, links and small gray thumbnails. Keep it
private and reuse only your own index for the same collection.

New entries add a part. Eight parts of the same level join into a larger
one. Each update saves the new data before publishing the new contents.
An interrupted update can fall back to the previous contents. The reader
checks lists as it uses them. If it finds damage or an old version it can
rebuild the index and tell you in `notes`. Choose a new path if the file
has lost its index signature.

In a browser import `findCopies` from `purejsimage/browser`. Pass the selected
`File` objects. Save `report.index` and pass that `Uint8Array` as `index` next
time. For a large index, pass a File and keep the new File in `report.index`, or pass a
writable `FileSystemFileHandle` from private storage. The handle gets updated
in place and comes back in `report.index`. Both runtimes accept
named inputs such as `{ name: 'a.png', input: bytes }`. Use distinct names.

Unchanged files reuse their saved results. Removed names disappear. Node checks
the device, inode, size, modification time and status change time.
For a `File`, a note says when the search reused results based on the name,
size and modification time. If edits preserve these identifiers, use a fresh
index. Named byte arrays get read each time. A folder scan skips hidden files and
symbolic links. Check `failed` for names the scanner cannot use and folders
more than 16 levels deep. A new question reads the query, checks file metadata
and can reopen a few candidates to verify their pixels.

## Space

A test index with 100,000 entries used 1.62 GB after merging. It held 1,000
real pictures and 99,000 copies of their descriptions with some points dropped
and some comparisons changed. The number of corners affects the size. Old parts
can remain in the file after updates. A fresh index reclaims that space.

A lookup uses a 4 MiB score table, a 1 MiB directory per active part read in
turn, and up to 32 read buffers of 48 KiB each. Allow extra memory for decoding,
the catalog and results. Building or updating the index and listing all groups
also need the file inventory. For 1,000 photos and 200 copies the first group
search used about 644 MiB of process memory. Browser byte indexes have a
384 MiB limit and an update can hold both versions. Use a file handle for
large collections. Split the collection before the index reaches 1,048,576
entries including removed entries, or 16 MiB of catalog data.
