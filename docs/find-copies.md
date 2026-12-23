# Find copies of pictures

## Quick Answer

Run `purejsimage copies photos --index photos.index --sheet groups.png`.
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
Check visual matches before acting. They use brightness and can miss color
changes, tiny crops and pictures with little unique detail.

## Scientific files

A TIFF and an NPY export can match at the original sample precision. A 2D
NumPy array has rows then columns. A third axis of up to four entries holds
components. The preview of that array uses the first component. Units, labels
and calibration can differ even when samples match. Read each file's `note`.
A default plane or frame cannot establish that two stacks are the same.
If the reader needs a choice, extract the desired plane first.

## Reuse an index

Use a dedicated index path. An old or damaged index gets replaced and the
report says so. Keep the sheet outside the input folder and choose a new
sheet name each time. The index holds names, facts, links and gray previews.
Keep it private and reuse only your own index for the same collection.

In a browser import `findCopies` from `purejsimage/browser`. Pass the selected
`File` objects. Save `report.index` and pass that `Uint8Array` as `index` next
time. Both runtimes accept named inputs such as `{ name: 'a.png', input: bytes }`.
Use distinct relative names.

Unchanged files reuse their saved results. Removed names disappear. Node checks
the device, inode, size and modification time. Browser files use name, size and
last modification time. Named byte arrays get read each time. If edits preserve
these identifiers, use a fresh index. A folder scan skips hidden files and
symbolic links.

The limit is 8,192 files and 320 MiB of gray previews. At most 512 by 512
bytes per preview means up to 250 MiB for 1,000 pictures. Allow additional
space for the decoder, the search tables and a copy of the previews while
saving. Split larger collections into smaller folders.
